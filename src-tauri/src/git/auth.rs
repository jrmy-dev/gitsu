use git2::{Cred, CredentialType, RemoteCallbacks};

pub fn make_callbacks<'a>() -> RemoteCallbacks<'a> {
    let mut callbacks = RemoteCallbacks::new();
    callbacks.credentials(|_url, username, allowed| {
        let user = username.unwrap_or("git");

        if allowed.contains(CredentialType::SSH_KEY) {
            // Try SSH agent first
            if let Ok(cred) = Cred::ssh_key_from_agent(user) {
                return Ok(cred);
            }
            // Try default SSH keys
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
            if let Ok(entry) = keyring::Entry::new("gitsu", user) {
                if let Ok(pw) = entry.get_password() {
                    return Cred::userpass_plaintext(user, &pw);
                }
            }
        }

        Err(git2::Error::from_str(
            "No credentials available — configure SSH agent or store token in keyring",
        ))
    });
    callbacks
}
