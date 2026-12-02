//! Repository lifecycle: new repositories (and their remote on a connected account), and the
//! repositories of connected accounts.

use super::repo::{blocking, persist, repo_path_of};
use super::{blocking_write, prompter_for, write_lock};
use super::signing::token_for;
use crate::error::user_error;
use crate::git::GitEngine;
use crate::providers::repos::{HostedRepo, RepoPage};
use crate::providers;
use crate::repo_manager::{ManagedRepo, RepoManager};
use crate::util::lock;
use crate::AppState;

#[tauri::command]
pub async fn cmd_init_defaults() -> Result<crate::git::init::InitDefaults, String> {
    blocking(|| {
        let s = crate::settings_manager::SettingsManager::load().unwrap_or_default();
        Ok(crate::git::init::defaults(&s.default_branch, &s.author_name))
    })
    .await
}

/// Creates a repository (see `git::init`), opens it in a tab and makes it active.
#[tauri::command]
pub async fn cmd_init_repository(state: tauri::State<'_, AppState>, options: crate::git::init::InitOptions) -> Result<ManagedRepo, String> {
    let probed = blocking(move || {
        let sign = crate::settings_manager::SettingsManager::load().map(|s| s.gpg_sign_commits).unwrap_or(false);
        let path = crate::git::init::init_repository(&options, sign)?;
        RepoManager::probe(&path)
    })
    .await?;
    let (repo, job) = lock(&state.repo_manager).insert(probed);
    persist(job).await;
    Ok(repo)
}

fn api_for(provider: &str, host: Option<&str>) -> Result<providers::api::Api, String> {
    providers::api::Account::resolve(provider, host)?.api()
}

/// Creates an empty repository on the connected GitHub, GitLab or Bitbucket account.
#[tauri::command]
pub async fn cmd_create_remote_repo(provider: String, name: String, description: Option<String>, private: bool, host: Option<String>, workspace: Option<String>) -> Result<HostedRepo, String> {
    let api = api_for(&provider, host.as_deref())?;
    providers::repos::create(&api, name.trim(), description.as_deref(), private, workspace.as_deref()).await
}

/// The Bitbucket workspaces the connected account can access (repository creation and fork).
#[tauri::command]
pub async fn cmd_list_bitbucket_workspaces() -> Result<Vec<providers::bitbucket::Workspace>, String> {
    providers::bitbucket::list_workspaces(&api_for("bitbucket", None)?).await
}

/// Page `page` of the repositories of a connected account (clone dialog).
#[tauri::command]
pub async fn cmd_list_provider_repos(provider: String, page: Option<u32>, host: Option<String>) -> Result<RepoPage, String> {
    let api = api_for(&provider, host.as_deref())?;
    providers::repos::list(&api, page.unwrap_or(1)).await
}

/// Adds `url` as `origin` and, when the repository has commits, pushes the current branch and
/// sets its upstream. `interactive`: credentials may be asked.
#[tauri::command]
pub async fn cmd_publish_repo(state: tauri::State<'_, AppState>, repo_id: String, url: String, interactive: Option<bool>) -> Result<bool, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let url = url.trim().to_string();
    if url.is_empty() {
        return Err("Remote URL is required".into());
    }
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&repo_path), move || {
        let repo = git2::Repository::open(&repo_path).map_err(user_error)?;
        if repo.find_remote("origin").is_ok() {
            return Err("This repository already has an 'origin' remote".into());
        }
        repo.remote("origin", &url).map_err(user_error)?;
        if repo.head().is_err() {
            return Ok(false);
        }
        let pushed = crate::git::prompt::with_prompter(prompter, || GitEngine::push(&repo_path, Some("origin"), None, false));
        if let Err(e) = pushed {
            // Leave the repository as it was, so publishing can simply be retried.
            let _ = repo.remote_delete("origin");
            return Err(user_error(e));
        }
        Ok(true)
    })
    .await
}

/// Forks `fullName` (`owner/name`) into the connected account. The fork may still be being
/// created: poll `cmd_fork_ready`.
#[tauri::command]
pub async fn cmd_fork_repo(provider: String, full_name: String, workspace: Option<String>) -> Result<HostedRepo, String> {
    let (p, token) = token_for(&provider)?;
    providers::forks::fork(&p, &token, &full_name, workspace.as_deref()).await
}

/// Pending, ready (its branches can be fetched) or failed (the service gave up).
#[tauri::command]
pub async fn cmd_fork_ready(provider: String, full_name: String) -> Result<providers::forks::ForkState, String> {
    let (p, token) = token_for(&provider)?;
    providers::forks::state(&p, &token, &full_name).await
}
