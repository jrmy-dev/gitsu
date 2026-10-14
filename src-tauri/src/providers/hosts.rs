//! Self-hosted GitHub Enterprise Server and GitLab self-managed instances. Each configured host
//! has its own token in the keychain (service `gitsu-github@<host>` / `gitsu-gitlab@<host>`);
//! the host list lives in `provider_hosts.json` (never in `settings.json`, which the UI rewrites).

use super::ProviderType;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostConfig {
    pub provider: ProviderType,
    /// Lowercase host name, with `:port` only when it is not 443.
    pub host: String,
}

const FILE: &str = "provider_hosts.json";

/// Hosts served by the public services: a self-hosted entry must never shadow them.
const PUBLIC_HOSTS: &[&str] = &["github.com", "api.github.com", "gitlab.com", "bitbucket.org", "api.bitbucket.org"];

/// `https://Git.Example.com/` → `git.example.com`. Only an `https://` origin is accepted: no
/// credentials, path, query or fragment, so a token can only ever be sent to that origin.
pub fn normalize_host_url(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    let with_scheme = if trimmed.contains("://") { trimmed.to_string() } else { format!("https://{}", trimmed) };
    let url = url::Url::parse(&with_scheme).map_err(|_| format!("'{}' is not a valid URL", trimmed))?;
    if url.scheme() != "https" {
        return Err("The server address must start with https://".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("The server address must not contain a user name or password".into());
    }
    if !(url.path().is_empty() || url.path() == "/") || url.query().is_some() || url.fragment().is_some() {
        return Err("Enter the server address only (for example https://git.example.com), without a path".into());
    }
    let host = url.host_str().ok_or("The server address has no host name")?.to_ascii_lowercase();
    if PUBLIC_HOSTS.contains(&host.as_str()) {
        return Err(format!("{} is a public service: connect it in its own row", host));
    }
    if !host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') || host.starts_with('.') || host.ends_with('.') {
        return Err(format!("'{}' is not a valid host name", host));
    }
    Ok(match url.port() {
        Some(port) => format!("{}:{}", host, port),
        None => host,
    })
}

/// Validates a host string coming back from the UI (already normalized when it was added).
pub fn check_host(host: &str) -> Result<String, String> {
    let normalized = normalize_host_url(host)?;
    if normalized != host {
        return Err(format!("Invalid host '{}'", host));
    }
    Ok(normalized)
}

/// REST API root of an account.
pub fn api_base(provider: &ProviderType, host: Option<&str>) -> String {
    match (provider, host) {
        (ProviderType::GitHub, None) => "https://api.github.com".into(),
        (ProviderType::GitHub, Some(h)) => format!("https://{}/api/v3", h),
        (ProviderType::GitLab, None) => "https://gitlab.com/api/v4".into(),
        (ProviderType::GitLab, Some(h)) => format!("https://{}/api/v4", h),
        (ProviderType::Bitbucket, _) => "https://api.bitbucket.org/2.0".into(),
    }
}

/// GitHub GraphQL endpoint (needed for the few mutations REST lacks).
pub fn graphql_url(host: Option<&str>) -> String {
    match host {
        None => "https://api.github.com/graphql".into(),
        Some(h) => format!("https://{}/api/graphql", h),
    }
}

pub fn keyring_service(provider: &ProviderType, host: Option<&str>) -> String {
    match host {
        None => provider.keyring_service().to_string(),
        Some(h) => format!("{}@{}", provider.keyring_service(), h),
    }
}

/// Token page of a self-hosted instance.
pub fn token_page(provider: &ProviderType, host: &str) -> String {
    match provider {
        ProviderType::GitLab => format!("https://{}/-/user_settings/personal_access_tokens", host),
        _ => format!("https://{}/settings/tokens", host),
    }
}

pub fn load_hosts() -> Vec<HostConfig> {
    let Ok(path) = crate::settings_manager::config_file(FILE) else { return Vec::new() };
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<HostConfig>>(&s).ok())
        .unwrap_or_default()
        .into_iter()
        // A hand-edited file must not be able to bypass the address rules.
        .filter(|h| h.provider != ProviderType::Bitbucket && check_host(&h.host).is_ok())
        .collect()
}

fn update_hosts(f: impl FnOnce(&mut Vec<HostConfig>)) -> Result<(), String> {
    let path = crate::settings_manager::config_file(FILE)?;
    let lock = crate::settings_manager::file_lock(&path);
    let _guard = crate::util::lock(&lock);
    let mut hosts = load_hosts();
    f(&mut hosts);
    let json = serde_json::to_string_pretty(&hosts).map_err(|e| e.to_string())?;
    crate::settings_manager::write_atomic_locked(&path, &json)
}

pub fn add_host(config: HostConfig) -> Result<(), String> {
    update_hosts(|hosts| {
        if !hosts.contains(&config) {
            hosts.push(config);
        }
    })
}

pub fn remove_host(provider: &ProviderType, host: &str) -> Result<(), String> {
    update_hosts(|hosts| hosts.retain(|h| !(h.provider == *provider && h.host == host)))
}

pub fn is_configured(provider: &ProviderType, host: &str) -> bool {
    load_hosts().iter().any(|h| h.provider == *provider && h.host == host)
}

/// The account a Git URL belongs to, under the exact-host rule: `https://` only, the host (and
/// port) exactly a public service on its default port or a configured self-hosted origin.
/// Returns the keyring service and the user name the host expects for token authentication.
pub fn token_target(url: &str, hosts: &[HostConfig]) -> Option<(String, &'static str)> {
    let parsed = url::Url::parse(url).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    if parsed.port().is_none() {
        match host.as_str() {
            "github.com" => return Some(("gitsu-github".into(), "x-access-token")),
            "gitlab.com" => return Some(("gitsu-gitlab".into(), "oauth2")),
            "bitbucket.org" => return Some(("gitsu-bitbucket".into(), "x-token-auth")),
            _ => {}
        }
    }
    let key = match parsed.port() {
        Some(p) => format!("{}:{}", host, p),
        None => host,
    };
    let found = hosts.iter().find(|h| h.host == key)?;
    let user = match found.provider {
        ProviderType::GitLab => "oauth2",
        _ => "x-access-token",
    };
    Some((keyring_service(&found.provider, Some(&found.host)), user))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_urls_are_normalized_or_refused() {
        assert_eq!(normalize_host_url("https://Git.Example.com/").unwrap(), "git.example.com");
        assert_eq!(normalize_host_url("git.example.com").unwrap(), "git.example.com");
        assert_eq!(normalize_host_url("https://git.example.com:443").unwrap(), "git.example.com");
        assert_eq!(normalize_host_url("https://git.example.com:8443").unwrap(), "git.example.com:8443");
        for bad in [
            "http://git.example.com",
            "https://user:pw@git.example.com",
            "https://git.example.com/gitlab",
            "https://git.example.com/?x=1",
            "https://github.com",
            "https://GITLAB.com/",
            "ssh://git.example.com",
            "",
        ] {
            assert!(normalize_host_url(bad).is_err(), "{bad}");
        }
        assert!(check_host("git.example.com").is_ok());
        assert!(check_host("Git.example.com").is_err());
        assert!(check_host("git.example.com/x").is_err());
    }

    #[test]
    fn api_bases() {
        assert_eq!(api_base(&ProviderType::GitHub, None), "https://api.github.com");
        assert_eq!(api_base(&ProviderType::GitHub, Some("ghe.corp")), "https://ghe.corp/api/v3");
        assert_eq!(api_base(&ProviderType::GitLab, Some("git.corp:8443")), "https://git.corp:8443/api/v4");
        assert_eq!(api_base(&ProviderType::GitLab, None), "https://gitlab.com/api/v4");
        assert_eq!(graphql_url(Some("ghe.corp")), "https://ghe.corp/api/graphql");
        assert_eq!(keyring_service(&ProviderType::GitLab, Some("git.corp")), "gitsu-gitlab@git.corp");
        assert_eq!(keyring_service(&ProviderType::GitHub, None), "gitsu-github");
    }

    #[test]
    fn tokens_match_configured_hosts_exactly() {
        let hosts = vec![
            HostConfig { provider: ProviderType::GitLab, host: "git.corp".into() },
            HostConfig { provider: ProviderType::GitHub, host: "ghe.corp:8443".into() },
        ];
        assert_eq!(token_target("https://git.corp/team/app.git", &hosts), Some(("gitsu-gitlab@git.corp".into(), "oauth2")));
        assert_eq!(token_target("https://GIT.corp:443/team/app.git", &hosts), Some(("gitsu-gitlab@git.corp".into(), "oauth2")));
        assert_eq!(token_target("https://ghe.corp:8443/o/r.git", &hosts), Some(("gitsu-github@ghe.corp:8443".into(), "x-access-token")));
        assert_eq!(token_target("https://github.com/o/r.git", &hosts).map(|t| t.0), Some("gitsu-github".into()));
        for url in [
            "https://git.corp:8443/team/app.git",
            "https://ghe.corp/o/r.git",
            "http://git.corp/team/app.git",
            "ssh://git@git.corp/team/app.git",
            "git@git.corp:team/app.git",
            "https://git.corp.evil.io/team/app.git",
            "https://evil.io/git.corp/app.git",
            "https://sub.git.corp/team/app.git",
        ] {
            assert!(token_target(url, &hosts).is_none(), "{url}");
        }
    }
}
