//! Repository maintenance, the Git config editor and Gitsu's per-repository settings.

use super::repo::{blocking, repo_path_of};
use super::{blocking_write, write_lock};
use crate::error::user_error;
use crate::git::config_editor::{self, ConfigValue};
use crate::git::maintenance::MaintenanceResult;
use crate::AppState;

/// Gitsu's settings for this repository (overrides of the global settings).
#[tauri::command]
pub async fn cmd_get_repo_settings(state: tauri::State<'_, AppState>, repo_id: String) -> Result<crate::repo_prefs::RepoSettings, String> {
    let path = repo_path_of(&state, &repo_id)?;
    blocking(move || Ok(crate::repo_prefs::load(&path))).await
}

/// Saves the repository's overrides and returns them as stored (normalized).
#[tauri::command]
pub async fn cmd_set_repo_settings(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    settings: crate::repo_prefs::RepoSettings,
) -> Result<crate::repo_prefs::RepoSettings, String> {
    let path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::repo_prefs::save(&path, settings)).await
}

/// Paths of the repositories hidden from the repository management view.
#[tauri::command]
pub async fn cmd_list_hidden_repos() -> Result<Vec<String>, String> {
    blocking(|| Ok(crate::repo_prefs::hidden())).await
}

/// `git maintenance run --task=gc` (or `git gc`), stopped by `cmd_cancel_operation`.
#[tauri::command]
pub async fn cmd_repo_maintenance(state: tauri::State<'_, AppState>, repo_id: String) -> Result<MaintenanceResult, String> {
    let path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&path), move || {
        let repo = git2::Repository::open(&path).map_err(user_error)?;
        crate::git::network::begin_operation(&repo);
        let key = crate::git::network::cancel_key(&repo);
        crate::git::maintenance::run(&path, &|| crate::git::network::is_cancelled(&key)).map_err(|e| {
            if e == crate::util::CANCELLED { "Maintenance cancelled".to_string() } else { e }
        })
    })
    .await
}

/// Editable keys with their repository, global and effective values (`repoId` null: global
/// only). `section`: the Git config editor (absent) or "signing".
#[tauri::command]
pub async fn cmd_get_git_config(state: tauri::State<'_, AppState>, repo_id: Option<String>, section: Option<String>) -> Result<Vec<ConfigValue>, String> {
    let path = repo_id.map(|id| repo_path_of(&state, &id)).transpose()?;
    let keys = config_editor::keys_for(section.as_deref())?;
    blocking(move || {
        let global = config_editor::global_config().ok();
        match path {
            Some(p) => {
                let repo = git2::Repository::open(&p).map_err(user_error)?;
                let local = config_editor::local_config(&repo).ok();
                let effective = repo.config().and_then(|mut c| c.snapshot()).map_err(user_error)?;
                Ok(config_editor::read(keys, local.as_ref(), global.as_ref(), &effective))
            }
            None => {
                let effective = git2::Config::open_default().and_then(|mut c| c.snapshot()).map_err(user_error)?;
                Ok(config_editor::read(keys, None, global.as_ref(), &effective))
            }
        }
    })
    .await
}

/// Sets (or, with `value` null, removes) `key` in the repository's config (`scope` "local")
/// or the user's global config ("global").
#[tauri::command]
pub async fn cmd_set_git_config(
    state: tauri::State<'_, AppState>,
    repo_id: Option<String>,
    scope: String,
    key: String,
    value: Option<String>,
) -> Result<(), String> {
    match scope.as_str() {
        "local" => {
            let id = repo_id.ok_or("Open a repository to edit its config")?;
            let path = repo_path_of(&state, &id)?;
            blocking_write(write_lock(&path), move || {
                let repo = git2::Repository::open(&path).map_err(user_error)?;
                let mut cfg = config_editor::local_config(&repo)?;
                config_editor::write(&mut cfg, &key, value.as_deref())
            })
            .await
        }
        "global" => blocking(move || {
            let mut cfg = config_editor::global_config()?;
            config_editor::write(&mut cfg, &key, value.as_deref())
        })
        .await,
        other => Err(format!("Unknown config scope '{}'", other)),
    }
}

/// Trusts a repository that libgit2 refuses because another user owns it (a WSL folder, a
/// shared drive): adds it to `safe.directory` in the user's global config. Returns the value.
#[tauri::command]
pub async fn cmd_trust_repo_path(path: String) -> Result<String, String> {
    blocking(move || crate::wsl::trust_repository(&path)).await
}
