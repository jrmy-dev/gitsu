use reqwest::Client;
use serde_json::Value;
use crate::ai::config::{AIConfigFile, AIProvider};

pub struct AIClient {
    provider: AIProvider,
    api_key: String,
    model: String,
    base_url: Option<String>,
    http: Client,
}

impl AIClient {
    pub fn new(cfg: &AIConfigFile, api_key: String) -> Self {
        AIClient {
            provider: cfg.provider.clone(),
            api_key,
            model: cfg.model.clone(),
            base_url: cfg.base_url.clone(),
            http: Client::builder()
                .connect_timeout(std::time::Duration::from_secs(10))
                .timeout(std::time::Duration::from_secs(120))
                .build()
                .unwrap_or_else(|_| Client::new()),
        }
    }

    /// Configured base URL (without trailing slash) or the provider default.
    fn base(&self, default: &str) -> String {
        self.base_url
            .as_deref()
            .map(str::trim)
            .filter(|u| !u.is_empty())
            .unwrap_or(default)
            .trim_end_matches('/')
            .to_string()
    }

    pub async fn complete(&self, system: &str, user: &str, max_tokens: u32) -> Result<String, String> {
        match &self.provider {
            AIProvider::OpenRouter | AIProvider::OpenAI => {
                self.openai_compat(system, user, max_tokens).await
            }
            AIProvider::Anthropic => self.anthropic(system, user, max_tokens).await,
            AIProvider::Ollama => self.ollama(system, user).await,
        }
    }

    async fn openai_compat(&self, system: &str, user: &str, max_tokens: u32) -> Result<String, String> {
        let base = self.base(match &self.provider {
            AIProvider::OpenRouter => "https://openrouter.ai/api/v1",
            _ => "https://api.openai.com/v1",
        });
        let body = serde_json::json!({
            "model": self.model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user",   "content": user}
            ],
            "temperature": 0.4,
            "max_tokens": max_tokens,
        });
        let mut req = self.http.post(format!("{base}/chat/completions"));
        if !self.api_key.is_empty() {
            req = req.bearer_auth(&self.api_key);
        }
        let resp = req
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Request failed: {e}"))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("API {status}: {}", crate::util::truncate_str(text.trim(), 500)));
        }
        let json: Value = resp.json().await.map_err(|e| format!("Parse error: {e}"))?;
        json["choices"][0]["message"]["content"]
            .as_str()
            .map(|s| s.trim().to_string())
            .ok_or_else(|| "Unexpected response format".to_string())
    }

    async fn anthropic(&self, system: &str, user: &str, max_tokens: u32) -> Result<String, String> {
        let body = serde_json::json!({
            "model": self.model,
            "max_tokens": max_tokens,
            "system": system,
            "messages": [{"role": "user", "content": user}],
        });
        let base = self.base("https://api.anthropic.com/v1");
        let resp = self.http
            .post(format!("{base}/messages"))
            .header("x-api-key", &self.api_key)
            .header("anthropic-version", "2023-06-01")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Request failed: {e}"))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("API {status}: {}", crate::util::truncate_str(text.trim(), 500)));
        }
        let json: Value = resp.json().await.map_err(|e| format!("Parse error: {e}"))?;
        json["content"][0]["text"]
            .as_str()
            .map(|s| s.trim().to_string())
            .ok_or_else(|| "Unexpected Anthropic response".to_string())
    }

    async fn ollama(&self, system: &str, user: &str) -> Result<String, String> {
        let base = self.base("http://localhost:11434");
        let body = serde_json::json!({
            "model": self.model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user",   "content": user}
            ],
            "stream": false,
        });
        let resp = self.http
            .post(format!("{base}/api/chat"))
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Ollama request failed: {e}"))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("Ollama {status}: {}", crate::util::truncate_str(text.trim(), 500)));
        }
        let json: Value = resp.json().await.map_err(|e| format!("Parse error: {e}"))?;
        json["message"]["content"]
            .as_str()
            .map(|s| s.trim().to_string())
            .ok_or_else(|| "Unexpected Ollama response".to_string())
    }
}
