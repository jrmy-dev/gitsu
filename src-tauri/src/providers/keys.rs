//! Public keys of the connected GitHub / GitLab account: list them (to avoid duplicates) and
//! add an SSH key (authentication and/or signing) or a GPG key. Public hosts only, like the
//! other provider clients.

use super::repos::{authorized, error_message, label};
use super::ProviderType;
use serde::Serialize;
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum KeyList {
    /// SSH keys used to authenticate Git operations.
    SshAuth,
    /// SSH keys that verify commit signatures.
    SshSigning,
    Gpg,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AccountKey {
    pub id: String,
    pub title: String,
    pub list: KeyList,
    /// The SSH public key line, or the GPG key id(s) (primary and subkeys, upper case hex).
    pub key: String,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct AccountKeys {
    pub keys: Vec<AccountKey>,
    /// Lists that could not be read, with why (often a missing token scope).
    pub errors: Vec<String>,
}

const GITHUB: &str = "https://api.github.com";
const GITLAB: &str = "https://gitlab.com/api/v4";

/// Endpoints listed for a provider, with the list each fills.
pub fn list_urls(provider: &ProviderType) -> Vec<(KeyList, String)> {
    match provider {
        ProviderType::GitHub => vec![
            (KeyList::SshAuth, format!("{}/user/keys?per_page=100", GITHUB)),
            (KeyList::SshSigning, format!("{}/user/ssh_signing_keys?per_page=100", GITHUB)),
            (KeyList::Gpg, format!("{}/user/gpg_keys?per_page=100", GITHUB)),
        ],
        // GitLab returns every SSH key once, with its `usage_type`.
        ProviderType::GitLab => vec![
            (KeyList::SshAuth, format!("{}/user/keys?per_page=100", GITLAB)),
            (KeyList::Gpg, format!("{}/user/gpg_keys?per_page=100", GITLAB)),
        ],
        ProviderType::Bitbucket => Vec::new(),
    }
}

fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

/// Keys of one list response.
pub fn parse_keys(provider: &ProviderType, list: KeyList, body: &Value) -> Vec<AccountKey> {
    let Some(items) = body.as_array() else { return Vec::new() };
    let mut out = Vec::new();
    for item in items {
        let id = text(&item["id"]);
        match (provider, list) {
            (_, KeyList::Gpg) => {
                // GitHub: `key_id` plus subkeys; GitLab: only the armored key.
                let mut ids: Vec<String> = vec![text(&item["key_id"])];
                if let Some(subs) = item["subkeys"].as_array() {
                    ids.extend(subs.iter().map(|s| text(&s["key_id"])));
                }
                ids.retain(|i| !i.is_empty());
                let title = text(&item["name"]);
                let emails: Vec<String> = item["emails"].as_array().map(|a| a.iter().map(|e| text(&e["email"])).filter(|e| !e.is_empty()).collect()).unwrap_or_default();
                let title = if !title.is_empty() { title } else { emails.join(", ") };
                let key = if ids.is_empty() { text(&item["key"]) } else { ids.join(" ").to_ascii_uppercase() };
                out.push(AccountKey { id, title, list, key });
            }
            (ProviderType::GitLab, _) => {
                let usage = item["usage_type"].as_str().unwrap_or("auth_and_signing");
                let key = text(&item["key"]);
                let title = text(&item["title"]);
                if usage != "signing" {
                    out.push(AccountKey { id: id.clone(), title: title.clone(), list: KeyList::SshAuth, key: key.clone() });
                }
                if usage != "auth" {
                    out.push(AccountKey { id, title, list: KeyList::SshSigning, key });
                }
            }
            _ => out.push(AccountKey { id, title: text(&item["title"]), list, key: text(&item["key"]) }),
        }
    }
    out
}

/// Same SSH key: same type and key data, whatever the comment.
pub fn same_ssh_key(a: &str, b: &str) -> bool {
    let core = |k: &str| k.split_whitespace().take(2).collect::<Vec<_>>().join(" ");
    let (a, b) = (core(a), core(b));
    !a.is_empty() && a == b
}

/// Whether the GPG key `fingerprint` is already on the account (GitHub lists key ids, the
/// last 16 hex digits of the fingerprint).
pub fn gpg_key_listed(keys: &[AccountKey], fingerprint: &str) -> bool {
    let fpr = fingerprint.to_ascii_uppercase();
    keys.iter()
        .filter(|k| k.list == KeyList::Gpg)
        .flat_map(|k| k.key.split_whitespace())
        .any(|id| id.len() >= 8 && fpr.ends_with(&id.to_ascii_uppercase()))
}

/// What to add: an SSH public key (for authentication, signing or both) or an armored GPG key.
#[derive(Debug, Clone, PartialEq)]
pub enum NewKey<'a> {
    Ssh { key: &'a str, auth: bool, signing: bool },
    Gpg { armored: &'a str },
}

/// The POST requests adding `key` (GitHub needs one per SSH use, GitLab one with a usage type).
pub fn upload_requests(provider: &ProviderType, title: &str, key: &NewKey<'_>) -> Result<Vec<(KeyList, String, Value)>, String> {
    let title = title.trim();
    if title.is_empty() || title.len() > 200 || title.chars().any(char::is_control) {
        return Err("Enter a title for the key".into());
    }
    match key {
        NewKey::Ssh { key, auth, signing } => {
            let key = key.trim();
            if crate::git::keys::parse_public_key(key).is_none() {
                return Err("This is not an OpenSSH public key".into());
            }
            if !auth && !signing {
                return Err("Choose authentication, signing or both".into());
            }
            match provider {
                ProviderType::GitHub => {
                    let mut out = Vec::new();
                    if *auth {
                        out.push((KeyList::SshAuth, format!("{}/user/keys", GITHUB), json!({ "title": title, "key": key })));
                    }
                    if *signing {
                        out.push((KeyList::SshSigning, format!("{}/user/ssh_signing_keys", GITHUB), json!({ "title": title, "key": key })));
                    }
                    Ok(out)
                }
                ProviderType::GitLab => {
                    let usage = match (auth, signing) {
                        (true, true) => "auth_and_signing",
                        (true, false) => "auth",
                        _ => "signing",
                    };
                    let list = if *auth { KeyList::SshAuth } else { KeyList::SshSigning };
                    Ok(vec![(list, format!("{}/user/keys", GITLAB), json!({ "title": title, "key": key, "usage_type": usage }))])
                }
                ProviderType::Bitbucket => Err("Adding keys is available for GitHub and GitLab".into()),
            }
        }
        NewKey::Gpg { armored } => {
            if !armored.contains("-----BEGIN PGP PUBLIC KEY BLOCK-----") {
                return Err("This is not an armored GPG public key".into());
            }
            match provider {
                ProviderType::GitHub => Ok(vec![(KeyList::Gpg, format!("{}/user/gpg_keys", GITHUB), json!({ "name": title, "armored_public_key": armored }))]),
                ProviderType::GitLab => Ok(vec![(KeyList::Gpg, format!("{}/user/gpg_keys", GITLAB), json!({ "key": armored }))]),
                ProviderType::Bitbucket => Err("Adding keys is available for GitHub and GitLab".into()),
            }
        }
    }
}

/// The token permission a list needs, as the provider names it.
pub fn scope_hint(provider: &ProviderType, list: KeyList) -> &'static str {
    match (provider, list) {
        (ProviderType::GitHub, KeyList::SshAuth) => "the admin:public_key scope (classic token: write:public_key, read:public_key; fine-grained token: \"Git SSH keys\" read and write)",
        (ProviderType::GitHub, KeyList::SshSigning) => "the admin:ssh_signing_key scope (classic token: write:ssh_signing_key; fine-grained token: \"SSH signing keys\" read and write)",
        (ProviderType::GitHub, KeyList::Gpg) => "the admin:gpg_key scope (classic token: write:gpg_key, read:gpg_key; fine-grained token: \"GPG keys\" read and write)",
        (ProviderType::GitLab, _) => "the api scope",
        (ProviderType::Bitbucket, _) => "a token for GitHub or GitLab",
    }
}

/// A readable error for a failed key request: missing permissions are explained.
pub fn explain_failure(provider: &ProviderType, list: KeyList, status: u16, body: &Value) -> String {
    let detail = error_message(body).unwrap_or_else(|| format!("HTTP {}", status));
    // GitHub answers 404 to a token without the scope, GitLab 403 "insufficient_scope".
    let scope_problem = matches!(status, 401 | 403) || (status == 404 && *provider == ProviderType::GitHub) || detail.contains("insufficient_scope");
    if scope_problem {
        format!(
            "{} refused the request ({}). The token needs {}: create one with it at {} and connect it again in Settings › Accounts.",
            label(provider),
            detail,
            scope_hint(provider, list),
            provider.settings_page_url()
        )
    } else {
        format!("{}: {}", label(provider), detail)
    }
}

/// Every key of the account; lists that cannot be read are reported in `errors`.
pub async fn list(provider: &ProviderType, token: &str) -> Result<AccountKeys, String> {
    let urls = list_urls(provider);
    if urls.is_empty() {
        return Err("Listing keys is available for GitHub and GitLab".into());
    }
    let client = super::http_client();
    let mut result = AccountKeys::default();
    for (list, url) in urls {
        let resp = authorized(provider, client.get(&url), token).send().await.map_err(|e| e.to_string())?;
        let status = resp.status();
        let body: Value = resp.json().await.unwrap_or_default();
        if status.is_success() {
            result.keys.extend(parse_keys(provider, list, &body));
        } else {
            result.errors.push(explain_failure(provider, list, status.as_u16(), &body));
        }
    }
    Ok(result)
}

/// Requests still needed given the keys already on the account: (to send, lists where the key
/// already is). GitLab holds an SSH key once with one usage type and cannot add it again: a
/// key present without every requested use is an error explaining what to change.
type UploadRequest = (KeyList, String, Value);

pub fn pending_requests(
    provider: &ProviderType,
    requests: Vec<UploadRequest>,
    key: &NewKey<'_>,
    fingerprint: Option<&str>,
    existing: &[AccountKey],
) -> Result<(Vec<UploadRequest>, Vec<KeyList>), String> {
    let present = |list: KeyList| match key {
        NewKey::Ssh { key, .. } => existing.iter().any(|k| k.list == list && same_ssh_key(&k.key, key)),
        NewKey::Gpg { .. } => fingerprint.is_some_and(|f| gpg_key_listed(existing, f)),
    };
    if let (ProviderType::GitLab, NewKey::Ssh { key: ssh, auth, signing }) = (provider, key) {
        let has_auth = present(KeyList::SshAuth);
        let has_signing = present(KeyList::SshSigning);
        if has_auth || has_signing {
            let mut already = Vec::new();
            if *auth && has_auth {
                already.push(KeyList::SshAuth);
            }
            if *signing && has_signing {
                already.push(KeyList::SshSigning);
            }
            let missing: Vec<&str> = [(*auth && !has_auth, "authentication"), (*signing && !has_signing, "signing")]
                .into_iter()
                .filter_map(|(m, name)| m.then_some(name))
                .collect();
            if missing.is_empty() {
                return Ok((Vec::new(), already));
            }
            let title = existing
                .iter()
                .find(|k| k.list != KeyList::Gpg && same_ssh_key(&k.key, ssh))
                .map(|k| format!(" (\"{}\")", k.title))
                .unwrap_or_default();
            return Err(format!(
                "This key is already on your GitLab account{} but not for {}. GitLab keeps a key once with a single usage type: on GitLab, delete it and add it again here with both uses, or change its usage type to \"Authentication & Signing\" if your GitLab version allows it.",
                title,
                missing.join(" and ")
            ));
        }
    }
    let (already, todo): (Vec<_>, Vec<_>) = requests.into_iter().partition(|(list, _, _)| present(*list));
    Ok((todo, already.into_iter().map(|(list, _, _)| list).collect()))
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AddedKey {
    pub added: Vec<KeyList>,
    /// Uses for which the key was already on the account (nothing sent).
    pub already_present: Vec<KeyList>,
}

/// Adds `key` to the account, skipping the uses it already has (stops at the first failure).
/// `fingerprint`: of a GPG key, to recognize it in GitHub's list.
pub async fn add(provider: &ProviderType, token: &str, title: &str, key: &NewKey<'_>, fingerprint: Option<&str>) -> Result<AddedKey, String> {
    let requests = upload_requests(provider, title, key)?;
    // A list that cannot be read only means duplicates are not detected: the service refuses them.
    let existing = list(provider, token).await.map(|k| k.keys).unwrap_or_default();
    let (todo, already_present) = pending_requests(provider, requests, key, fingerprint, &existing)?;
    let client = super::http_client();
    let mut added = Vec::new();
    for (list, url, body) in todo {
        let resp = authorized(provider, client.post(&url), token).json(&body).send().await.map_err(|e| e.to_string())?;
        let status = resp.status();
        if !status.is_success() {
            let data: Value = resp.json().await.unwrap_or_default();
            return Err(explain_failure(provider, list, status.as_u16(), &data));
        }
        added.push(list);
    }
    Ok(AddedKey { added, already_present })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SSH: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEz4yL0rX5sd7Ah1gOOnGB9dQOdT0LXvEdycQyz1kgW3 me@laptop";

    #[test]
    fn github_requests_one_per_use() {
        let reqs = upload_requests(&ProviderType::GitHub, " Laptop ", &NewKey::Ssh { key: SSH, auth: true, signing: true }).unwrap();
        assert_eq!(reqs.len(), 2);
        assert_eq!(reqs[0].1, "https://api.github.com/user/keys");
        assert_eq!(reqs[0].2, json!({ "title": "Laptop", "key": SSH }));
        assert_eq!((reqs[1].0, reqs[1].1.as_str()), (KeyList::SshSigning, "https://api.github.com/user/ssh_signing_keys"));
        let gpg = "-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nxx\n-----END PGP PUBLIC KEY BLOCK-----\n";
        let reqs = upload_requests(&ProviderType::GitHub, "Work", &NewKey::Gpg { armored: gpg }).unwrap();
        assert_eq!(reqs[0].2, json!({ "name": "Work", "armored_public_key": gpg }));
        assert!(upload_requests(&ProviderType::GitHub, "x", &NewKey::Ssh { key: SSH, auth: false, signing: false }).is_err());
        assert!(upload_requests(&ProviderType::GitHub, "x", &NewKey::Ssh { key: "nope", auth: true, signing: false }).is_err());
        assert!(upload_requests(&ProviderType::GitHub, " ", &NewKey::Ssh { key: SSH, auth: true, signing: false }).is_err());
        assert!(upload_requests(&ProviderType::GitHub, "x", &NewKey::Gpg { armored: "private" }).is_err());
    }

    #[test]
    fn gitlab_requests_carry_the_usage_type() {
        let reqs = upload_requests(&ProviderType::GitLab, "Laptop", &NewKey::Ssh { key: SSH, auth: true, signing: true }).unwrap();
        assert_eq!(reqs.len(), 1);
        assert_eq!(reqs[0].1, "https://gitlab.com/api/v4/user/keys");
        assert_eq!(reqs[0].2["usage_type"], "auth_and_signing");
        let reqs = upload_requests(&ProviderType::GitLab, "Laptop", &NewKey::Ssh { key: SSH, auth: false, signing: true }).unwrap();
        assert_eq!((reqs[0].0, reqs[0].2["usage_type"].as_str()), (KeyList::SshSigning, Some("signing")));
        let gpg = "-----BEGIN PGP PUBLIC KEY BLOCK-----\nx\n";
        assert_eq!(upload_requests(&ProviderType::GitLab, "W", &NewKey::Gpg { armored: gpg }).unwrap()[0].2, json!({ "key": gpg }));
        assert!(upload_requests(&ProviderType::Bitbucket, "W", &NewKey::Gpg { armored: gpg }).is_err());
    }

    #[test]
    fn list_responses_are_parsed() {
        let gh_ssh = json!([{ "id": 1, "title": "Laptop", "key": "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEz4yL0rX5sd7Ah1gOOnGB9dQOdT0LXvEdycQyz1kgW3" }]);
        let keys = parse_keys(&ProviderType::GitHub, KeyList::SshAuth, &gh_ssh);
        assert_eq!(keys, vec![AccountKey { id: "1".into(), title: "Laptop".into(), list: KeyList::SshAuth, key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEz4yL0rX5sd7Ah1gOOnGB9dQOdT0LXvEdycQyz1kgW3".into() }]);
        assert!(same_ssh_key(&keys[0].key, SSH), "comment ignored");
        assert!(!same_ssh_key("ssh-ed25519 AAAA", SSH));

        let gh_gpg = json!([{ "id": 7, "name": null, "key_id": "3262eff25ba0d270", "emails": [{ "email": "me@example.com" }], "subkeys": [{ "key_id": "4a595d4c72ee49c7" }] }]);
        let keys = parse_keys(&ProviderType::GitHub, KeyList::Gpg, &gh_gpg);
        assert_eq!(keys[0].key, "3262EFF25BA0D270 4A595D4C72EE49C7");
        assert_eq!(keys[0].title, "me@example.com");
        assert!(gpg_key_listed(&keys, "0123456789abcdef01233262EFF25BA0D270"));
        assert!(!gpg_key_listed(&keys, "0123456789ABCDEF0123456789ABCDEF01234567"));

        let gl_ssh = json!([
            { "id": 1, "title": "A", "key": SSH, "usage_type": "auth_and_signing" },
            { "id": 2, "title": "B", "key": SSH, "usage_type": "signing" },
            { "id": 3, "title": "C", "key": SSH }
        ]);
        let keys = parse_keys(&ProviderType::GitLab, KeyList::SshAuth, &gl_ssh);
        let lists: Vec<(String, KeyList)> = keys.iter().map(|k| (k.id.clone(), k.list)).collect();
        assert_eq!(lists, vec![
            ("1".into(), KeyList::SshAuth), ("1".into(), KeyList::SshSigning),
            ("2".into(), KeyList::SshSigning),
            ("3".into(), KeyList::SshAuth), ("3".into(), KeyList::SshSigning),
        ]);
        let gl_gpg = json!([{ "id": 4, "key": "-----BEGIN PGP PUBLIC KEY BLOCK-----", "created_at": "2026-01-01" }]);
        assert_eq!(parse_keys(&ProviderType::GitLab, KeyList::Gpg, &gl_gpg)[0].key, "-----BEGIN PGP PUBLIC KEY BLOCK-----");
        assert!(parse_keys(&ProviderType::GitHub, KeyList::Gpg, &json!({ "message": "Not Found" })).is_empty());
    }

    #[test]
    fn keys_already_on_the_account_are_skipped() {
        let auth = AccountKey { id: "1".into(), title: "A".into(), list: KeyList::SshAuth, key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEz4yL0rX5sd7Ah1gOOnGB9dQOdT0LXvEdycQyz1kgW3 old".into() };
        let key = NewKey::Ssh { key: SSH, auth: true, signing: true };
        let reqs = upload_requests(&ProviderType::GitHub, "T", &key).unwrap();
        let (todo, already) = pending_requests(&ProviderType::GitHub, reqs, &key, None, std::slice::from_ref(&auth)).unwrap();
        assert_eq!(todo.iter().map(|r| r.0).collect::<Vec<_>>(), [KeyList::SshSigning]);
        assert_eq!(already, [KeyList::SshAuth]);

        // GitLab: an auth-only key cannot be given the signing use by adding it again.
        let reqs = upload_requests(&ProviderType::GitLab, "T", &key).unwrap();
        let err = pending_requests(&ProviderType::GitLab, reqs, &key, None, std::slice::from_ref(&auth)).unwrap_err();
        assert!(err.contains("not for signing") && err.contains("\"A\""), "{err}");
        let auth_only = NewKey::Ssh { key: SSH, auth: true, signing: false };
        let reqs = upload_requests(&ProviderType::GitLab, "T", &auth_only).unwrap();
        let (todo, already) = pending_requests(&ProviderType::GitLab, reqs, &auth_only, None, std::slice::from_ref(&auth)).unwrap();
        assert!(todo.is_empty() && already == [KeyList::SshAuth]);
        let both = AccountKey { list: KeyList::SshSigning, ..auth.clone() };
        let reqs = upload_requests(&ProviderType::GitLab, "T", &key).unwrap();
        let (todo, already) = pending_requests(&ProviderType::GitLab, reqs, &key, None, &[auth, both]).unwrap();
        assert!(todo.is_empty() && already == [KeyList::SshAuth, KeyList::SshSigning]);
        let reqs = upload_requests(&ProviderType::GitLab, "T", &key).unwrap();
        let (todo, already) = pending_requests(&ProviderType::GitLab, reqs, &key, None, &[]).unwrap();
        assert!(todo.len() == 1 && already.is_empty());

        let gpg_key = NewKey::Gpg { armored: "-----BEGIN PGP PUBLIC KEY BLOCK-----" };
        let listed = AccountKey { id: "2".into(), title: "G".into(), list: KeyList::Gpg, key: "3262EFF25BA0D270".into() };
        let reqs = upload_requests(&ProviderType::GitHub, "T", &gpg_key).unwrap();
        let (todo, _) = pending_requests(&ProviderType::GitHub, reqs.clone(), &gpg_key, Some("AAAA3262EFF25BA0D270"), std::slice::from_ref(&listed)).unwrap();
        assert!(todo.is_empty());
        let (todo, _) = pending_requests(&ProviderType::GitHub, reqs, &gpg_key, Some("AAAABBBBCCCCDDDDEEEE"), &[listed]).unwrap();
        assert_eq!(todo.len(), 1);
    }

    #[test]
    fn missing_scopes_are_explained() {
        let msg = explain_failure(&ProviderType::GitHub, KeyList::SshSigning, 404, &json!({ "message": "Not Found" }));
        assert!(msg.contains("write:ssh_signing_key") && msg.contains("github.com/settings/tokens"), "{msg}");
        let msg = explain_failure(&ProviderType::GitLab, KeyList::Gpg, 403, &json!({ "error": "insufficient_scope", "message": "403 Forbidden" }));
        assert!(msg.contains("api scope"), "{msg}");
        let msg = explain_failure(&ProviderType::GitHub, KeyList::SshAuth, 422, &json!({ "message": "Validation Failed", "errors": [{ "message": "key is already in use" }] }));
        assert_eq!(msg, "GitHub: Validation Failed: key is already in use");
        let msg = explain_failure(&ProviderType::GitLab, KeyList::SshAuth, 400, &json!({ "message": { "fingerprint_sha256": ["has already been taken"] } }));
        assert!(msg.contains("has already been taken"), "{msg}");
    }
}
