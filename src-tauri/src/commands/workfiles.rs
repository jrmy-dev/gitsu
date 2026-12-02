//! Working-tree file operations: partial discards, ignore rules, creating / renaming / deleting
//! files, restoring files from a commit, mode changes, bulk conflict actions and stash extras.
use super::repo::{blocking, repo_path_of};
use super::{blocking_write, write_lock};
use crate::error::user_error;
use crate::git::conflict_bulk;
use crate::git::discard::{self, DiscardSide};
use crate::git::undo_ops::{self, UndoCoverage};
use crate::git::stash_extras::{self, StashApplyCheck, StashFile};
use crate::git::workfiles::{self, DeleteOutcome, IgnorePlan, IgnoreTarget};
use crate::git::LineSelection;
use crate::AppState;

fn discard_side(staged: Option<bool>) -> DiscardSide {
    if staged.unwrap_or(false) { DiscardSide::Staged } else { DiscardSide::Unstaged }
}

/// Discards hunk `hunkIdx` of the unstaged changes of `path` (or, with `staged`, removes it from
/// the index and the working file).
#[tauri::command]
pub async fn cmd_discard_hunk(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    path: String,
    hunk_idx: usize,
    staged: Option<bool>,
) -> Result<UndoCoverage, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        discard::discard_hunk(&repo_path, &path, hunk_idx, discard_side(staged)).map_err(user_error)?;
        Ok(undo_ops::take_coverage(&repo_path))
    })
    .await
}

/// Discards selected lines; ranges as in `cmd_stage_lines` / `cmd_unstage_lines`.
#[tauri::command]
pub async fn cmd_discard_lines(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    path: String,
    added_ranges: Option<Vec<(usize, usize)>>,
    removed_ranges: Option<Vec<(usize, usize)>>,
    staged: Option<bool>,
) -> Result<UndoCoverage, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let selection = LineSelection { added: added_ranges.unwrap_or_default(), removed: removed_ranges.unwrap_or_default() };
    if selection.added.is_empty() && selection.removed.is_empty() {
        return Err("No lines selected".to_string());
    }
    blocking_write(write_lock(&repo_path), move || {
        discard::discard_lines(&repo_path, &path, &selection, discard_side(staged)).map_err(user_error)?;
        Ok(undo_ops::take_coverage(&repo_path))
    })
    .await
}

// ── Mode changes ─────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_stage_mode_change(state: tauri::State<'_, AppState>, repo_id: String, path: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || workfiles::stage_mode_change(&repo_path, &path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_unstage_mode_change(state: tauri::State<'_, AppState>, repo_id: String, path: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || workfiles::unstage_mode_change(&repo_path, &path).map_err(user_error)).await
}

/// Sets `core.fileMode = false` in the repository's config (Windows spurious mode changes).
#[tauri::command]
pub async fn cmd_disable_filemode(state: tauri::State<'_, AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || workfiles::disable_filemode(&repo_path).map_err(user_error)).await
}

// ── Ignore ───────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_ignore_plan(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    path: String,
    target: IgnoreTarget,
    local_only: Option<bool>,
) -> Result<IgnorePlan, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || workfiles::ignore_plan(&repo_path, &path, target, local_only.unwrap_or(false)).map_err(user_error)).await
}

/// Adds the ignore rule; with `untrack`, also removes the files it covers from the index.
#[tauri::command]
pub async fn cmd_ignore_path(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    path: String,
    target: IgnoreTarget,
    local_only: Option<bool>,
    untrack: Option<bool>,
) -> Result<IgnorePlan, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        workfiles::ignore(&repo_path, &path, target, local_only.unwrap_or(false), untrack.unwrap_or(false)).map_err(user_error)
    })
    .await
}

// ── Create, rename, delete ───────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_create_file(state: tauri::State<'_, AppState>, repo_id: String, path: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || workfiles::create_file(&repo_path, &path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_rename_path(state: tauri::State<'_, AppState>, repo_id: String, from: String, to: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || workfiles::rename_path(&repo_path, &from, &to).map_err(user_error)).await
}

/// To the OS trash, or permanently with `permanent` (the error of a failed trash starts with
/// "Cannot move to the trash").
#[tauri::command]
pub async fn cmd_delete_path(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    path: String,
    permanent: Option<bool>,
) -> Result<DeleteOutcome, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || workfiles::delete_path(&repo_path, &path, permanent.unwrap_or(false)).map_err(user_error)).await
}

// ── Restore from a commit ────────────────────────────────────────────────────

/// The paths whose uncommitted changes restoring them would overwrite.
#[tauri::command]
pub async fn cmd_restore_conflicts(state: tauri::State<'_, AppState>, repo_id: String, paths: Vec<String>) -> Result<Vec<String>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || workfiles::restore_conflicts(&repo_path, &paths).map_err(user_error)).await
}

/// `git restore --source=<rev> --staged --worktree -- <paths>`; `force` overwrites local changes.
#[tauri::command]
pub async fn cmd_restore_files(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    rev: String,
    paths: Vec<String>,
    sources: Option<Vec<String>>,
    force: Option<bool>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        let result = workfiles::restore_from_commit(&repo_path, &rev, &paths, sources.as_deref(), force.unwrap_or(false));
        super::lfs_sync(&repo_path, result.map_err(user_error))
    })
    .await
}

// ── Bulk conflict actions ────────────────────────────────────────────────────

/// Takes `ours` or `theirs` for every path.
#[tauri::command]
pub async fn cmd_resolve_conflicts(state: tauri::State<'_, AppState>, repo_id: String, paths: Vec<String>, strategy: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let s = super::conflict_strategy(strategy, None)?;
    blocking_write(write_lock(&repo_path), move || super::lfs_sync(&repo_path, conflict_bulk::resolve_many(&repo_path, &paths, s).map_err(user_error))).await
}

#[tauri::command]
pub async fn cmd_mark_conflicts_resolved(state: tauri::State<'_, AppState>, repo_id: String, paths: Vec<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || conflict_bulk::mark_resolved_many(&repo_path, &paths).map_err(user_error)).await
}

/// Files resolved during the current operation that can be marked as conflicted again.
#[tauri::command]
pub async fn cmd_resolved_conflict_paths(state: tauri::State<'_, AppState>, repo_id: String) -> Result<Vec<String>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || conflict_bulk::resolved_paths(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_unresolve_conflicts(state: tauri::State<'_, AppState>, repo_id: String, paths: Vec<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || conflict_bulk::unresolve(&repo_path, &paths).map_err(user_error)).await
}

// ── Stash extras ─────────────────────────────────────────────────────────────

/// `git stash push -- <paths>`: stashes the selected files only.
#[tauri::command]
pub async fn cmd_stash_paths(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    paths: Vec<String>,
    message: Option<String>,
    keep_index: Option<bool>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        stash_extras::stash_paths(&repo_path, message.as_deref(), &paths, keep_index.unwrap_or(false)).map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_rename_stash(state: tauri::State<'_, AppState>, repo_id: String, index: usize, message: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || stash_extras::rename_stash(&repo_path, index, &message).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_stash_files(state: tauri::State<'_, AppState>, repo_id: String, index: usize) -> Result<Vec<StashFile>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || stash_extras::stash_files(&repo_path, index).map_err(user_error)).await
}

/// Writes one file of a stash to the working tree (the stash is kept).
#[tauri::command]
pub async fn cmd_take_stash_file(state: tauri::State<'_, AppState>, repo_id: String, index: usize, path: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        super::lfs_sync(&repo_path, stash_extras::take_file_from_stash(&repo_path, index, &path).map_err(user_error))
    })
    .await
}

#[tauri::command]
pub async fn cmd_stash_apply_check(state: tauri::State<'_, AppState>, repo_id: String, index: usize) -> Result<StashApplyCheck, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || stash_extras::stash_apply_check(&repo_path, index).map_err(user_error)).await
}
