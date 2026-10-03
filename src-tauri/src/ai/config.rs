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
}

impl AIProvider {
    pub fn from_str(s: &str) -> Result<Self, String> {
        match s {
            "openrouter" => Ok(Self::OpenRouter),
            "anthropic" => Ok(Self::Anthropic),
            "openai" => Ok(Self::OpenAI),
            "ollama" => Ok(Self::Ollama),
            _ => Err(format!("Unknown AI provider: {s}")),
        }
    }

    pub fn keyring_user(&self) -> &'static str {
        match self {
            Self::OpenRouter => "openrouter",
            Self::Anthropic => "anthropic",
            Self::OpenAI => "openai",
            Self::Ollama => "ollama",
        }
    }

    pub fn to_str(&self) -> &'static str {
        self.keyring_user()
    }

    /// Local Ollama servers are unauthenticated.
    pub fn requires_key(&self) -> bool {
        !matches!(self, Self::Ollama)
    }

    pub fn display_name(&self) -> &'static str {
        match self {
            Self::OpenRouter => "OpenRouter",
            Self::Anthropic => "Anthropic",
            Self::OpenAI => "OpenAI",
            Self::Ollama => "Ollama",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AIConfigFile {
    pub provider: AIProvider,
    pub model: String,
    pub base_url: Option<String>,
    pub template: String,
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

pub fn get_key(provider: &AIProvider) -> Result<Option<String>, String> {
    let entry = keyring::Entry::new("gitsu_ai", provider.keyring_user())
        .map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(k) => Ok(Some(k)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}
