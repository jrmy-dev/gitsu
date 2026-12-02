//! Repository management view: project folder scans, per-repository summaries, fetch and
//! fast-forward pull by path (the repository need not be open), reveal in the file manager,
//! workspace appearance.

use super::repo::blocking;
use super::{blocking_write, lfs_pull_after, prompter_for, write_lock};
use crate::error::user_error;
use crate::git::GitEngine;
use crate::library::{FolderScan, RepoSummary};

fn valid_scan_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Repositories under each project folder (`maxDepth` levels, default 4, at most 8). Cached per
/// folder and depth until `refresh`; `cmd_cancel_scan(scanId)` stops it.
#[tauri::command]
pub async fn cmd_scan_project_folders(folders: Vec<String>, max_depth: Option<usize>, refresh: Option<bool>, scan_id: String) -> Result<Vec<FolderScan>, String> {
    if !valid_scan_id(&scan_id) {
        return Err("Invalid scan id".into());
    }
    let depth = max_depth.unwrap_or(crate::library::DEFAULT_SCAN_DEPTH);
    blocking(move || Ok(crate::library::scan_folders(&folders, depth, refresh.unwrap_or(false), &scan_id))).await
}

#[tauri::command]
pub async fn cmd_cancel_scan(scan_id: String) -> Result<(), String> {
    crate::library::cancel_scan(&scan_id);
    Ok(())
}

#[tauri::command]
pub async fn cmd_repo_summary(path: String) -> Result<RepoSummary, String> {
    blocking(move || Ok(crate::library::summary(&path))).await
}

fn open_workdir(path: &str) -> Result<String, String> {
    let repo = git2::Repository::open(path).map_err(user_error)?;
    let workdir = repo.workdir().ok_or("Bare repositories are not supported")?;
    Ok(crate::repo_manager::normalize_path(&workdir.to_string_lossy()))
}

/// Fetches the upstream remote (else origin) of the repository at `path`.
#[tauri::command]
pub async fn cmd_fetch_path(path: String, interactive: Option<bool>) -> Result<(), String> {
    let path = blocking(move || open_workdir(&path)).await?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&path), move || crate::git::prompt::with_prompter(prompter, || GitEngine::fetch(&path, None)).map_err(user_error)).await
}

/// Fetch + fast-forward of the current branch only (see `GitEngine::pull_fast_forward`).
/// Returns whether the branch moved.
#[tauri::command]
pub async fn cmd_pull_ff_path(path: String, interactive: Option<bool>) -> Result<bool, String> {
    let path = blocking(move || open_workdir(&path)).await?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&path), move || {
        let moved = crate::git::prompt::with_prompter(prompter, || GitEngine::pull_fast_forward(&path)).map_err(user_error)?;
        if moved {
            if let Err(e) = crate::git::lfs::materialize(&path) {
                tracing::warn!(error = %e, "git lfs checkout failed");
            }
            if let Some(warning) = lfs_pull_after(&path) {
                tracing::warn!(%warning, "LFS objects not downloaded after pull");
            }
        }
        Ok(moved)
    })
    .await
}

#[tauri::command]
pub async fn cmd_reveal_path(path: String) -> Result<(), String> {
    blocking(move || crate::library::reveal(&path)).await
}

/// The README of the repository folder at `path` (repository management preview).
#[tauri::command]
pub async fn cmd_read_readme(path: String) -> Result<Option<crate::repo_docs::Readme>, String> {
    blocking(move || crate::repo_docs::read_readme(&path)).await
}

/// The Git repositories listed by a VS Code `.code-workspace` file.
#[tauri::command]
pub async fn cmd_parse_code_workspace(file: String) -> Result<crate::repo_docs::CodeWorkspace, String> {
    blocking(move || crate::repo_docs::parse_code_workspace(&file)).await
}

/// Renames a workspace and sets its color and icon.
#[tauri::command]
pub async fn cmd_update_workspace(id: String, name: String, color: Option<String>, icon: Option<String>) -> Result<(), String> {
    blocking(move || crate::workspace::WorkspaceEngine::update_meta(&id, name, color, icon).map_err(user_error)).await
}
