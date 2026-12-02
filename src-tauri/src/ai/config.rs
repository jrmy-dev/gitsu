use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use crate::git::types::{GitError, GitResult};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum AIProvider {
    #[serde(rename = "openrouter")]
    OpenRouter,
    #[serde(rename = "anthropic")]
    Anthropic,
    #[serde(rename = "openai")]
    OpenAI,
    #[serde(rename = "ollama")]
    Ollama,
    #[serde(rename = "gemini")]
    Gemini,
    #[serde(rename = "azure")]
    Azure,
}

impl AIProvider {
    pub fn from_str(s: &str) -> Result<Self, String> {
        match s {
            "openrouter" => Ok(Self::OpenRouter),
            "anthropic" => Ok(Self::Anthropic),
            "openai" => Ok(Self::OpenAI),
            "ollama" => Ok(Self::Ollama),
            "gemini" => Ok(Self::Gemini),
            "azure" => Ok(Self::Azure),
            _ => Err(format!("Unknown AI provider: {s}")),
        }
    }

    pub fn keyring_user(&self) -> &'static str {
        match self {
            Self::OpenRouter => "openrouter",
            Self::Anthropic => "anthropic",
            Self::OpenAI => "openai",
            Self::Ollama => "ollama",
            Self::Gemini => "gemini",
            Self::Azure => "azure",
        }
    }

    pub fn to_str(&self) -> &'static str {
        self.keyring_user()
    }

    /// Local Ollama servers are unauthenticated.
    pub fn requires_key(&self) -> bool {
        !matches!(self, Self::Ollama)
    }

    /// Endpoint used when no base URL is configured.
    pub fn default_base_url(&self) -> &'static str {
        match self {
            Self::OpenRouter => "https://openrouter.ai/api/v1",
            Self::Anthropic => "https://api.anthropic.com/v1",
            Self::OpenAI => "https://api.openai.com/v1",
            Self::Ollama => "http://localhost:11434",
            // Google's OpenAI-compatible surface: same chat and model-list shapes, Bearer auth.
            Self::Gemini => "https://generativelanguage.googleapis.com/v1beta/openai",
            // Every Azure resource has its own host.
            Self::Azure => "",
        }
    }

    /// Providers with no public endpoint: the user must enter one.
    pub fn endpoint_required(&self) -> bool {
        matches!(self, Self::Azure)
    }

    pub fn display_name(&self) -> &'static str {
        match self {
            Self::OpenRouter => "OpenRouter",
            Self::Anthropic => "Anthropic",
            Self::OpenAI => "OpenAI",
            Self::Ollama => "Ollama",
            Self::Gemini => "Google Gemini",
            Self::Azure => "Azure OpenAI",
        }
    }
}

/// Where a request goes, for the data-sent preview (never contains the key).
pub fn display_endpoint(cfg: &AIConfigFile) -> String {
    let base = cfg.base_url.as_deref().map(str::trim).filter(|u| !u.is_empty());
    if cfg.provider == AIProvider::Azure {
        return match base {
            Some(b) => azure_chat_url(b, &cfg.model, cfg.api_version.as_deref()).unwrap_or_else(|_| b.to_string()),
            None => "Azure resource endpoint not set".to_string(),
        };
    }
    base.unwrap_or(cfg.provider.default_base_url()).to_string()
}

/// Azure OpenAI data-plane version used when none is configured (latest generally available).
pub const DEFAULT_AZURE_API_VERSION: &str = "2024-10-21";

/// Chat-completions URL of an Azure OpenAI deployment (`model` holds the deployment name).
pub fn azure_chat_url(endpoint: &str, deployment: &str, api_version: Option<&str>) -> Result<String, String> {
    let deployment = deployment.trim();
    if deployment.is_empty() {
        return Err("Enter the Azure deployment name".to_string());
    }
    if !deployment.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) {
        return Err("The Azure deployment name may only contain letters, digits, '-', '_' and '.'".to_string());
    }
    let version = api_version.map(str::trim).filter(|v| !v.is_empty()).unwrap_or(DEFAULT_AZURE_API_VERSION);
    if !version.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(format!("Invalid Azure API version: {version}"));
    }
    Ok(format!(
        "{}/openai/deployments/{deployment}/chat/completions?api-version={version}",
        endpoint.trim().trim_end_matches('/')
    ))
}

/// Model of a new configuration: OpenRouter's router picks a suitable model per request.
pub const DEFAULT_MODEL: &str = "openrouter/auto";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AIConfigFile {
    pub provider: AIProvider,
    pub model: String,
    pub base_url: Option<String>,
    pub template: String,
    /// Azure OpenAI only.
    #[serde(default)]
    pub api_version: Option<String>,
}

fn config_path() -> GitResult<PathBuf> {
    crate::settings_manager::config_file("ai_config.json").map_err(GitError::Git)
}

pub fn load_config() -> Option<AIConfigFile> {
    let content = std::fs::read_to_string(config_path().ok()?).ok()?;
    serde_json::from_str(&content).ok()
}

pub fn save_config(cfg: &AIConfigFile) -> GitResult<()> {
    let path = config_path()?;
    let json = serde_json::to_string_pretty(cfg).map_err(|e| GitError::Git(e.to_string()))?;
    crate::settings_manager::write_atomic(&path, &json).map_err(GitError::Git)
}

pub fn store_key(provider: &AIProvider, key: &str) -> Result<(), String> {
    keyring::Entry::new("gitsu_ai", provider.keyring_user())
        .map_err(|e| e.to_string())?
        .set_password(key)
        .map_err(|e| e.to_string())
}

/// API key to use for `provider`: empty for keyless providers (Ollama), error if missing otherwise.
pub fn resolve_key(provider: &AIProvider) -> Result<String, String> {
    if !provider.requires_key() {
        return Ok(get_key(provider).ok().flatten().unwrap_or_default());
    }
    get_key(provider)?.ok_or_else(|| {
        format!("No API key saved for {} — open Settings · AI", provider.display_name())
    })
}

/// Rejects endpoints that would carry API keys and code in clear text: `https://` only,
/// except plain `http://` to a server on this machine (Ollama).
pub fn validate_base_url(url: &str) -> Result<(), String> {
    let parsed = url::Url::parse(url.trim()).map_err(|_| format!("Invalid base URL: {}", url.trim()))?;
    let local = match parsed.host() {
        Some(url::Host::Domain(d)) => d.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    };
    match parsed.scheme() {
        "https" if parsed.host().is_some() => Ok(()),
        "http" if local => Ok(()),
        "http" => Err("Plain http:// is only allowed for a local server (localhost / 127.0.0.1); use https://".to_string()),
        _ => Err(format!("Unsupported base URL: {}", url.trim())),
    }
}

fn same_endpoint(a: &str, b: &str) -> bool {
    a.trim().trim_end_matches('/').eq_ignore_ascii_case(b.trim().trim_end_matches('/'))
}

/// Base URL and key for a connection test of unsaved form values. The stored key is only
/// ever sent to the endpoint it was saved for: a different base URL needs the key typed in,
/// otherwise anyone able to call the command could redirect the saved key to their server.
pub fn connection_test_target(
    provider: &AIProvider,
    base_url: Option<String>,
    api_key: Option<String>,
    saved: Option<&AIConfigFile>,
    stored_key: impl FnOnce() -> Result<String, String>,
) -> Result<(Option<String>, String), String> {
    let saved_url = saved
        .filter(|c| &c.provider == provider)
        .and_then(|c| c.base_url.clone())
        .filter(|u| !u.trim().is_empty());
    let override_url = base_url.filter(|u| !u.trim().is_empty());
    let effective = override_url.clone().or(saved_url.clone());
    match &effective {
        Some(url) => validate_base_url(url)?,
        None if provider.endpoint_required() => {
            return Err(format!("Enter the {} resource endpoint (e.g. https://my-resource.openai.azure.com)", provider.display_name()));
        }
        None => {}
    }
    if let Some(key) = api_key.filter(|k| !k.trim().is_empty()) {
        return Ok((effective, key));
    }
    let saved_endpoint = saved_url.as_deref().unwrap_or(provider.default_base_url());
    let redirected = override_url.as_deref().is_some_and(|u| !same_endpoint(u, saved_endpoint));
    if !redirected {
        return Ok((effective, stored_key()?));
    }
    if provider.requires_key() {
        return Err("Enter the API key to test a different base URL — the saved key is only sent to the saved endpoint".to_string());
    }
    Ok((effective, String::new()))
}

pub fn get_key(provider: &AIProvider) -> Result<Option<String>, String> {
    let entry = keyring::Entry::new("gitsu_ai", provider.keyring_user())
        .map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(k) => Ok(Some(k)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved(provider: AIProvider, base_url: Option<&str>) -> AIConfigFile {
        AIConfigFile {
            provider,
            model: "m".to_string(),
            base_url: base_url.map(str::to_string),
            template: "conventional".to_string(),
            api_version: None,
        }
    }

    fn stored() -> Result<String, String> {
        Ok("STORED".to_string())
    }

    #[test]
    fn base_url_must_be_https_or_local_http() {
        for ok in ["https://api.openai.com/v1", "http://localhost:11434", "http://127.0.0.1:8080/v1", "http://[::1]:1"] {
            assert!(validate_base_url(ok).is_ok(), "{ok}");
        }
        for bad in ["http://evil.example/v1", "http://localhost.evil.com", "http://10.0.0.2", "ftp://x", "file:///etc", "nope"] {
            assert!(validate_base_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn stored_key_never_goes_to_a_new_endpoint() {
        let cfg = saved(AIProvider::OpenAI, None);
        let err = connection_test_target(&AIProvider::OpenAI, Some("https://attacker.example/v1".into()), None, Some(&cfg), stored)
            .unwrap_err();
        assert!(err.contains("API key"), "{err}");

        // Explicit key: allowed anywhere https.
        let (url, key) = connection_test_target(&AIProvider::OpenAI, Some("https://proxy.example/v1".into()), Some("typed".into()), Some(&cfg), stored).unwrap();
        assert_eq!((url.as_deref(), key.as_str()), (Some("https://proxy.example/v1"), "typed"));

        // Same endpoint as saved (or the default one): stored key is used.
        let (_, key) = connection_test_target(&AIProvider::OpenAI, Some("https://api.openai.com/v1/".into()), None, Some(&cfg), stored).unwrap();
        assert_eq!(key, "STORED");
        let (url, key) = connection_test_target(&AIProvider::OpenAI, None, None, Some(&cfg), stored).unwrap();
        assert_eq!((url, key.as_str()), (None, "STORED"));

        let custom = saved(AIProvider::OpenRouter, Some("https://gw.example/v1"));
        let (url, key) = connection_test_target(&AIProvider::OpenRouter, None, None, Some(&custom), stored).unwrap();
        assert_eq!((url.as_deref(), key.as_str()), (Some("https://gw.example/v1"), "STORED"));
        assert!(connection_test_target(&AIProvider::OpenRouter, Some("https://other.example".into()), None, Some(&custom), stored).is_err());
    }

    #[test]
    fn azure_needs_an_endpoint_and_gemini_does_not() {
        let err = connection_test_target(&AIProvider::Azure, None, Some("k".into()), None, stored).unwrap_err();
        assert!(err.contains("endpoint"), "{err}");
        let (url, _) = connection_test_target(&AIProvider::Azure, Some("https://r.openai.azure.com".into()), Some("k".into()), None, stored).unwrap();
        assert_eq!(url.as_deref(), Some("https://r.openai.azure.com"));
        assert!(connection_test_target(&AIProvider::Gemini, None, None, None, stored).is_ok());
        assert!(AIProvider::from_str("azure").is_ok() && AIProvider::from_str("gemini").is_ok());
    }

    #[test]
    fn preview_endpoint_shows_the_real_target() {
        let mut cfg = saved(AIProvider::Azure, Some("https://r.openai.azure.com"));
        cfg.model = "dep".into();
        assert_eq!(display_endpoint(&cfg), "https://r.openai.azure.com/openai/deployments/dep/chat/completions?api-version=2024-10-21");
        assert_eq!(display_endpoint(&saved(AIProvider::Gemini, None)), "https://generativelanguage.googleapis.com/v1beta/openai");
        assert_eq!(display_endpoint(&saved(AIProvider::Azure, None)), "Azure resource endpoint not set");
    }

    #[test]
    fn azure_chat_url_is_built_from_deployment_and_version() {
        assert_eq!(
            azure_chat_url("https://r.openai.azure.com/", " gpt-4o ", Some("2025-01-01-preview")).unwrap(),
            "https://r.openai.azure.com/openai/deployments/gpt-4o/chat/completions?api-version=2025-01-01-preview"
        );
        assert!(azure_chat_url("https://r.openai.azure.com", "d", None).unwrap().ends_with("api-version=2024-10-21"));
        assert!(azure_chat_url("https://r.openai.azure.com", "", None).is_err());
        assert!(azure_chat_url("https://r.openai.azure.com", "a/b", None).is_err());
        assert!(azure_chat_url("https://r.openai.azure.com", "d", Some("x&y=1")).is_err());
    }

    #[test]
    fn plaintext_remote_endpoint_is_refused_even_with_key() {
        let err = connection_test_target(&AIProvider::OpenAI, Some("http://evil.example/v1".into()), Some("k".into()), None, stored)
            .unwrap_err();
        assert!(err.contains("http://"), "{err}");
    }

    #[test]
    fn keyless_local_ollama_works_without_stored_key() {
        let (url, key) = connection_test_target(&AIProvider::Ollama, Some("http://127.0.0.1:11434".into()), None, None, || Err("no keyring".into())).unwrap();
        assert_eq!((url.as_deref(), key.as_str()), (Some("http://127.0.0.1:11434"), ""));
    }
}
