use reqwest::Client;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use tokio::sync::watch;
use crate::ai::config::{AIConfigFile, AIProvider};

/// Longest wait for the next piece of a streamed answer.
const STREAM_SILENCE: std::time::Duration = std::time::Duration::from_secs(120);

pub struct AIClient {
    provider: AIProvider,
    api_key: String,
    model: String,
    base_url: Option<String>,
    api_version: Option<String>,
    http: Client,
    stream_http: Client,
}

fn cancels() -> &'static Mutex<HashMap<String, watch::Sender<bool>>> {
    static CANCELS: OnceLock<Mutex<HashMap<String, watch::Sender<bool>>>> = OnceLock::new();
    CANCELS.get_or_init(Default::default)
}

/// A streamed request that `cancel_request(id)` can stop; unregistered when dropped.
pub struct CancelGuard {
    id: String,
    rx: watch::Receiver<bool>,
}

impl CancelGuard {
    /// Registers `id` (a cancel that arrived first still counts).
    pub fn register(id: &str) -> CancelGuard {
        let mut map = crate::util::lock(cancels());
        let rx = map.entry(id.to_string()).or_insert_with(|| watch::channel(false).0).subscribe();
        CancelGuard { id: id.to_string(), rx }
    }

    /// Resolves once the request is cancelled; never otherwise.
    async fn cancelled(&mut self) {
        if self.rx.wait_for(|c| *c).await.is_ok() {
            return;
        }
        std::future::pending::<()>().await
    }
}

impl Drop for CancelGuard {
    fn drop(&mut self) {
        crate::util::lock(cancels()).remove(&self.id);
    }
}

/// Stops the streamed request `id` (the UI closed it). Unknown ids are remembered briefly
/// in case the request has not registered yet.
pub fn cancel_request(id: &str) {
    let mut map = crate::util::lock(cancels());
    if map.len() > 256 {
        map.retain(|_, tx| tx.receiver_count() > 0);
    }
    map.entry(id.to_string()).or_insert_with(|| watch::channel(false).0).send_replace(true);
}

const CANCELLED: &str = "Cancelled";

async fn until_cancelled(cancel: &mut Option<CancelGuard>) {
    match cancel.as_mut() {
        Some(c) => c.cancelled().await,
        None => std::future::pending::<()>().await,
    }
}

impl AIClient {
    pub fn new(cfg: &AIConfigFile, api_key: String) -> Self {
        AIClient {
            provider: cfg.provider.clone(),
            api_key,
            model: cfg.model.clone(),
            base_url: cfg.base_url.clone(),
            api_version: cfg.api_version.clone(),
            // A whole answer arrives at once: bounded as a whole (local models can be slow).
            http: Client::builder()
                .connect_timeout(std::time::Duration::from_secs(10))
                .timeout(std::time::Duration::from_secs(300))
                .build()
                .unwrap_or_else(|_| Client::new()),
            // A stream may run long: only a silence between two chunks is bounded.
            stream_http: Client::builder()
                .connect_timeout(std::time::Duration::from_secs(10))
                .read_timeout(STREAM_SILENCE)
                .build()
                .unwrap_or_else(|_| Client::new()),
        }
    }

    /// Configured base URL (without trailing slash) or the provider default. Refuses
    /// plaintext remote endpoints so keys and diffs never travel unencrypted.
    fn base(&self) -> Result<String, String> {
        let url = self
            .base_url
            .as_deref()
            .map(str::trim)
            .filter(|u| !u.is_empty())
            .unwrap_or(self.provider.default_base_url());
        if url.is_empty() {
            return Err(format!("Enter the {} resource endpoint in Settings › AI", self.provider.display_name()));
        }
        crate::ai::config::validate_base_url(url)?;
        Ok(url.trim_end_matches('/').to_string())
    }

    /// Chat request of an OpenAI-shaped API. Azure addresses the deployment in the URL and
    /// authenticates with an `api-key` header; it also wants `max_completion_tokens`, which every
    /// current deployment accepts, and no sampling override (reasoning deployments reject one).
    fn openai_chat(&self, http: &Client, base: &str, messages: &Value, max_tokens: u32, stream: bool) -> Result<reqwest::RequestBuilder, String> {
        if self.provider == AIProvider::Azure {
            let url = crate::ai::config::azure_chat_url(base, &self.model, self.api_version.as_deref())?;
            let mut body = serde_json::json!({ "messages": messages, "max_completion_tokens": max_tokens });
            if stream {
                body["stream"] = true.into();
            }
            return Ok(http.post(url).header("api-key", &self.api_key).json(&body));
        }
        let mut body = serde_json::json!({
            "model": self.model, "messages": messages, "temperature": 0.4, "max_tokens": max_tokens,
        });
        if self.provider == AIProvider::Gemini {
            if let Some(effort) = gemini_reasoning_effort(&self.model) {
                body["reasoning_effort"] = effort.into();
            }
        }
        if stream {
            body["stream"] = true.into();
        }
        let req = http.post(format!("{base}/chat/completions")).json(&body);
        Ok(if self.api_key.is_empty() { req } else { req.bearer_auth(&self.api_key) })
    }

    pub async fn complete(&self, system: &str, user: &str, max_tokens: u32) -> Result<String, String> {
        let json = self.request(system, user, max_tokens).await?;
        answer_text(&self.provider, &json)
    }

    /// Checks that the endpoint, key and model answer a tiny request. The answer itself is not
    /// read: reasoning models may spend a short budget before writing any text.
    pub async fn ping(&self) -> Result<(), String> {
        self.request("You are a test.", "Reply with OK.", 16).await.map(|_| ())
    }

    /// Like `complete`, calling `on_delta` with each piece of text as the provider streams it.
    pub async fn complete_stream(
        &self,
        system: &str,
        user: &str,
        max_tokens: u32,
        mut cancel: Option<CancelGuard>,
        mut on_delta: impl FnMut(&str) + Send,
    ) -> Result<String, String> {
        let base = self.base()?;
        let messages = serde_json::json!([
            {"role": "system", "content": system},
            {"role": "user",   "content": user}
        ]);
        let req = match &self.provider {
            AIProvider::OpenRouter | AIProvider::OpenAI | AIProvider::Gemini | AIProvider::Azure => {
                self.openai_chat(&self.stream_http, &base, &messages, max_tokens, true)?
            }
            AIProvider::Anthropic => {
                let body = serde_json::json!({
                    "model": self.model, "max_tokens": max_tokens, "system": system,
                    "messages": [{"role": "user", "content": user}], "stream": true,
                });
                self.stream_http
                    .post(format!("{base}/messages"))
                    .header("x-api-key", &self.api_key)
                    .header("anthropic-version", "2023-06-01")
                    .json(&body)
            }
            AIProvider::Ollama => {
                let body = serde_json::json!({ "model": self.model, "messages": messages, "stream": true });
                self.stream_http.post(format!("{base}/api/chat")).json(&body)
            }
        };
        let mut resp = tokio::select! {
            r = req.send() => r.map_err(|e| request_error(&self.provider, &e))?,
            _ = until_cancelled(&mut cancel) => return Err(CANCELLED.to_string()),
        };
        if !resp.status().is_success() {
            let status = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            return Err(api_error(&self.provider, status, &text));
        }
        let mut full = String::new();
        let mut buf: Vec<u8> = Vec::new();
        let mut handle = |line: &[u8], full: &mut String| -> Result<(), String> {
            let line = String::from_utf8_lossy(line);
            if let Some(delta) = stream_delta(&self.provider, line.trim_end_matches(['\r', '\n']))? {
                full.push_str(&delta);
                on_delta(&delta);
            }
            Ok(())
        };
        loop {
            let next = tokio::select! {
                c = resp.chunk() => c.map_err(|e| {
                    if e.is_timeout() {
                        format!("The model sent nothing for {} s", STREAM_SILENCE.as_secs())
                    } else {
                        format!("Stream interrupted: {e}")
                    }
                })?,
                _ = until_cancelled(&mut cancel) => return Err(CANCELLED.to_string()),
            };
            let Some(chunk) = next else { break };
            buf.extend_from_slice(&chunk);
            // Split on newlines in bytes: a chunk can end inside a multi-byte character.
            while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
                let line: Vec<u8> = buf.drain(..=pos).collect();
                handle(&line, &mut full)?;
            }
        }
        if !buf.is_empty() {
            handle(&buf, &mut full)?;
        }
        let trimmed = full.trim();
        if trimmed.is_empty() {
            return Err("The model returned an empty answer (it may have spent its token budget on reasoning)".to_string());
        }
        Ok(trimmed.to_string())
    }

    /// Sends one non-streamed chat request and returns the provider's JSON answer.
    async fn request(&self, system: &str, user: &str, max_tokens: u32) -> Result<Value, String> {
        let base = self.base()?;
        let messages = serde_json::json!([
            {"role": "system", "content": system},
            {"role": "user",   "content": user}
        ]);
        let req = match &self.provider {
            AIProvider::OpenRouter | AIProvider::OpenAI | AIProvider::Gemini | AIProvider::Azure => {
                self.openai_chat(&self.http, &base, &messages, max_tokens, false)?
            }
            AIProvider::Anthropic => {
                let body = serde_json::json!({
                    "model": self.model, "max_tokens": max_tokens, "system": system,
                    "messages": [{"role": "user", "content": user}],
                });
                self.http
                    .post(format!("{base}/messages"))
                    .header("x-api-key", &self.api_key)
                    .header("anthropic-version", "2023-06-01")
                    .json(&body)
            }
            AIProvider::Ollama => {
                let body = serde_json::json!({ "model": self.model, "messages": messages, "stream": false });
                self.http.post(format!("{base}/api/chat")).json(&body)
            }
        };
        let resp = req.send().await.map_err(|e| request_error(&self.provider, &e))?;
        if !resp.status().is_success() {
            let status = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            return Err(api_error(&self.provider, status, &text));
        }
        resp.json().await.map_err(|e| format!("Parse error: {e}"))
    }
}

/// The answer text of a non-streamed response. An empty answer cut off by the token limit is
/// what reasoning models do with a small budget: said so, instead of "unexpected response".
pub fn answer_text(provider: &AIProvider, json: &Value) -> Result<String, String> {
    let text = match provider {
        AIProvider::OpenRouter | AIProvider::OpenAI | AIProvider::Gemini | AIProvider::Azure => json["choices"][0]["message"]["content"].as_str(),
        AIProvider::Anthropic => json["content"][0]["text"].as_str(),
        AIProvider::Ollama => json["message"]["content"].as_str(),
    };
    let text = text.map(str::trim).unwrap_or_default();
    if !text.is_empty() {
        return Ok(text.to_string());
    }
    let name = provider.display_name();
    let cut_off = json["choices"][0]["finish_reason"] == "length" || json["stop_reason"] == "max_tokens";
    if cut_off {
        return Err(format!("{name} used its whole token budget before writing an answer (a reasoning model spends it thinking): choose a model or deployment without reasoning"));
    }
    if text_field_present(provider, json) {
        return Err(format!("{name} returned an empty answer"));
    }
    Err(format!("Unexpected {name} response"))
}

fn text_field_present(provider: &AIProvider, json: &Value) -> bool {
    match provider {
        AIProvider::Anthropic => json["content"].is_array(),
        AIProvider::Ollama => json["message"].is_object(),
        _ => json["choices"][0]["message"].is_object(),
    }
}

/// Reasoning effort to send to Gemini's compatible endpoint so a short answer is not eaten by
/// thinking: "none" where thinking can be turned off (2.5 models other than Pro), "low" for the
/// other thinking models; nothing for models without thinking.
pub fn gemini_reasoning_effort(model: &str) -> Option<&'static str> {
    let m = model.trim().to_ascii_lowercase();
    let m = m.strip_prefix("models/").unwrap_or(&m);
    if !m.starts_with("gemini") || m.starts_with("gemini-1") || m.starts_with("gemini-2.0") {
        return None;
    }
    if m.starts_with("gemini-2.5") && !m.contains("pro") {
        return Some("none");
    }
    Some("low")
}

/// A request that got no HTTP answer, in words.
pub fn request_error(provider: &AIProvider, e: &reqwest::Error) -> String {
    let name = provider.display_name();
    if e.is_timeout() {
        format!("{name} did not answer in time: check your connection or the base URL")
    } else if e.is_connect() {
        format!("Could not reach {name}: check your connection or the base URL ({e})")
    } else {
        format!("Request to {name} failed: {e}")
    }
}

/// An HTTP error answer, in words, with the provider's own message when it sent one.
pub fn api_error(provider: &AIProvider, status: u16, body: &str) -> String {
    let name = provider.display_name();
    let hint = match status {
        401 | 403 => format!("{name} rejected the API key ({status}): check it in Settings › AI"),
        402 if *provider == AIProvider::OpenRouter => {
            "OpenRouter needs credits for this model (402). Pick a model marked “free”, or add credits.".to_string()
        }
        400 if *provider == AIProvider::Gemini && body.contains("API key") => {
            format!("{name} rejected the API key (400): check it in Settings › AI")
        }
        404 if *provider == AIProvider::Azure => {
            "Azure OpenAI: deployment or endpoint not found (404): check the resource endpoint, the deployment name and the API version".to_string()
        }
        404 => format!("{name}: model or endpoint not found (404): check the model id and base URL"),
        429 => format!("{name}: rate limited (429): free models have low limits; wait a moment and retry"),
        _ => format!("{name} API error {status}"),
    };
    let detail = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|j| {
            // Google wraps its error object in an array.
            let e = if j.is_array() { &j[0]["error"] } else { &j["error"] };
            e["message"].as_str().or_else(|| e.as_str()).map(str::to_string)
        })
        .unwrap_or_else(|| body.trim().to_string());
    if detail.is_empty() {
        hint
    } else {
        // A hint that is already a full sentence takes the detail as the next one, not after a " · ".
        let sep = if hint.ends_with('.') { " " } else { " · " };
        format!("{hint}{sep}{}", crate::util::truncate_str(detail.trim(), 300))
    }
}

/// Text carried by one line of a streamed response: server-sent events for OpenAI-compatible
/// APIs and Anthropic, JSON lines for Ollama. `Ok(None)` for keep-alives, metadata and the
/// end marker; an error event becomes `Err`.
pub fn stream_delta(provider: &AIProvider, line: &str) -> Result<Option<String>, String> {
    let line = line.trim();
    if line.is_empty() || line.starts_with(':') || line.starts_with("event:") {
        return Ok(None);
    }
    let payload = match provider {
        AIProvider::Ollama => line,
        _ => match line.strip_prefix("data:") {
            Some(p) => p.trim(),
            None => return Ok(None),
        },
    };
    if payload == "[DONE]" {
        return Ok(None);
    }
    let json: Value = match serde_json::from_str(payload) {
        Ok(v) => v,
        Err(_) => return Ok(None),
    };
    if let Some(err) = json.get("error") {
        let msg = err["message"].as_str().or_else(|| err.as_str()).unwrap_or("unknown error");
        return Err(format!("API error: {msg}"));
    }
    let text = match provider {
        AIProvider::OpenRouter | AIProvider::OpenAI | AIProvider::Gemini | AIProvider::Azure => json["choices"][0]["delta"]["content"].as_str(),
        AIProvider::Anthropic => {
            if json["type"] == "content_block_delta" { json["delta"]["text"].as_str() } else { None }
        }
        AIProvider::Ollama => json["message"]["content"].as_str(),
    };
    Ok(text.filter(|t| !t.is_empty()).map(str::to_string))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A local server that streams one Ollama line, then stays silent.
    fn stalling_server() -> String {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut s, _)) = listener.accept() {
                let mut buf = [0u8; 4096];
                let _ = s.read(&mut buf);
                let line = "{\"message\":{\"content\":\"Hel\"},\"done\":false}\n";
                let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n{}\r\n", line.len(), line);
                let _ = s.flush();
                std::thread::sleep(std::time::Duration::from_secs(20));
            }
        });
        format!("http://{addr}")
    }

    #[test]
    fn a_cancelled_stream_stops_while_the_model_is_silent() {
        let cfg = AIConfigFile { provider: AIProvider::Ollama, model: "m".into(), base_url: Some(stalling_server()), template: String::new(), api_version: None };
        let client = AIClient::new(&cfg, String::new());
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let started = std::time::Instant::now();
        let result = rt.block_on(async {
            let guard = CancelGuard::register("test-cancel-1");
            let cancel_later = async {
                tokio::time::sleep(std::time::Duration::from_millis(300)).await;
                cancel_request("test-cancel-1");
                std::future::pending::<()>().await
            };
            let mut got = String::new();
            tokio::select! {
                r = client.complete_stream("s", "u", 10, Some(guard), |d| got.push_str(d)) => (r, got),
                _ = cancel_later => unreachable!(),
            }
        });
        assert_eq!(result.0.unwrap_err(), "Cancelled");
        assert_eq!(result.1, "Hel");
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
        assert!(!crate::util::lock(cancels()).contains_key("test-cancel-1"), "guard unregistered");
    }

    #[test]
    fn a_cancel_sent_before_the_request_registers_still_counts() {
        cancel_request("test-cancel-2");
        let mut guard = CancelGuard::register("test-cancel-2");
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            tokio::time::timeout(std::time::Duration::from_secs(1), guard.cancelled()).await.expect("already cancelled");
        });
    }

    #[test]
    fn http_errors_are_explained() {
        let e = api_error(&AIProvider::OpenRouter, 402, r#"{"error":{"message":"Insufficient credits","code":402}}"#);
        assert!(e.contains("free") && e.ends_with("Insufficient credits"), "{e}");
        assert!(api_error(&AIProvider::OpenAI, 401, "").contains("rejected the API key"));
        assert!(api_error(&AIProvider::OpenRouter, 429, "{}").contains("rate limited"));
        assert_eq!(api_error(&AIProvider::Ollama, 500, "boom"), "Ollama API error 500 · boom");
    }

    fn client_for(provider: AIProvider, model: &str, base: &str, version: Option<&str>) -> AIClient {
        let cfg = AIConfigFile { provider, model: model.into(), base_url: Some(base.into()), template: String::new(), api_version: version.map(str::to_string) };
        AIClient::new(&cfg, "SECRET".into())
    }

    #[test]
    fn azure_request_targets_the_deployment_with_an_api_key_header() {
        let c = client_for(AIProvider::Azure, "my-gpt", "https://r.openai.azure.com/", Some("2025-01-01-preview"));
        let base = c.base().unwrap();
        let msgs = serde_json::json!([{"role": "user", "content": "hi"}]);
        let req = c.openai_chat(&c.http, &base, &msgs, 50, true).unwrap().build().unwrap();
        assert_eq!(req.url().as_str(), "https://r.openai.azure.com/openai/deployments/my-gpt/chat/completions?api-version=2025-01-01-preview");
        assert_eq!(req.headers()["api-key"], "SECRET");
        assert!(req.headers().get("authorization").is_none());
        let body: Value = serde_json::from_slice(req.body().unwrap().as_bytes().unwrap()).unwrap();
        assert_eq!(body["max_completion_tokens"], 50);
        assert_eq!(body["stream"], true);
        assert!(body.get("model").is_none() && body.get("temperature").is_none());
    }

    #[test]
    fn azure_without_endpoint_or_deployment_is_refused() {
        let cfg = AIConfigFile { provider: AIProvider::Azure, model: "d".into(), base_url: None, template: String::new(), api_version: None };
        assert!(AIClient::new(&cfg, "k".into()).base().unwrap_err().contains("endpoint"));
        let c = client_for(AIProvider::Azure, " ", "https://r.openai.azure.com", None);
        assert!(c.openai_chat(&c.http, "https://r.openai.azure.com", &serde_json::json!([]), 1, false).is_err());
    }

    #[test]
    fn gemini_uses_the_openai_compatible_endpoint_with_bearer_auth() {
        let cfg = AIConfigFile { provider: AIProvider::Gemini, model: "gemini-2.5-flash".into(), base_url: None, template: String::new(), api_version: None };
        let c = AIClient::new(&cfg, "SECRET".into());
        let base = c.base().unwrap();
        let req = c.openai_chat(&c.http, &base, &serde_json::json!([]), 20, false).unwrap().build().unwrap();
        assert_eq!(req.url().as_str(), "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
        assert_eq!(req.headers()["authorization"], "Bearer SECRET");
        let body: Value = serde_json::from_slice(req.body().unwrap().as_bytes().unwrap()).unwrap();
        assert_eq!(body["model"], "gemini-2.5-flash");
    }

    #[test]
    fn gemini_and_azure_errors_are_friendly() {
        let g = api_error(&AIProvider::Gemini, 400, r#"[{"error":{"code":400,"message":"API key not valid. Please pass a valid API key."}}]"#);
        assert!(g.contains("rejected the API key") && g.contains("API key not valid"), "{g}");
        assert!(api_error(&AIProvider::Azure, 404, r#"{"error":{"code":"DeploymentNotFound","message":"The API deployment does not exist."}}"#).contains("deployment name"));
        assert!(api_error(&AIProvider::Azure, 401, "{}").contains("rejected the API key"));
        assert!(api_error(&AIProvider::Gemini, 403, "{}").contains("rejected the API key"));
        assert!(api_error(&AIProvider::Azure, 429, "{}").contains("rate limited"));
    }

    #[test]
    fn reasoning_models_that_run_out_of_budget_are_explained() {
        let cut = serde_json::json!({"choices":[{"message":{"role":"assistant","content":""},"finish_reason":"length"}]});
        let e = answer_text(&AIProvider::Azure, &cut).unwrap_err();
        assert!(e.contains("token budget") && e.contains("Azure OpenAI"), "{e}");
        let null_content = serde_json::json!({"choices":[{"message":{"content":null},"finish_reason":"length"}]});
        assert!(answer_text(&AIProvider::Gemini, &null_content).unwrap_err().contains("token budget"));
        let ok = serde_json::json!({"choices":[{"message":{"content":" hi "},"finish_reason":"stop"}]});
        assert_eq!(answer_text(&AIProvider::OpenAI, &ok).unwrap(), "hi");
        assert!(answer_text(&AIProvider::OpenAI, &serde_json::json!({})).unwrap_err().starts_with("Unexpected"));
        let empty = serde_json::json!({"choices":[{"message":{"content":""},"finish_reason":"stop"}]});
        assert!(answer_text(&AIProvider::OpenAI, &empty).unwrap_err().contains("empty"));
    }

    #[test]
    fn gemini_asks_for_little_or_no_thinking() {
        assert_eq!(gemini_reasoning_effort("gemini-2.5-flash"), Some("none"));
        assert_eq!(gemini_reasoning_effort("models/gemini-2.5-flash-lite"), Some("none"));
        assert_eq!(gemini_reasoning_effort("gemini-2.5-pro"), Some("low"));
        assert_eq!(gemini_reasoning_effort("gemini-3-flash"), Some("low"));
        assert_eq!(gemini_reasoning_effort("gemini-flash-latest"), Some("low"));
        assert_eq!(gemini_reasoning_effort("gemini-2.0-flash"), None);
        assert_eq!(gemini_reasoning_effort("gemma-3-27b-it"), None);
        let c = client_for(AIProvider::Gemini, "gemini-2.5-flash", "https://generativelanguage.googleapis.com/v1beta/openai", None);
        let req = c.openai_chat(&c.http, "https://generativelanguage.googleapis.com/v1beta/openai", &serde_json::json!([]), 20, false).unwrap().build().unwrap();
        let body: Value = serde_json::from_slice(req.body().unwrap().as_bytes().unwrap()).unwrap();
        assert_eq!(body["reasoning_effort"], "none");
        let az = client_for(AIProvider::Azure, "d", "https://r.openai.azure.com", None);
        let req = az.openai_chat(&az.http, "https://r.openai.azure.com", &serde_json::json!([]), 20, false).unwrap().build().unwrap();
        let body: Value = serde_json::from_slice(req.body().unwrap().as_bytes().unwrap()).unwrap();
        assert!(body.get("reasoning_effort").is_none(), "accepted values differ per Azure model");
    }

    #[test]
    fn azure_stream_ignores_the_empty_filter_chunk() {
        let p = AIProvider::Azure;
        assert_eq!(stream_delta(&p, r#"data: {"choices":[],"prompt_filter_results":[]}"#).unwrap(), None);
        assert_eq!(stream_delta(&p, r#"data: {"choices":[{"delta":{"content":"ok"}}]}"#).unwrap().as_deref(), Some("ok"));
    }

    #[test]
    fn openai_stream_lines() {
        let p = AIProvider::OpenAI;
        assert_eq!(stream_delta(&p, r#"data: {"choices":[{"delta":{"content":"Hel"}}]}"#).unwrap().as_deref(), Some("Hel"));
        assert_eq!(stream_delta(&p, r#"data: {"choices":[{"delta":{"role":"assistant"}}]}"#).unwrap(), None);
        assert_eq!(stream_delta(&p, "data: [DONE]").unwrap(), None);
        assert_eq!(stream_delta(&p, ": OPENROUTER PROCESSING").unwrap(), None);
        assert!(stream_delta(&p, r#"data: {"error":{"message":"rate limited"}}"#).unwrap_err().contains("rate limited"));
    }

    #[test]
    fn anthropic_stream_lines() {
        let p = AIProvider::Anthropic;
        assert_eq!(stream_delta(&p, "event: content_block_delta").unwrap(), None);
        assert_eq!(
            stream_delta(&p, r#"data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lo"}}"#).unwrap().as_deref(),
            Some("lo")
        );
        assert_eq!(stream_delta(&p, r#"data: {"type":"message_stop"}"#).unwrap(), None);
        assert!(stream_delta(&p, r#"data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#).is_err());
    }

    #[test]
    fn ollama_stream_lines() {
        let p = AIProvider::Ollama;
        assert_eq!(stream_delta(&p, r#"{"message":{"role":"assistant","content":"é"},"done":false}"#).unwrap().as_deref(), Some("é"));
        assert_eq!(stream_delta(&p, r#"{"message":{"content":""},"done":true}"#).unwrap(), None);
    }
}
