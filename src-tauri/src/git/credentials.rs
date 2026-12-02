//! "Forget saved credentials": the HTTPS logins Gitsu asked the credential helper to remember
//! (`git credential approve`) are listed in `stored_credentials.json`, so they can be rejected
//! again (`git credential reject`) together with the provider tokens Gitsu keeps in the keychain.
//! Only the host and user name are listed, never a secret.

use serde::{Deserialize, Serialize};

const FILE: &str = "stored_credentials.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredCredential {
    /// `https://host[:port]`: what the helper keys a login by.
    pub origin: String,
    pub username: String,
    /// Repository the login was approved from: its own config may name a helper the global
    /// one does not, so `reject` has to run from there too.
    #[serde(default)]
    pub repo: Option<String>,
}

/// What forgetting did, for the confirmation toast.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ForgetReport {
    /// Hosts whose login the credential helper was asked to drop.
    pub hosts: Vec<String>,
    /// Provider accounts (tokens in the keychain) removed.
    pub accounts: usize,
    /// Steps that failed, readable.
    pub errors: Vec<String>,
}

/// `https://user:pw@Host:8443/a/b.git?x` -> `https://host:8443`.
pub(crate) fn origin_of(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    Some(match parsed.port() {
        Some(p) => format!("{}://{}:{}", parsed.scheme(), host, p),
        None => format!("{}://{}", parsed.scheme(), host),
    })
}

/// Input of `git credential reject`: the login to drop, no secret needed.
pub(crate) fn reject_input(c: &StoredCredential) -> Option<String> {
    if [c.origin.as_str(), c.username.as_str()].iter().any(|f| f.contains(['\n', '\r', '\0'])) {
        return None;
    }
    let host = c.origin.split_once("://")?;
    let mut input = format!("protocol={}\nhost={}\n", host.0, host.1);
    if !c.username.is_empty() {
        input.push_str(&format!("username={}\n", c.username));
    }
    input.push('\n');
    Some(input)
}

fn load_from(path: &std::path::Path) -> Vec<StoredCredential> {
    std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn update(f: impl FnOnce(&mut Vec<StoredCredential>)) -> Result<(), String> {
    let path = crate::settings_manager::config_file(FILE)?;
    let lock = crate::settings_manager::file_lock(&path);
    let _guard = crate::util::lock(&lock);
    let mut list = load_from(&path);
    f(&mut list);
    let json = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
    crate::settings_manager::write_atomic_locked(&path, &json)
}

/// Remembers that `username` was stored for the host of `url`, approved from `repo`.
pub fn record(url: &str, username: &str, repo: Option<&std::path::Path>) {
    let Some(origin) = origin_of(url) else { return };
    let entry = StoredCredential { origin, username: username.to_string(), repo: repo.map(|p| p.to_string_lossy().into_owned()) };
    if let Err(e) = update(|list| {
        if !list.contains(&entry) {
            list.push(entry);
        }
    }) {
        tracing::warn!(error = %e, "could not record a stored credential");
    }
}

pub fn list() -> Vec<StoredCredential> {
    crate::settings_manager::config_file(FILE).map(|p| load_from(&p)).unwrap_or_default()
}

/// Asks Git to forget the login (the OS credential manager removes it like for `git credential reject`).
fn reject(c: &StoredCredential) -> Result<(), String> {
    reject_with(c, &[])
}

/// `reject` with extra `git` arguments before the subcommand (`-c credential.helper=…`).
fn reject_with(c: &StoredCredential, git_args: &[&str]) -> Result<(), String> {
    let input = reject_input(c).ok_or_else(|| format!("'{}' cannot be forgotten", c.origin))?;
    let mut cmd = crate::util::git_command();
    if let Some(dir) = c.repo.as_deref().map(std::path::Path::new).filter(|d| d.is_dir()) {
        cmd.current_dir(dir);
    }
    cmd.args(git_args).args(["credential", "reject"]);
    let out = crate::util::command_output(cmd, Some(input.into_bytes()))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!("git credential reject failed for {}: {}", c.origin, String::from_utf8_lossy(&out.stderr).trim()))
    }
}

/// Rejects every remembered login (from the repository it was approved in), deletes the
/// provider tokens and the self-hosted servers added for them, and drops what was rejected from
/// the list. AI provider keys and SSH keys are kept.
pub fn forget_all() -> ForgetReport {
    use crate::providers::{self, hosts, ProviderType};
    let mut report = ForgetReport::default();

    let mut rejected = Vec::new();
    for c in list() {
        match reject(&c) {
            Ok(()) => {
                report.hosts.push(c.origin.split_once("://").map(|(_, h)| h.to_string()).unwrap_or(c.origin.clone()));
                rejected.push(c);
            }
            Err(e) => report.errors.push(e),
        }
    }
    report.hosts.sort();
    report.hosts.dedup();

    let mut accounts: Vec<(ProviderType, Option<String>)> =
        [ProviderType::GitHub, ProviderType::GitLab, ProviderType::Bitbucket].into_iter().map(|p| (p, None)).collect();
    accounts.extend(hosts::load_hosts().into_iter().map(|h| (h.provider, Some(h.host))));
    for (provider, host) in accounts {
        let service = hosts::keyring_service(&provider, host.as_deref());
        let token_gone = match providers::get_token_for(&service) {
            Ok(None) => true,
            Ok(Some(_)) => match providers::delete_token_for(&service) {
                Ok(()) => {
                    report.accounts += 1;
                    true
                }
                Err(e) => {
                    report.errors.push(format!("Could not remove the {} token: {}", service, e));
                    false
                }
            },
            Err(e) => {
                report.errors.push(format!("Could not read the {} token: {}", service, e));
                false
            }
        };
        // A host stays listed while its token could not be removed, so a retry still finds it.
        if let (Some(h), true) = (&host, token_gone) {
            if let Err(e) = hosts::remove_host(&provider, h) {
                report.errors.push(e);
            }
        }
    }

    // Logins that could not be rejected stay listed for the next attempt.
    if let Err(e) = update(|list| list.retain(|c| !rejected.contains(c))) {
        report.errors.push(e);
    }
    report
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origins_drop_credentials_paths_and_case() {
        assert_eq!(origin_of("https://user:pw@GitHub.com/a/b.git?x=1").as_deref(), Some("https://github.com"));
        assert_eq!(origin_of("https://git.corp:8443/r.git").as_deref(), Some("https://git.corp:8443"));
        assert_eq!(origin_of("http://localhost:3000/r").as_deref(), Some("http://localhost:3000"));
        assert_eq!(origin_of("ssh://git@host/r.git"), None);
        assert_eq!(origin_of("git@github.com:a/b.git"), None);
    }

    #[test]
    fn reject_input_names_protocol_host_and_user_only() {
        let c = StoredCredential { origin: "https://git.corp:8443".into(), username: "jo".into(), repo: None };
        assert_eq!(reject_input(&c).unwrap(), "protocol=https\nhost=git.corp:8443\nusername=jo\n\n");
        let anonymous = StoredCredential { origin: "https://github.com".into(), username: String::new(), repo: None };
        assert_eq!(reject_input(&anonymous).unwrap(), "protocol=https\nhost=github.com\n\n");
        let injected = StoredCredential { origin: "https://github.com".into(), username: "a\npassword=x".into(), repo: None };
        assert_eq!(reject_input(&injected), None, "a field cannot add attributes");
    }

    #[test]
    fn rejecting_a_login_removes_it_from_the_helper_store_and_only_that_one() {
        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("creds").to_string_lossy().replace('\\', "/");
        let entry = |user: &str, host: &str| format!("https://{}:{}@{}\n", user, "pw", host);
        let stored = [entry("jo", "git.corp:8443"), entry("bob", "git.corp:8443"), entry("jo", "github.com")].concat();
        std::fs::write(&store, stored).unwrap();
        let helper = format!("credential.helper=store --file={}", store);
        let jo = StoredCredential { origin: "https://git.corp:8443".into(), username: "jo".into(), repo: None };
        reject_with(&jo, &["-c", "credential.helper=", "-c", &helper]).unwrap();
        let left = std::fs::read_to_string(&store).unwrap();
        assert!(!left.contains(&entry("jo", "git.corp:8443")), "{left}");
        assert!(left.contains(&entry("bob", "git.corp:8443")) && left.contains(&entry("jo", "github.com")), "{left}");
    }

    #[test]
    fn a_login_approved_from_a_repository_is_rejected_from_there() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        git2::Repository::init(&repo).unwrap();
        let store = dir.path().join("creds").to_string_lossy().replace('\\', "/");
        let entry = |user: &str| format!("https://{}:{}@git.corp:8443\n", user, "pw");
        std::fs::write(&store, [entry("jo"), entry("bob")].concat()).unwrap();
        // Only this repository's config knows the helper; the empty value drops any global one.
        let config = std::fs::read_to_string(repo.join(".git/config")).unwrap();
        let local = format!("{}[credential]\n\thelper =\n\thelper = store --file={}\n", config, store);
        std::fs::write(repo.join(".git/config"), local).unwrap();

        let from_elsewhere = StoredCredential { origin: "https://git.corp:8443".into(), username: "jo".into(), repo: None };
        reject(&from_elsewhere).unwrap();
        assert!(std::fs::read_to_string(&store).unwrap().contains(&entry("jo")), "a helper only the repository names is out of reach without it");

        let from_repo = StoredCredential { repo: Some(repo.to_string_lossy().into_owned()), ..from_elsewhere };
        reject(&from_repo).unwrap();
        let left = std::fs::read_to_string(&store).unwrap();
        assert!(!left.contains(&entry("jo")) && left.contains(&entry("bob")), "{left}");
    }

    #[test]
    fn a_stored_list_round_trips_and_ignores_garbage() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);
        assert!(load_from(&path).is_empty());
        std::fs::write(&path, "not json").unwrap();
        assert!(load_from(&path).is_empty());
        let list = vec![StoredCredential { origin: "https://github.com".into(), username: "jo".into(), repo: None }];
        std::fs::write(&path, serde_json::to_string(&list).unwrap()).unwrap();
        assert_eq!(load_from(&path), list);
    }
}
