use git2::{Config, Cred, CredentialType, RemoteCallbacks, Repository};
use std::path::PathBuf;

/// Private keys tried after the SSH agent, in order.
const SSH_KEY_FILES: [&str; 3] = ["id_ed25519", "id_ecdsa", "id_rsa"];
/// Hard stop: libgit2 calls the credential callback again after every rejection.
const MAX_ATTEMPTS: u32 = 10;

/// Callbacks using the global git config for credential helpers.
pub fn make_callbacks<'a>() -> RemoteCallbacks<'a> {
    build_callbacks(Config::open_default().ok())
}

/// Callbacks using the repository config (repo + global + system) for credential helpers.
pub fn make_callbacks_for_repo<'a>(repo: &Repository) -> RemoteCallbacks<'a> {
    build_callbacks(repo.config().ok().or_else(|| Config::open_default().ok()))
}

fn build_callbacks<'a>(config: Option<Config>) -> RemoteCallbacks<'a> {
    let mut callbacks = RemoteCallbacks::new();
    let mut state = CredentialState::default();
    callbacks.credentials(move |url, username, allowed| {
        state.next(url, username, allowed, config.as_ref())
    });
    callbacks
}

/// Walks through credential sources, one per callback invocation, so a rejected
/// credential moves on to the next source instead of looping forever.
#[derive(Default)]
struct CredentialState {
    attempts: u32,
    username_sent: bool,
    ssh_step: usize,
    http_step: usize,
    default_tried: bool,
}

impl CredentialState {
    fn next(
        &mut self,
        url: &str,
        username: Option<&str>,
        allowed: CredentialType,
        config: Option<&Config>,
    ) -> Result<Cred, git2::Error> {
        self.attempts += 1;
        if self.attempts > MAX_ATTEMPTS {
            return Err(auth_failed(url));
        }

        // SSH URLs without "user@": libgit2 first asks for the username alone.
        if allowed.contains(CredentialType::USERNAME) && !self.username_sent {
            self.username_sent = true;
            return Cred::username(username.unwrap_or("git"));
        }

        if allowed.contains(CredentialType::SSH_KEY) {
            let user = username.unwrap_or("git");
            while self.ssh_step <= SSH_KEY_FILES.len() {
                let step = self.ssh_step;
                self.ssh_step += 1;
                if step == 0 {
                    if let Ok(cred) = Cred::ssh_key_from_agent(user) {
                        return Ok(cred);
                    }
                    continue;
                }
                if let Some((private, public)) = ssh_key_paths(SSH_KEY_FILES[step - 1]) {
                    if let Ok(cred) = Cred::ssh_key(user, public.as_deref(), &private, None) {
                        return Ok(cred);
                    }
                }
            }
        }

        if allowed.contains(CredentialType::USER_PASS_PLAINTEXT) {
            while self.http_step < 2 {
                let step = self.http_step;
                self.http_step += 1;
                if step == 0 {
                    if let Some(cfg) = config {
                        if let Ok(cred) = Cred::credential_helper(cfg, url, username) {
                            return Ok(cred);
                        }
                    }
                } else if let Some((user, token)) = provider_token(url, username) {
                    return Cred::userpass_plaintext(&user, &token);
                }
            }
        }

        if allowed.contains(CredentialType::DEFAULT) && !self.default_tried {
            self.default_tried = true;
            return Cred::default();
        }

        Err(auth_failed(url))
    }
}

fn auth_failed(url: &str) -> git2::Error {
    git2::Error::from_str(&format!(
        "Authentication failed for {}. Configure an SSH key or agent, a git credential helper, \
         or add a personal access token in Settings.",
        crate::util::redact_url_credentials(url)
    ))
}

fn ssh_key_paths(name: &str) -> Option<(PathBuf, Option<PathBuf>)> {
    let dir = dirs::home_dir()?.join(".ssh");
    let private = dir.join(name);
    if !private.exists() {
        return None;
    }
    let public = dir.join(format!("{}.pub", name));
    Some((private, public.exists().then_some(public)))
}

/// Keyring service and token username for a URL on a hosted provider. Tokens are only ever
/// offered over HTTPS to the exact provider host: substring matches would leak them to look-alike
/// hosts (`git.attacker.io/github-tools/x.git`), and SSH / scp-style URLs never use tokens.
fn provider_for_url(url: &str) -> Option<(&'static str, &'static str)> {
    let parsed = url::Url::parse(url).ok()?;
    if parsed.scheme() != "https" || parsed.port().is_some() {
        return None;
    }
    match parsed.host_str()?.to_ascii_lowercase().as_str() {
        "github.com" => Some(("gitsu-github", "x-access-token")),
        "gitlab.com" => Some(("gitsu-gitlab", "oauth2")),
        "bitbucket.org" => Some(("gitsu-bitbucket", "x-token-auth")),
        _ => None,
    }
}

/// Personal access token stored by the provider settings (see providers/mod.rs),
/// with the username each host expects for token authentication.
fn provider_token(url: &str, username: Option<&str>) -> Option<(String, String)> {
    let (service, default_user) = provider_for_url(url)?;
    let token = keyring::Entry::new(service, "pat").ok()?.get_password().ok()?;
    if token.is_empty() {
        return None;
    }
    let user = username.filter(|u| !u.is_empty()).unwrap_or(default_user);
    Some((user.to_string(), token))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_only_for_exact_https_provider_hosts() {
        assert_eq!(provider_for_url("https://github.com/o/r.git").map(|p| p.0), Some("gitsu-github"));
        assert_eq!(provider_for_url("https://GitHub.com/o/r").map(|p| p.0), Some("gitsu-github"));
        assert_eq!(provider_for_url("https://user@gitlab.com/o/r.git").map(|p| p.0), Some("gitsu-gitlab"));
        assert_eq!(provider_for_url("https://bitbucket.org/o/r.git").map(|p| p.0), Some("gitsu-bitbucket"));

        for url in [
            "https://git.attacker.io/github-tools/x.git",
            "https://github.com.attacker.io/o/r.git",
            "https://attacker.io/github.com/o/r.git",
            "https://notgithub.com/o/r.git",
            "https://api.github.com.evil/o/r",
            "https://gitlab.example.com/o/r.git",
            "https://github.com:8443/o/r.git",
            "http://github.com/o/r.git",
            "ssh://git@github.com/o/r.git",
            "git@github.com:o/r.git",
            "git://github.com/o/r.git",
            "file:///github.com/o/r",
            "not a url",
        ] {
            assert!(provider_for_url(url).is_none(), "{url}");
        }
    }

    #[test]
    fn auth_error_hides_credentials() {
        let msg = auth_failed("https://user:secret@github.com/o/r.git").message().to_string();
        assert!(!msg.contains("secret"), "{msg}");
        assert!(msg.contains("https://github.com/o/r.git"), "{msg}");
    }
}
