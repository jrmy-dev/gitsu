pub mod bitbucket;
pub mod github;
pub mod gitlab;
pub mod types;

pub use types::*;

use keyring::Entry;

/// HTTP client with timeouts so a stalled provider API never hangs the UI forever.
pub fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

pub fn store_token(provider: &ProviderType, token: &str) -> Result<(), String> {
    let entry = Entry::new(provider.keyring_service(), "pat").map_err(|e| e.to_string())?;
    entry.set_password(token).map_err(|e| e.to_string())
}

pub fn get_token(provider: &ProviderType) -> Result<Option<String>, String> {
    let entry = Entry::new(provider.keyring_service(), "pat").map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(t) => Ok(Some(t)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn delete_token(provider: &ProviderType) -> Result<(), String> {
    let entry = Entry::new(provider.keyring_service(), "pat").map_err(|e| e.to_string())?;
    match entry.delete_credential() {
        Ok(_) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}
