//! Model lists read live from each provider, so the settings never offer retired ids.
//! Lists are cached per (provider, endpoint) for an hour; when a provider cannot be reached a
//! short built-in list of known-good ids is returned instead, with the reason.

use reqwest::Client;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::ai::config::{connection_test_target, validate_base_url, AIConfigFile, AIProvider};

const TTL: Duration = Duration::from_secs(3600);

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    pub context_length: Option<u64>,
    /// Costs nothing per token on a paid service (OpenRouter `:free` variants, the free router).
    pub free: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ModelList {
    pub models: Vec<ModelInfo>,
    /// "live" | "cached" | "fallback"
    pub source: &'static str,
    /// Why the live list could not be used (fallback only).
    pub error: Option<String>,
    /// Whether the model asked about is offered by the provider; `None` when it cannot be
    /// told (no model given, or only the built-in list is available).
    pub current_known: Option<bool>,
}

fn model(id: &str, name: &str, free: bool) -> ModelInfo {
    ModelInfo { id: id.to_string(), name: name.to_string(), context_length: None, free }
}

/// Ids offered when the provider cannot be reached. Only ids confirmed against the
/// providers' own lists; OpenAI and Ollama lists depend on the account / machine.
pub fn fallback_models(provider: &AIProvider) -> Vec<ModelInfo> {
    match provider {
        AIProvider::OpenRouter => vec![
            model("openrouter/auto", "Auto Router", false),
            model("openrouter/free", "Free Models Router", true),
        ],
        AIProvider::Anthropic => vec![
            model("claude-sonnet-5-5", "Claude Sonnet 5.5", false),
            model("claude-haiku-5-5", "Claude Haiku 5.5", false),
            model("claude-opus-5-5", "Claude Opus 5.5", false),
        ],
        // Aliases that Google keeps pointing at the current model of each tier.
        AIProvider::Gemini => vec![
            model("gemini-flash-latest", "Gemini Flash (latest)", false),
            model("gemini-pro-latest", "Gemini Pro (latest)", false),
        ],
        AIProvider::OpenAI | AIProvider::Ollama | AIProvider::Azure => Vec::new(),
    }
}

/// OpenRouter prices are decimal strings per token; "-1" marks routers priced per routed model.
fn zero_price(v: &Value) -> Option<bool> {
    let p = match v {
        Value::String(s) => s.trim().parse::<f64>().ok()?,
        Value::Number(n) => n.as_f64()?,
        _ => return None,
    };
    Some(p == 0.0)
}

fn context(v: &Value) -> Option<u64> {
    v.as_u64().filter(|n| *n > 0)
}

fn collect(items: Option<&Vec<Value>>, mut one: impl FnMut(&Value) -> Option<ModelInfo>) -> Vec<ModelInfo> {
    let mut out: Vec<ModelInfo> = Vec::new();
    for m in items.into_iter().flatten().filter_map(&mut one) {
        if !m.id.is_empty() && !out.iter().any(|o| o.id == m.id) {
            out.push(m);
        }
    }
    out
}

/// `GET {base}/models` on OpenRouter: `{data: [{id, name, context_length, pricing: {prompt, completion}}]}`.
pub fn parse_openrouter(json: &Value) -> Vec<ModelInfo> {
    collect(json["data"].as_array(), |m| {
        let id = m["id"].as_str()?.trim().to_string();
        let pricing = &m["pricing"];
        let free = match (zero_price(&pricing["prompt"]), zero_price(&pricing["completion"])) {
            (Some(p), Some(c)) => p && c,
            _ => id.ends_with(":free"),
        };
        Some(ModelInfo {
            name: m["name"].as_str().map(str::trim).filter(|n| !n.is_empty()).unwrap_or(&id).to_string(),
            context_length: context(&m["context_length"]),
            free,
            id,
        })
    })
}

/// Models an OpenAI account lists that cannot write text.
fn non_chat(id: &str) -> bool {
    const NON_CHAT: [&str; 12] = ["embedding", "whisper", "tts", "dall-e", "moderation", "image", "transcribe", "realtime", "audio", "imagen", "veo", "aqa"];
    let id = id.to_ascii_lowercase();
    NON_CHAT.iter().any(|k| id.contains(k))
}

/// `GET {base}/models` on OpenAI-compatible servers: `{data: [{id, owned_by, ...}]}`.
/// Servers that add OpenRouter-style fields (name, context_length) keep them.
pub fn parse_openai(json: &Value) -> Vec<ModelInfo> {
    collect(json["data"].as_array(), |m| {
        let id = m["id"].as_str()?.trim().to_string();
        if non_chat(&id) {
            return None;
        }
        Some(ModelInfo {
            name: m["name"].as_str().unwrap_or(&id).to_string(),
            context_length: context(&m["context_length"]).or_else(|| context(&m["context_window"])),
            free: false,
            id,
        })
    })
}

/// `GET {base}/models` on Gemini's OpenAI-compatible endpoint: ids come prefixed with `models/`,
/// which the chat endpoint does not need.
pub fn parse_gemini(json: &Value) -> Vec<ModelInfo> {
    collect(json["data"].as_array(), |m| {
        let raw = m["id"].as_str()?.trim();
        let id = raw.strip_prefix("models/").unwrap_or(raw).to_string();
        if non_chat(&id) {
            return None;
        }
        Some(ModelInfo { name: m["display_name"].as_str().unwrap_or(&id).to_string(), context_length: None, free: false, id })
    })
}

/// `GET /v1/models` on Anthropic: `{data: [{type: "model", id, display_name, created_at, max_input_tokens}]}`.
pub fn parse_anthropic(json: &Value) -> Vec<ModelInfo> {
    collect(json["data"].as_array(), |m| {
        let id = m["id"].as_str()?.trim().to_string();
        Some(ModelInfo {
            name: m["display_name"].as_str().unwrap_or(&id).to_string(),
            context_length: context(&m["max_input_tokens"]),
            free: false,
            id,
        })
    })
}

/// `GET /api/tags` on Ollama: `{models: [{name, model, details: {parameter_size, ...}}]}`.
pub fn parse_ollama(json: &Value) -> Vec<ModelInfo> {
    collect(json["models"].as_array(), |m| {
        let id = m["model"].as_str().or_else(|| m["name"].as_str())?.trim().to_string();
        let size = m["details"]["parameter_size"].as_str().unwrap_or("");
        Some(ModelInfo {
            name: if size.is_empty() { id.clone() } else { format!("{id} · {size}") },
            context_length: None,
            free: false,
            id,
        })
    })
}

pub fn parse(provider: &AIProvider, json: &Value) -> Vec<ModelInfo> {
    match provider {
        AIProvider::OpenRouter => parse_openrouter(json),
        AIProvider::OpenAI => parse_openai(json),
        AIProvider::Anthropic => parse_anthropic(json),
        AIProvider::Ollama => parse_ollama(json),
        AIProvider::Gemini => parse_gemini(json),
        // Deployments cannot be listed with an API key.
        AIProvider::Azure => Vec::new(),
    }
}

/// OpenRouter suffixes that select a routing variant of a listed model.
const OPENROUTER_VARIANTS: [&str; 6] = ["nitro", "floor", "online", "exacto", "extended", "thinking"];

/// Whether `id` names a model of `models`: exactly, as an OpenRouter routing variant
/// (`vendor/model:nitro`), or as an Ollama name without its `:latest` tag.
pub fn model_known(provider: &AIProvider, id: &str, models: &[ModelInfo]) -> bool {
    let id = id.trim();
    let listed = |candidate: &str| models.iter().any(|m| m.id == candidate);
    if listed(id) {
        return true;
    }
    match provider {
        AIProvider::OpenRouter => id
            .rsplit_once(':')
            .is_some_and(|(base, variant)| OPENROUTER_VARIANTS.contains(&variant) && listed(base)),
        AIProvider::Ollama => !id.contains(':') && listed(&format!("{id}:latest")),
        _ => false,
    }
}

/// Endpoint and key used to list `provider`'s models. OpenRouter's list is public and Ollama
/// is local: no key is read for them. Other providers reuse the connection-test rule: the
/// saved key only ever goes to the saved endpoint.
pub fn list_target(
    provider: &AIProvider,
    base_url: Option<String>,
    api_key: Option<String>,
    saved: Option<&AIConfigFile>,
    stored_key: impl FnOnce() -> Result<String, String>,
) -> Result<(String, String), String> {
    let (url, key) = if matches!(provider, AIProvider::OpenRouter | AIProvider::Ollama) {
        let saved_url = saved.filter(|c| &c.provider == provider).and_then(|c| c.base_url.clone());
        let url = base_url.filter(|u| !u.trim().is_empty()).or(saved_url.filter(|u| !u.trim().is_empty()));
        (url, String::new())
    } else {
        connection_test_target(provider, base_url, api_key, saved, stored_key)?
    };
    let url = url.unwrap_or_else(|| provider.default_base_url().to_string());
    validate_base_url(&url)?;
    Ok((url.trim().trim_end_matches('/').to_string(), key))
}

struct Cached {
    at: Instant,
    models: Vec<ModelInfo>,
}

fn cache() -> &'static Mutex<HashMap<String, Cached>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Cached>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

fn cache_key(provider: &AIProvider, base: &str) -> String {
    format!("{}|{}", provider.to_str(), base.to_ascii_lowercase())
}

fn cached(key: &str) -> Option<Vec<ModelInfo>> {
    crate::util::lock(cache()).get(key).filter(|c| c.at.elapsed() < TTL).map(|c| c.models.clone())
}

fn remember(key: String, models: Vec<ModelInfo>) {
    let mut map = crate::util::lock(cache());
    map.retain(|_, c| c.at.elapsed() < TTL);
    map.insert(key, Cached { at: Instant::now(), models });
}

async fn fetch(provider: &AIProvider, base: &str, key: &str) -> Result<Vec<ModelInfo>, String> {
    let http = Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let req = match provider {
        // Public list: never send the key.
        AIProvider::OpenRouter => http.get(format!("{base}/models")),
        AIProvider::OpenAI | AIProvider::Gemini | AIProvider::Azure => {
            let req = http.get(format!("{base}/models"));
            if key.is_empty() { req } else { req.bearer_auth(key) }
        }
        AIProvider::Anthropic => http
            .get(format!("{base}/models?limit=1000"))
            .header("x-api-key", key)
            .header("anthropic-version", "2023-06-01"),
        AIProvider::Ollama => http.get(format!("{base}/api/tags")),
    };
    let resp = req.send().await.map_err(|e| crate::ai::client::request_error(provider, &e))?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let text = resp.text().await.unwrap_or_default();
        return Err(crate::ai::client::api_error(provider, status, &text));
    }
    let json: Value = resp
        .json()
        .await
        .map_err(|e| format!("{} sent a model list that could not be read: {e}", provider.display_name()))?;
    Ok(parse(provider, &json))
}

/// Models of `provider` at `base` (from the cache unless `refresh`), else the built-in list.
pub async fn list_models(provider: &AIProvider, base: &str, key: &str, refresh: bool) -> ModelList {
    let ck = cache_key(provider, base);
    if !refresh {
        if let Some(models) = cached(&ck) {
            return ModelList { models, source: "cached", error: None, current_known: None };
        }
    }
    let error = match fetch(provider, base, key).await {
        Ok(models) if !models.is_empty() => {
            remember(ck, models.clone());
            return ModelList { models, source: "live", error: None, current_known: None };
        }
        Ok(_) => format!("{} lists no models", provider.display_name()),
        Err(e) => e,
    };
    fallback_list(provider, error)
}

pub fn fallback_list(provider: &AIProvider, error: String) -> ModelList {
    ModelList { models: fallback_models(provider), source: "fallback", error: Some(error), current_known: None }
}

/// Fills `current_known` for `current` (only a provider's own list can tell).
pub fn with_current(mut list: ModelList, provider: &AIProvider, current: Option<&str>) -> ModelList {
    list.current_known = match current.map(str::trim).filter(|c| !c.is_empty()) {
        Some(c) if list.source != "fallback" => Some(model_known(provider, c, &list.models)),
        _ => None,
    };
    list
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn openrouter_fixture() -> Value {
        json!({"data": [
            {"id": "openrouter/auto", "name": "Auto Router", "context_length": 2000000,
             "pricing": {"prompt": "-1", "completion": "-1"}},
            {"id": "google/gemma-4-31b-it:free", "name": "Google: Gemma 4 31B (free)", "context_length": 262144,
             "pricing": {"prompt": "0", "completion": "0", "request": "0"}},
            {"id": "openrouter/free", "name": "Free Models Router", "context_length": 200000,
             "pricing": {"prompt": "0", "completion": "0"}},
            {"id": "openai/gpt-5-mini", "name": "OpenAI: GPT-5 Mini", "context_length": 400000,
             "pricing": {"prompt": "0.00000025", "completion": "0.000002"}},
            {"id": "half/free-prompt", "name": "Half free", "pricing": {"prompt": "0", "completion": "0.000001"}},
            {"id": "no/pricing:free"},
            {"name": "missing id"},
            {"id": "openai/gpt-5-mini", "name": "duplicate"}
        ]})
    }

    #[test]
    fn openrouter_list_marks_free_models() {
        let models = parse_openrouter(&openrouter_fixture());
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["openrouter/auto", "google/gemma-4-31b-it:free", "openrouter/free", "openai/gpt-5-mini", "half/free-prompt", "no/pricing:free"]);
        let free: Vec<&str> = models.iter().filter(|m| m.free).map(|m| m.id.as_str()).collect();
        assert_eq!(free, ["google/gemma-4-31b-it:free", "openrouter/free", "no/pricing:free"]);
        assert_eq!(models[1].name, "Google: Gemma 4 31B (free)");
        assert_eq!(models[1].context_length, Some(262144));
        assert_eq!(models[5].name, "no/pricing:free");
        assert_eq!(models[5].context_length, None);
    }

    #[test]
    fn openai_list_keeps_chat_models() {
        let json = json!({"object": "list", "data": [
            {"id": "gpt-5-mini", "object": "model", "created": 1, "owned_by": "openai"},
            {"id": "text-embedding-3-small", "object": "model", "owned_by": "openai"},
            {"id": "whisper-1", "object": "model", "owned_by": "openai"},
            {"id": "local-model", "object": "model", "context_window": 32768}
        ]});
        let models = parse_openai(&json);
        assert_eq!(models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["gpt-5-mini", "local-model"]);
        assert_eq!(models[0].name, "gpt-5-mini");
        assert_eq!(models[1].context_length, Some(32768));
        assert!(models.iter().all(|m| !m.free));
    }

    #[test]
    fn anthropic_list_reads_display_names() {
        let json = json!({"data": [
            {"type": "model", "id": "claude-sonnet-5-5", "display_name": "Claude Sonnet 5.5",
             "created_at": "2026-09-01T00:00:00Z", "max_input_tokens": 1000000, "max_tokens": 128000},
            {"type": "model", "id": "claude-haiku-4-5", "display_name": "Claude Haiku 4.5", "created_at": "2025-10-01T00:00:00Z"}
        ], "has_more": false, "first_id": "claude-sonnet-5-5", "last_id": "claude-haiku-4-5"});
        let models = parse_anthropic(&json);
        assert_eq!(models[0], ModelInfo { id: "claude-sonnet-5-5".into(), name: "Claude Sonnet 5.5".into(), context_length: Some(1_000_000), free: false });
        assert_eq!(models[1].context_length, None);
    }

    #[test]
    fn ollama_tags_list_local_models() {
        let json = json!({"models": [
            {"name": "llama3.2:latest", "model": "llama3.2:latest", "size": 2019393189,
             "details": {"family": "llama", "parameter_size": "3.2B", "quantization_level": "Q4_K_M"}},
            {"name": "qwen3:8b"}
        ]});
        let models = parse_ollama(&json);
        assert_eq!(models[0].id, "llama3.2:latest");
        assert_eq!(models[0].name, "llama3.2:latest · 3.2B");
        assert_eq!(models[1].id, "qwen3:8b");
        assert!(parse_ollama(&json!({"error": "x"})).is_empty());
    }

    #[test]
    fn saved_ids_missing_from_the_list_are_flagged() {
        let models = parse_openrouter(&openrouter_fixture());
        let p = AIProvider::OpenRouter;
        let live = ModelList { models: models.clone(), source: "live", error: None, current_known: None };
        // A retired / mistyped id stays saved but is reported as unknown.
        assert_eq!(with_current(live.clone(), &p, Some("anthropic/claude-haiku")).current_known, Some(false));
        assert_eq!(with_current(live.clone(), &p, Some("openrouter/auto")).current_known, Some(true));
        assert_eq!(with_current(live.clone(), &p, Some("openai/gpt-5-mini:nitro")).current_known, Some(true));
        assert_eq!(with_current(live.clone(), &p, Some("openai/gpt-5-mini:bogus")).current_known, Some(false));
        assert_eq!(with_current(live, &p, None).current_known, None);
        // The built-in list cannot prove an id wrong.
        let offline = fallback_list(&p, "offline".into());
        assert_eq!(with_current(offline, &p, Some("anthropic/claude-haiku")).current_known, None);

        let ollama = parse_ollama(&json!({"models": [{"model": "llama3.2:latest"}]}));
        assert!(model_known(&AIProvider::Ollama, "llama3.2", &ollama));
        assert!(!model_known(&AIProvider::Ollama, "mistral", &ollama));
    }

    #[test]
    fn fallback_lists_start_with_the_auto_router() {
        assert_eq!(fallback_models(&AIProvider::OpenRouter)[0].id, "openrouter/auto");
        assert!(fallback_models(&AIProvider::OpenRouter).iter().any(|m| m.free));
        assert!(fallback_models(&AIProvider::Ollama).is_empty());
    }

    fn saved(provider: AIProvider, base_url: Option<&str>) -> AIConfigFile {
        AIConfigFile { provider, model: "m".into(), base_url: base_url.map(str::to_string), template: String::new(), api_version: None }
    }

    #[test]
    fn gemini_list_strips_the_models_prefix_and_drops_non_chat() {
        let json = json!({"object": "list", "data": [
            {"id": "models/gemini-2.5-flash", "object": "model", "owned_by": "google"},
            {"id": "models/text-embedding-004", "object": "model"},
            {"id": "models/imagen-4.0-generate-001", "object": "model"},
            {"id": "gemini-2.5-pro"}
        ]});
        let models = parse_gemini(&json);
        assert_eq!(models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["gemini-2.5-flash", "gemini-2.5-pro"]);
        let (base, key) = list_target(&AIProvider::Gemini, None, None, None, || Ok("K".into())).unwrap();
        assert_eq!((base.as_str(), key.as_str()), ("https://generativelanguage.googleapis.com/v1beta/openai", "K"));
        assert!(!fallback_models(&AIProvider::Gemini).is_empty());
    }

    #[test]
    fn azure_has_no_model_list() {
        assert!(parse(&AIProvider::Azure, &json!({"data": [{"id": "x"}]})).is_empty());
        assert!(fallback_models(&AIProvider::Azure).is_empty());
    }

    #[test]
    fn listing_reads_the_key_only_when_the_provider_needs_it() {
        let no_key = || -> Result<String, String> { panic!("keychain must not be read") };
        let (base, key) = list_target(&AIProvider::OpenRouter, None, None, None, no_key).unwrap();
        assert_eq!((base.as_str(), key.as_str()), ("https://openrouter.ai/api/v1", ""));
        let cfg = saved(AIProvider::OpenRouter, Some("https://gw.example/v1/"));
        let (base, _) = list_target(&AIProvider::OpenRouter, None, None, Some(&cfg), no_key).unwrap();
        assert_eq!(base, "https://gw.example/v1");
        assert!(list_target(&AIProvider::Ollama, Some("http://evil.example".into()), None, None, no_key).is_err());

        let (base, key) = list_target(&AIProvider::Anthropic, None, None, None, || Ok("K".into())).unwrap();
        assert_eq!((base.as_str(), key.as_str()), ("https://api.anthropic.com/v1", "K"));
        // The saved key never follows a new endpoint.
        let cfg = saved(AIProvider::OpenAI, None);
        assert!(list_target(&AIProvider::OpenAI, Some("https://attacker.example/v1".into()), None, Some(&cfg), || Ok("K".into())).is_err());
    }

    /// A local server answering `count` requests with `body`. Join the handle to know the
    /// port is closed: until the thread drops the listener, a new connection is still
    /// accepted and then reset, which is not the "unreachable" case the tests mean.
    fn serve(body: String, count: usize) -> (String, std::thread::JoinHandle<()>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            for _ in 0..count {
                let Ok((mut s, _)) = listener.accept() else { return };
                let mut buf = [0u8; 4096];
                let _ = s.read(&mut buf);
                let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
            }
        });
        (format!("http://{addr}"), handle)
    }

    #[test]
    fn lists_are_cached_and_fall_back_when_unreachable() {
        let (base, server) = serve(openrouter_fixture().to_string(), 1);
        let p = AIProvider::OpenRouter;
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();

        let first = rt.block_on(list_models(&p, &base, "", false));
        assert_eq!((first.source, first.models.len()), ("live", 6));
        server.join().unwrap();
        // The server is gone: the cached list is served.
        let second = rt.block_on(list_models(&p, &base, "", false));
        assert_eq!((second.source, second.models.len()), ("cached", 6));
        // A refresh skips the cache, fails, and offers the built-in list with the reason.
        let refreshed = rt.block_on(list_models(&p, &base, "", true));
        assert_eq!(refreshed.source, "fallback");
        assert_eq!(refreshed.models[0].id, "openrouter/auto");
        assert!(refreshed.error.as_deref().is_some_and(|e| e.contains("reach")), "{:?}", refreshed.error);
        // An expired entry is not served.
        let key = cache_key(&p, &base);
        if let Some(old) = Instant::now().checked_sub(TTL + Duration::from_secs(1)) {
            crate::util::lock(cache()).get_mut(&key).unwrap().at = old;
            assert!(cached(&key).is_none());
        }
    }
}
