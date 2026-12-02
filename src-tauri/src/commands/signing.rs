//! Settings › Signing: available keys, signing test, key generation, public key export, keys of
//! the connected accounts, and commit signature statuses.

use super::repo::{blocking, repo_path_of};
use crate::error::user_error;
use crate::git::keys::{self, GeneratedSshKey, GpgKey, PassphraseMode, SigningTest, SshPublicKey};
use crate::git::signing::{program_for, SignFormat};
use crate::git::verify::{self, SignatureInfo};
use crate::providers::keys::{AccountKeys, AddedKey, NewKey};
use crate::providers::{self, ProviderType};
use crate::AppState;
use serde::Serialize;
use std::str::FromStr;
use zeroize::Zeroizing;

/// The effective config of the repository, or the user's (global and system) config.
fn effective_config(path: Option<&str>) -> Result<git2::Config, String> {
    match path {
        Some(p) => git2::Repository::open(p).and_then(|r| r.config()).and_then(|mut c| c.snapshot()).map_err(user_error),
        None => git2::Config::open_default().and_then(|mut c| c.snapshot()).map_err(user_error),
    }
}

fn path_of(state: &tauri::State<'_, AppState>, repo_id: Option<String>) -> Result<Option<String>, String> {
    repo_id.map(|id| repo_path_of(state, &id)).transpose()
}

#[derive(Debug, Serialize)]
pub struct SigningKeys {
    pub gpg: Vec<GpgKey>,
    pub gpg_error: Option<String>,
    pub x509: Vec<GpgKey>,
    pub x509_error: Option<String>,
    pub ssh_files: Vec<SshPublicKey>,
    pub ssh_agent: Vec<SshPublicKey>,
    pub ssh_agent_error: Option<String>,
    /// Folder the SSH key files were listed from.
    pub ssh_dir: Option<String>,
}

/// Keys that can sign: GnuPG and gpgsm secret keys, SSH public keys in `~/.ssh` and the
/// agent's identities. A tool that is missing only fills its `*_error`.
#[tauri::command]
pub async fn cmd_list_signing_keys(state: tauri::State<'_, AppState>, repo_id: Option<String>) -> Result<SigningKeys, String> {
    let path = path_of(&state, repo_id)?;
    blocking(move || {
        let cfg = effective_config(path.as_deref())?;
        let (gpg, gpg_error) = split(keys::list_secret_keys(&program_for(&cfg, SignFormat::OpenPgp)));
        let (x509, x509_error) = split(keys::list_secret_keys(&program_for(&cfg, SignFormat::X509)));
        let (ssh_agent, ssh_agent_error) = split(keys::list_agent_keys());
        let dir = keys::ssh_dir();
        Ok(SigningKeys {
            gpg,
            gpg_error,
            x509,
            x509_error,
            ssh_files: dir.as_deref().map(keys::list_public_key_files).unwrap_or_default(),
            ssh_agent,
            ssh_agent_error,
            ssh_dir: dir.map(|d| d.to_string_lossy().into_owned()),
        })
    })
    .await
}

fn split<T>(r: Result<Vec<T>, String>) -> (Vec<T>, Option<String>) {
    match r {
        Ok(v) => (v, None),
        Err(e) => (Vec::new(), Some(e)),
    }
}

/// Why SSH commit signing cannot work here (Git older than 2.34, OpenSSH older than 8.2), or null.
#[tauri::command]
pub async fn cmd_ssh_signing_check() -> Result<Option<String>, String> {
    blocking(|| Ok(crate::git::signing::check_ssh_signing_support())).await
}

/// Signs a test text with the repository's (or the global) signing configuration.
#[tauri::command]
pub async fn cmd_test_signing(state: tauri::State<'_, AppState>, repo_id: Option<String>) -> Result<SigningTest, String> {
    let path = path_of(&state, repo_id)?;
    blocking(move || {
        let cfg = effective_config(path.as_deref())?;
        let ident = match &path {
            Some(p) => git2::Repository::open(p).ok().and_then(|r| crate::settings::repo_signature(&r).ok()),
            None => None,
        }
        .map(|s| format!("{} <{}>", s.name().unwrap_or(""), s.email().unwrap_or("")))
        .or_else(|| {
            let name = cfg.get_string("user.name").ok()?;
            let email = cfg.get_string("user.email").ok()?;
            Some(format!("{} <{}>", name, email))
        })
        .unwrap_or_default();
        Ok(keys::test_signing(&cfg, &ident))
    })
    .await
}

/// Generates an ed25519 OpenPGP signing key and returns its fingerprint. The passphrase (mode
/// "typed") only goes to gpg's stdin.
#[tauri::command]
pub async fn cmd_generate_gpg_key(
    state: tauri::State<'_, AppState>,
    repo_id: Option<String>,
    name: String,
    email: String,
    expiry: String,
    passphrase_mode: PassphraseMode,
    passphrase: Option<String>,
) -> Result<String, String> {
    let path = path_of(&state, repo_id)?;
    let passphrase = passphrase.map(Zeroizing::new);
    blocking(move || {
        let cfg = effective_config(path.as_deref())?;
        keys::generate_gpg_key(&program_for(&cfg, SignFormat::OpenPgp), &name, &email, &expiry, passphrase_mode, passphrase)
    })
    .await
}

/// Where a new SSH key would go by default (`~/.ssh/id_ed25519` unless taken).
#[tauri::command]
pub async fn cmd_suggest_ssh_key_path() -> Result<String, String> {
    let dir = keys::ssh_dir().ok_or("No home folder")?;
    Ok(keys::suggested_ssh_key_path(&dir).to_string_lossy().into_owned())
}

/// A new ed25519 key (generated in process, see `keys::generate_ssh_key`); refuses to
/// overwrite an existing key.
#[tauri::command]
pub async fn cmd_generate_ssh_key(path: String, comment: String, passphrase: Option<String>) -> Result<GeneratedSshKey, String> {
    let passphrase = passphrase.map(Zeroizing::new);
    blocking(move || keys::generate_ssh_key(&path, &comment, passphrase)).await
}

/// A public key to copy or upload: `kind` "gpg" (armored export of fingerprint `id`) or "ssh"
/// (`id` is a `.pub` file).
#[tauri::command]
pub async fn cmd_export_public_key(state: tauri::State<'_, AppState>, repo_id: Option<String>, kind: String, id: String) -> Result<String, String> {
    let path = path_of(&state, repo_id)?;
    blocking(move || match kind.as_str() {
        "gpg" => {
            let cfg = effective_config(path.as_deref())?;
            keys::export_gpg_public_key(&program_for(&cfg, SignFormat::OpenPgp), &id)
        }
        "ssh" => keys::read_public_key_file(&id),
        other => Err(format!("Unknown key kind '{}'", other)),
    })
    .await
}

/// The token of a connected public-service account (github.com, gitlab.com, bitbucket.org).
pub(crate) fn token_for(provider: &str) -> Result<(ProviderType, String), String> {
    let p = ProviderType::from_str(provider)?;
    let token = providers::api::Account::public(p.clone()).token()?.ok_or("This account is not connected (Settings › Accounts)")?;
    Ok((p, token))
}

/// SSH and GPG keys of a connected GitHub / GitLab account.
#[tauri::command]
pub async fn cmd_list_account_keys(provider: String) -> Result<AccountKeys, String> {
    let (p, token) = token_for(&provider)?;
    providers::keys::list(&p, &token).await
}

/// Adds a public key to a connected account: `kind` "ssh" (with `auth` / `signing`) or "gpg"
/// (with its `fingerprint`, to detect it on the account). Uses the key already has are skipped.
#[tauri::command]
pub async fn cmd_add_account_key(
    provider: String,
    kind: String,
    title: String,
    key: String,
    auth: Option<bool>,
    signing: Option<bool>,
    fingerprint: Option<String>,
) -> Result<AddedKey, String> {
    let (p, token) = token_for(&provider)?;
    let new_key = match kind.as_str() {
        "ssh" => NewKey::Ssh { key: &key, auth: auth.unwrap_or(true), signing: signing.unwrap_or(false) },
        "gpg" => NewKey::Gpg { armored: &key },
        other => return Err(format!("Unknown key kind '{}'", other)),
    };
    providers::keys::add(&p, &token, &title, &new_key, fingerprint.as_deref()).await
}

/// Signature status of each commit (full ids, at most 1000), cached by commit id. Never takes
/// the repository's write lock; verification runs a few processes at a time with timeouts.
#[tauri::command]
pub async fn cmd_get_signature_statuses(state: tauri::State<'_, AppState>, repo_id: String, shas: Vec<String>) -> Result<Vec<SignatureInfo>, String> {
    let path = repo_path_of(&state, &repo_id)?;
    blocking(move || verify::statuses(&path, &shas)).await
}

/// Forgets cached signature statuses (after importing keys or changing the allowed signers).
#[tauri::command]
pub async fn cmd_clear_signature_cache() -> Result<(), String> {
    verify::clear_cache();
    Ok(())
}

#[derive(Debug, Serialize)]
pub struct RepoSigningPrograms {
    /// `(key, program)` set in the repository's own config.
    pub programs: Vec<(String, String)>,
    /// The user allowed them for verifying signatures.
    pub trusted: bool,
}

/// Signing programs configured by the repository itself, which signature verification
/// ignores unless the user trusts them for this repository.
#[tauri::command]
pub async fn cmd_get_repo_signing_programs(state: tauri::State<'_, AppState>, repo_id: String) -> Result<RepoSigningPrograms, String> {
    let path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let repo = git2::Repository::open(&path).map_err(user_error)?;
        Ok(RepoSigningPrograms { programs: verify::repo_local_programs(&repo), trusted: verify::repo_programs_trusted(&repo) })
    })
    .await
}

#[tauri::command]
pub async fn cmd_set_repo_signing_programs_trusted(state: tauri::State<'_, AppState>, repo_id: String, trusted: bool) -> Result<(), String> {
    let path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let repo = git2::Repository::open(&path).map_err(user_error)?;
        verify::set_repo_programs_trusted(&repo, trusted)?;
        verify::clear_cache();
        Ok(())
    })
    .await
}
