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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AIConfigFile {
    pub provider: AIProvider,
    pub model: String,
    pub base_url: Option<String>,
    pub template: String,
}

fn config_path() -> PathBuf {
    let mut p = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    p.push(".gitsu");
    p.push("ai_config.json");
    p
}

pub fn load_config() -> Option<AIConfigFile> {
    let content = std::fs::read_to_string(config_path()).ok()?;
    serde_json::from_str(&content).ok()
}

pub fn save_config(cfg: &AIConfigFile) -> GitResult<()> {
    let path = config_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(GitError::Io)?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| GitError::Git(e.to_string()))?;
    std::fs::write(&path, json).map_err(GitError::Io)
}

pub fn store_key(provider: &AIProvider, key: &str) -> Result<(), String> {
    keyring::Entry::new("gitsu_ai", provider.keyring_user())
        .map_err(|e| e.to_string())?
        .set_password(key)
        .map_err(|e| e.to_string())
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
