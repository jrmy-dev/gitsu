//! Worktree and submodule management, GitFlow, sparse checkout and automated bisect.

use super::repo::{blocking, repo_path_of};
use super::{blocking_write, write_lock};
use crate::git::bisect::{BisectRunResult, BisectRunStep};
use crate::git::gitflow::{self, FinishOptions, FinishResult, FlowKind, GitFlowConfig, GitFlowStatus};
use crate::git::sparse::{self, SparseStatus};
use crate::git::submodules::{self, SubmoduleEngine, SubmoduleSettings};
use crate::git::worktrees::WorktreeEngine;
use crate::AppState;

/// Emitted after each commit tested by `cmd_bisect_run`.
pub const BISECT_RUN_EVENT: &str = "bisect-run-step";

// ── Worktrees ─────────────────────────────────────────────────────────────────

/// `new_branch` None: the worktree checks out `start_point` detached.
#[tauri::command]
pub async fn cmd_add_worktree_at(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    path: String,
    new_branch: Option<String>,
    start_point: String,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        WorktreeEngine::add_worktree_at(&repo_path, &path, new_branch.as_deref(), &start_point)
    })
    .await
}

#[tauri::command]
pub async fn cmd_lock_worktree(state: tauri::State<'_, AppState>, repo_id: String, path: String, reason: Option<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || WorktreeEngine::lock_worktree(&repo_path, &path, reason.as_deref())).await
}

#[tauri::command]
pub async fn cmd_unlock_worktree(state: tauri::State<'_, AppState>, repo_id: String, path: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || WorktreeEngine::unlock_worktree(&repo_path, &path)).await
}

/// Returns what git reported (empty when nothing needed repairing).
#[tauri::command]
pub async fn cmd_repair_worktrees(state: tauri::State<'_, AppState>, repo_id: String, paths: Option<Vec<String>>) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || WorktreeEngine::repair_worktrees(&repo_path, &paths.unwrap_or_default())).await
}

/// Returns the deleted branch, if any.
#[tauri::command]
pub async fn cmd_remove_worktree_and_branch(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    path: String,
    force: bool,
    delete_branch: bool,
    force_branch: Option<bool>,
) -> Result<crate::git::worktrees::WorktreeRemoval, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        WorktreeEngine::remove_worktree_and_branch(&repo_path, &path, force, delete_branch, force_branch.unwrap_or(false))
    })
    .await
}

// ── Submodules ────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_add_submodule(state: tauri::State<'_, AppState>, repo_id: String, url: String, path: String, branch: Option<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || SubmoduleEngine::add_submodule(&repo_path, &url, &path, branch.as_deref())).await
}

#[tauri::command]
pub async fn cmd_remove_submodule(state: tauri::State<'_, AppState>, repo_id: String, path: String, force: Option<bool>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || SubmoduleEngine::remove_submodule(&repo_path, &path, force.unwrap_or(false))).await
}

/// What removing a submodule would lose (uncommitted changes, unpushed commits, stashes).
#[tauri::command]
pub async fn cmd_submodule_removal_risks(state: tauri::State<'_, AppState>, repo_id: String, path: String) -> Result<Vec<String>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || SubmoduleEngine::removal_risks(&repo_path, &path)).await
}

/// Initialized submodules sitting on another commit than the one the repository records (an
/// unstaged pointer change), with what moving them back would leave behind. `discard`: also the
/// ones with only uncommitted changes. `path` limits it to one submodule.
#[tauri::command]
pub async fn cmd_submodule_pointer_loss(state: tauri::State<'_, AppState>, repo_id: String, path: Option<String>, discard: Option<bool>) -> Result<Vec<submodules::PointerLoss>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || SubmoduleEngine::pointer_loss(&repo_path, path.as_deref(), discard.unwrap_or(false))).await
}

/// Stages the submodule's checked-out commit as its new pointer; the message is a suggestion.
#[tauri::command]
pub async fn cmd_stage_submodule_pointer(state: tauri::State<'_, AppState>, repo_id: String, path: String) -> Result<submodules::StagedPointer, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || SubmoduleEngine::stage_pointer(&repo_path, &path)).await
}

/// Resets a submodule to the commit the repository records and drops its local changes.
#[tauri::command]
pub async fn cmd_discard_submodule_changes(state: tauri::State<'_, AppState>, repo_id: String, path: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || SubmoduleEngine::discard_changes(&repo_path, &path)).await
}

/// Changes the URL and/or the followed branch (`branch` "" goes back to the default).
#[tauri::command]
pub async fn cmd_edit_submodule(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    path: String,
    url: Option<String>,
    branch: Option<String>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        if let Some(u) = url {
            SubmoduleEngine::set_submodule_url(&repo_path, &path, &u)?;
        }
        if let Some(b) = branch {
            SubmoduleEngine::set_submodule_branch(&repo_path, &path, Some(b.as_str()))?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn cmd_get_submodule_settings(state: tauri::State<'_, AppState>, repo_id: String) -> Result<SubmoduleSettings, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || submodules::repo_settings(&repo_path)).await
}

#[tauri::command]
pub async fn cmd_set_submodule_settings(state: tauri::State<'_, AppState>, repo_id: String, settings: SubmoduleSettings) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || submodules::set_repo_settings(&repo_path, &settings)).await
}

// ── GitFlow ───────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_gitflow_status(state: tauri::State<'_, AppState>, repo_id: String) -> Result<GitFlowStatus, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || gitflow::status(&repo_path)).await
}

#[tauri::command]
pub async fn cmd_gitflow_init(state: tauri::State<'_, AppState>, repo_id: String, config: GitFlowConfig) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || gitflow::init(&repo_path, &config)).await
}

/// Returns the created branch.
#[tauri::command]
pub async fn cmd_gitflow_start(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    kind: String,
    name: String,
    base: Option<String>,
) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let kind = FlowKind::parse(&kind)?;
    blocking_write(write_lock(&repo_path), move || {
        let branch = gitflow::start(&repo_path, kind, &name, base.as_deref())?;
        after_checkout(&repo_path);
        Ok(branch)
    })
    .await
}

#[tauri::command]
pub async fn cmd_gitflow_finish(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    kind: String,
    name: String,
    options: FinishOptions,
) -> Result<FinishResult, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let kind = FlowKind::parse(&kind)?;
    blocking_write(write_lock(&repo_path), move || {
        let result = gitflow::finish(&repo_path, kind, &name, &options);
        after_checkout(&repo_path);
        result
    })
    .await
}

#[tauri::command]
pub async fn cmd_gitflow_continue(state: tauri::State<'_, AppState>, repo_id: String) -> Result<FinishResult, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        let result = gitflow::continue_finish(&repo_path);
        after_checkout(&repo_path);
        result
    })
    .await
}

#[tauri::command]
pub async fn cmd_gitflow_abort(state: tauri::State<'_, AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || gitflow::abort_finish(&repo_path)).await
}

/// Checkouts made by the Git CLI: submodules follow when the user asked for it.
fn after_checkout(repo_path: &str) {
    if let Some(e) = submodules::update_after(repo_path) {
        tracing::warn!(error = %e, "submodule update after checkout failed");
    }
}

// ── Sparse checkout ───────────────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_sparse_status(state: tauri::State<'_, AppState>, repo_id: String) -> Result<SparseStatus, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || sparse::status(&repo_path)).await
}

/// Enables sparse checkout (when off) with these patterns.
#[tauri::command]
pub async fn cmd_sparse_set(state: tauri::State<'_, AppState>, repo_id: String, patterns: Vec<String>, cone: bool) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || sparse::set(&repo_path, &patterns, cone)).await
}

#[tauri::command]
pub async fn cmd_sparse_reapply(state: tauri::State<'_, AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || sparse::reapply(&repo_path)).await
}

#[tauri::command]
pub async fn cmd_sparse_disable(state: tauri::State<'_, AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || sparse::disable(&repo_path)).await
}

// ── Automated bisect ──────────────────────────────────────────────────────────

#[derive(Clone, serde::Serialize)]
struct BisectRunEvent<'a> {
    repo_id: &'a str,
    step: &'a BisectRunStep,
}

/// Runs `command` on each commit of the bisect in progress until it ends. Progress is
/// emitted as `bisect-run-step`; `cmd_cancel_operation` stops it (and the running command).
/// `timeout_secs`: per-commit limit; a command running longer stops the run.
#[tauri::command]
pub async fn cmd_bisect_run(app: tauri::AppHandle, state: tauri::State<'_, AppState>, repo_id: String, command: String, timeout_secs: Option<u64>) -> Result<BisectRunResult, String> {
    use tauri::Emitter;
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        let repo = git2::Repository::open(&repo_path).map_err(crate::error::user_error)?;
        crate::git::network::begin_operation(&repo);
        let key = crate::git::network::cancel_key(&repo);
        let cancelled = || crate::git::network::is_cancelled(&key);
        let path = repo_path.clone();
        let mut on_step = |step: &BisectRunStep| {
            // The next commit was checked out by libgit2: its LFS files must be real before the
            // command tests them.
            if let Err(e) = crate::git::lfs::materialize(&path) {
                tracing::warn!(error = %e, "git lfs checkout failed");
            }
            let _ = app.emit(BISECT_RUN_EVENT, BisectRunEvent { repo_id: &repo_id, step });
        };
        let result = crate::git::bisect::bisect_run(&repo_path, &command, timeout_secs.filter(|s| *s > 0).map(std::time::Duration::from_secs), &cancelled, &mut on_step);
        crate::git::network::clear_cancel_key(&key);
        result
    })
    .await
}
