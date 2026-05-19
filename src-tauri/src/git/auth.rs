use git2::{Cred, CredentialType, RemoteCallbacks};

pub fn make_callbacks<'a>() -> RemoteCallbacks<'a> {
    let mut callbacks = RemoteCallbacks::new();
    let mut attempts = 0u32;
    callbacks.credentials(move |url, username, allowed| {
        attempts += 1;
        if attempts > 3 {
            return Err(git2::Error::from_str("Authentication failed after multiple attempts"));
        }

        let user = username.unwrap_or("git");

        if allowed.contains(CredentialType::SSH_KEY) {
            if let Ok(cred) = Cred::ssh_key_from_agent(user) {
                return Ok(cred);
            }
            if let Some(home) = dirs::home_dir() {
                for key in &["id_ed25519", "id_rsa", "id_ecdsa"] {
                    let p = home.join(".ssh").join(key);
                    if p.exists() {
                        if let Ok(cred) = Cred::ssh_key(user, None, &p, None) {
                            return Ok(cred);
                        }
                    }
                }
            }
        }

        if allowed.contains(CredentialType::USER_PASS_PLAINTEXT) {
            // Git Credential Manager / credential helper (handles Windows + GCM)
            if let Ok(cfg) = git2::Config::open_default() {
                if let Ok(cred) = Cred::credential_helper(&cfg, url, username) {
                    return Ok(cred);
                }
            }
            // Fallback: keyring
            if let Ok(entry) = keyring::Entry::new("gitsu", user) {
                if let Ok(pw) = entry.get_password() {
                    return Cred::userpass_plaintext(user, &pw);
                }
            }
        }

        if allowed.contains(CredentialType::DEFAULT) {
            if let Ok(cred) = Cred::default() {
                return Ok(cred);
            }
        }

        Err(git2::Error::from_str(
            "No credentials available — configure SSH agent, GCM, or store token in keyring",
        ))
    });
    callbacks
}
