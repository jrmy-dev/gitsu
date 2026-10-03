pub mod repo;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

/// One lock per repository (by normalized path): commands run concurrently on the
/// blocking pool, and two writers of the same index or refs (e.g. two quick Stage clicks)
/// would otherwise overwrite each other's result.
fn write_lock(repo_path: &str) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    let locks = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    crate::util::lock(locks)
        .entry(crate::repo_manager::path_key(repo_path))
        .or_default()
        .clone()
}

/// `blocking` for commands that modify the repository: serialized per repository.
pub async fn blocking_write<T, F>(lock: Arc<Mutex<()>>, f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    blocking(move || {
        let _guard = crate::util::lock(&lock);
        f()
    })
    .await
}

// ── Terminal ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_create_terminal(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    session_id: Option<String>,
) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let manager = state.terminal_manager.clone();
    // Spawning a shell (and reading settings) is blocking work.
    blocking(move || {
        let shell = crate::settings_manager::SettingsManager::load()
            .ok()
            .and_then(|s| s.terminal_shell)
            .filter(|s| !s.trim().is_empty());
        manager.create_session(session_id, repo_path, shell, app)
    })
    .await
}

#[tauri::command]
pub async fn cmd_terminal_input(
    state: tauri::State<'_, crate::AppState>,
    session_id: String,
    input: String,
) -> Result<(), String> {
    state.terminal_manager.write(&session_id, &input)
}

#[tauri::command]
pub async fn cmd_terminal_resize(
    state: tauri::State<'_, crate::AppState>,
    session_id: String,
    rows: u16,
    cols: u16,
) -> Result<(), String> {
    state.terminal_manager.resize(&session_id, rows, cols)
}

#[tauri::command]
pub async fn cmd_close_terminal(
    state: tauri::State<'_, crate::AppState>,
    session_id: String,
) -> Result<(), String> {
    state.terminal_manager.close(&session_id)
}

// ── Worktrees ─────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_list_worktrees(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<Vec<crate::git::worktrees::WorktreeInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::worktrees::WorktreeEngine::list_worktrees(&repo_path)).await
}

#[tauri::command]
pub async fn cmd_add_worktree(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    branch: String,
    new_branch: bool,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        if new_branch {
            crate::git::worktrees::WorktreeEngine::add_worktree_new_branch(&repo_path, &path, &branch)
        } else {
            crate::git::worktrees::WorktreeEngine::add_worktree(&repo_path, &path, &branch)
        }
    })
    .await
}

#[tauri::command]
pub async fn cmd_remove_worktree(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    force: bool,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::worktrees::WorktreeEngine::remove_worktree(&repo_path, &path, force)).await
}

#[tauri::command]
pub async fn cmd_prune_worktrees(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::worktrees::WorktreeEngine::prune_worktrees(&repo_path)).await
}

// ── Submodules ────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_list_submodules(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<Vec<crate::git::submodules::SubmoduleInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::submodules::SubmoduleEngine::list_submodules(&repo_path)).await
}

#[tauri::command]
pub async fn cmd_init_submodules(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: Option<String>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::submodules::SubmoduleEngine::init_submodules(&repo_path, path.as_deref())).await
}

#[tauri::command]
pub async fn cmd_update_submodules(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: Option<String>,
    recursive: bool,
    init: bool,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::submodules::SubmoduleEngine::update_submodules(&repo_path, path.as_deref(), recursive, init)).await
}

#[tauri::command]
pub async fn cmd_sync_submodules(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    recursive: bool,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::submodules::SubmoduleEngine::sync_submodules(&repo_path, recursive)).await
}
pub use repo::*;

use crate::error::user_error;

pub mod settings;
pub use settings::*;

use crate::git::{layout_dag, GitEngine, *};
use crate::workspace::{WorkspaceEngine, Workspace, AggregatedCommit, WorkspaceStats};
use crate::ai::{
    cache as ai_cache,
    client::AIClient,
    config::{AIProvider, AIConfigFile, load_config, save_config, store_key, get_key, resolve_key},
    prompts::{CommitTemplate, commit_prompt, pr_summary_prompt, changelog_prompt},
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
pub struct AISettingsInfo {
    pub provider: String,
    pub model: String,
    pub base_url: Option<String>,
    pub template: String,
    pub has_key: bool,
}

const DEFAULT_MAX_COMMITS: usize = 10_000;

#[tauri::command]
pub async fn cmd_open_repo(path: String) -> Result<RepoInfo, String> {
    blocking(move || {
        let engine = GitEngine::open_repo(&path).map_err(user_error)?;
        engine.get_repo_info().map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_list_commits(state: tauri::State<'_, crate::AppState>, repo_id: String, max_count: Option<u32>) -> Result<Vec<CommitInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let limit = max_count.map(|n| n as usize).unwrap_or(DEFAULT_MAX_COMMITS);
    blocking(move || {
        let engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        engine.walk_commits(limit).map_err(user_error)
    })
    .await
}

/// Returns commits + pre-computed DAG layout in one round-trip.
#[tauri::command]
pub async fn cmd_get_commit_graph(state: tauri::State<'_, crate::AppState>, repo_id: String, max_count: Option<u32>) -> Result<CommitGraph, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let limit = max_count.map(|n| n as usize).unwrap_or(DEFAULT_MAX_COMMITS);
    blocking(move || {
        let engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        let commits = engine.walk_commits(limit).map_err(user_error)?;
        let layout = layout_dag(&commits);
        Ok(CommitGraph { commits, layout })
    })
    .await
}

#[tauri::command]
pub async fn cmd_list_branches(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<BranchInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        engine.list_branches().map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_list_tags(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<TagInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        engine.list_tags().map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_list_remotes(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<(String, String)>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::list_remotes(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_list_stashes(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<StashInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let mut engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        engine.list_stashes().map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_get_commit_details(state: tauri::State<'_, crate::AppState>, repo_id: String, sha: String) -> Result<CommitDetailsInfo, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        engine.get_commit_details(&sha).map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_get_commit_hunks(state: tauri::State<'_, crate::AppState>, repo_id: String, sha: String, path: String) -> Result<Vec<HunkJson>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        engine.get_commit_hunks(&sha, &path).map_err(user_error)
    })
    .await
}

// ── Pilier 2 ──────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_get_status(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<StatusInfo, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::get_status(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_stage_file(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::stage_file(&repo_path, &path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_unstage_file(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::unstage_file(&repo_path, &path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_stage_all(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::stage_all(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_unstage_all(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::unstage_all(&repo_path).map_err(user_error)).await
}

/// Discards the unstaged changes of `path` (an untracked file is deleted). With
/// `include_staged`, the file is restored from HEAD in both the index and the working tree.
#[tauri::command]
pub async fn cmd_discard_changes(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    include_staged: Option<bool>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        GitEngine::discard_changes(&repo_path, &path, include_staged.unwrap_or(false)).map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_stage_hunk(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String, hunk_idx: usize) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::stage_hunk(&repo_path, &path, hunk_idx).map_err(user_error)).await
}

/// Builds the line selection of `cmd_stage_lines` / `cmd_unstage_lines`. `addedRanges` /
/// `removedRanges` are unambiguous; the legacy `lineRanges` applies to both sides.
fn line_selection(
    line_ranges: Option<Vec<(usize, usize)>>,
    added_ranges: Option<Vec<(usize, usize)>>,
    removed_ranges: Option<Vec<(usize, usize)>>,
) -> Result<LineSelection, String> {
    if added_ranges.is_some() || removed_ranges.is_some() {
        return Ok(LineSelection {
            added: added_ranges.unwrap_or_default(),
            removed: removed_ranges.unwrap_or_default(),
        });
    }
    match line_ranges {
        Some(r) => Ok(LineSelection { added: r.clone(), removed: r }),
        None => Err("No lines selected".to_string()),
    }
}

#[tauri::command]
pub async fn cmd_stage_lines(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    line_ranges: Option<Vec<(usize, usize)>>,
    added_ranges: Option<Vec<(usize, usize)>>,
    removed_ranges: Option<Vec<(usize, usize)>>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let selection = line_selection(line_ranges, added_ranges, removed_ranges)?;
    blocking_write(write_lock(&repo_path), move || {
        GitEngine::stage_lines(&repo_path, &path, &selection).map_err(user_error)
    })
    .await
}

/// `addedRanges`: index line numbers of staged '+' lines; `removedRanges`: HEAD line
/// numbers of staged '-' lines.
#[tauri::command]
pub async fn cmd_unstage_lines(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    line_ranges: Option<Vec<(usize, usize)>>,
    added_ranges: Option<Vec<(usize, usize)>>,
    removed_ranges: Option<Vec<(usize, usize)>>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let selection = line_selection(line_ranges, added_ranges, removed_ranges)?;
    blocking_write(write_lock(&repo_path), move || {
        GitEngine::unstage_lines(&repo_path, &path, &selection).map_err(user_error)
    })
    .await
}

/// `hunkIndex` indexes the staged hunks (`staged: true`, in order) of
/// `cmd_get_commit_hunks(repoId, "WIP", path)`.
#[tauri::command]
pub async fn cmd_unstage_hunk(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    hunk_index: usize,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        GitEngine::unstage_hunk(&repo_path, &path, hunk_index).map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_create_commit(state: tauri::State<'_, crate::AppState>, repo_id: String, message: String, amend: bool, sign: bool) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::create_commit(&repo_path, &message, amend, sign).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_fetch(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: Option<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::fetch(&repo_path, remote.as_deref()).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_pull(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: Option<String>, rebase: Option<bool>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::pull(&repo_path, remote.as_deref(), rebase.unwrap_or(false)).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_push(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: Option<String>, branch: Option<String>, force: Option<bool>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::push(&repo_path, remote.as_deref(), branch.as_deref(), force.unwrap_or(false)).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_create_branch(state: tauri::State<'_, crate::AppState>, repo_id: String, name: String, from_sha: Option<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::create_branch(&repo_path, &name, from_sha.as_deref()).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_delete_branch(state: tauri::State<'_, crate::AppState>, repo_id: String, name: String, force: bool) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::delete_branch(&repo_path, &name, force).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_rename_branch(state: tauri::State<'_, crate::AppState>, repo_id: String, old_name: String, new_name: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::rename_branch(&repo_path, &old_name, &new_name).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_checkout(state: tauri::State<'_, crate::AppState>, repo_id: String, ref_name: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::checkout(&repo_path, &ref_name).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_merge(state: tauri::State<'_, crate::AppState>, repo_id: String, from_branch: String, commit_message: Option<String>) -> Result<MergeResult, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::merge(&repo_path, &from_branch, commit_message.as_deref()).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_rebase(state: tauri::State<'_, crate::AppState>, repo_id: String, onto_branch: String) -> Result<RebaseResult, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::rebase(&repo_path, &onto_branch).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_cherry_pick(state: tauri::State<'_, crate::AppState>, repo_id: String, commit_sha: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::cherry_pick(&repo_path, &commit_sha).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_revert(state: tauri::State<'_, crate::AppState>, repo_id: String, commit_sha: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::revert(&repo_path, &commit_sha).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_reset(state: tauri::State<'_, crate::AppState>, repo_id: String, to_sha: String, mode: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let reset_mode = match mode.as_str() {
        "soft" => ResetMode::Soft,
        "hard" => ResetMode::Hard,
        _ => ResetMode::Mixed,
    };
    blocking_write(write_lock(&repo_path), move || GitEngine::reset(&repo_path, &to_sha, reset_mode).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_stash_create(state: tauri::State<'_, crate::AppState>, repo_id: String, message: Option<String>, include_untracked: bool, keep_index: Option<bool>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::stash_create(&repo_path, message.as_deref(), include_untracked, keep_index.unwrap_or(false)).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_stash_apply(state: tauri::State<'_, crate::AppState>, repo_id: String, index: usize) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::stash_apply(&repo_path, index).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_stash_pop(state: tauri::State<'_, crate::AppState>, repo_id: String, index: usize) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::stash_pop(&repo_path, index).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_stash_drop(state: tauri::State<'_, crate::AppState>, repo_id: String, index: usize) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::stash_drop(&repo_path, index).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_create_tag(state: tauri::State<'_, crate::AppState>, repo_id: String, name: String, sha: String, message: Option<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::create_tag(&repo_path, &name, &sha, message.as_deref()).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_delete_tag(state: tauri::State<'_, crate::AppState>, repo_id: String, name: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::delete_tag(&repo_path, &name).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_push_tags(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::push_tags(&repo_path, &remote).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_push_tag(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: String, tag: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::push_tag(&repo_path, &remote, &tag).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_delete_remote_tag(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: String, tag: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::delete_remote_tag(&repo_path, &remote, &tag).map_err(user_error)).await
}

/// `branch` is the branch name on the remote ("feature"); "origin/feature" is also accepted.
#[tauri::command]
pub async fn cmd_delete_remote_branch(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: String, branch: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::delete_remote_branch(&repo_path, &remote, &branch).map_err(user_error)).await
}

/// Stops the running fetch / pull / push of the repository. Deliberately not serialized
/// with the write lock, which the operation being cancelled holds.
#[tauri::command]
pub async fn cmd_cancel_operation(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::network::request_cancel(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_get_diff(state: tauri::State<'_, crate::AppState>, repo_id: String, from_sha: String, to_sha: String, path: Option<String>) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::get_diff(&repo_path, &from_sha, &to_sha, path.as_deref()).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_get_workdir_diff(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::get_workdir_diff(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_get_file_at_commit(state: tauri::State<'_, crate::AppState>, repo_id: String, sha: String, path: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::get_file_at_commit(&repo_path, &sha, &path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_get_reflog(state: tauri::State<'_, crate::AppState>, repo_id: String, limit: usize) -> Result<Vec<ReflogEntry>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::get_reflog(&repo_path, limit).map_err(user_error)).await
}

/// What `cmd_undo_last_operation` would do now (for a confirmation dialog).
#[tauri::command]
pub async fn cmd_describe_undo(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<UndoPlan, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::describe_undo(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_undo_last_operation(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::undo_last_operation(&repo_path).map_err(user_error)).await
}

// ── Pilier 3 — Conflicts ──────────────────────────────────

#[tauri::command]
pub async fn cmd_get_conflicts(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<ConflictFile>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::get_conflicts(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_get_conflict_details(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String) -> Result<ConflictDetails, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::get_conflict_details(&repo_path, &path).map_err(user_error)).await
}

/// `strategy`: "ours" | "theirs" | "both" | "manual" (then `content` is the resolved file).
/// Legacy form: any other `strategy` without `content` is taken as the manual content.
fn conflict_strategy(strategy: String, content: Option<String>) -> Result<ConflictStrategy, String> {
    match (strategy.as_str(), content) {
        ("ours", None) => Ok(ConflictStrategy::Ours),
        ("theirs", None) => Ok(ConflictStrategy::Theirs),
        ("both", None) => Ok(ConflictStrategy::Both),
        ("ours" | "theirs" | "both", Some(_)) => {
            Err(format!("'content' is only valid with strategy 'manual', not '{}'", strategy))
        }
        ("manual", Some(c)) => Ok(ConflictStrategy::Manual(c)),
        ("manual", None) => Err("Strategy 'manual' needs the resolved 'content'".to_string()),
        (_, None) => Ok(ConflictStrategy::Manual(strategy)),
        (other, Some(_)) => Err(format!("Unknown conflict strategy '{}'", other)),
    }
}

#[tauri::command]
pub async fn cmd_resolve_conflict(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    strategy: String,
    content: Option<String>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let s = conflict_strategy(strategy, content)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::resolve_conflict(&repo_path, &path, s).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_mark_conflict_resolved(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::mark_resolved(&repo_path, &path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_complete_merge(state: tauri::State<'_, crate::AppState>, repo_id: String, message: Option<String>) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::complete_merge(&repo_path, message.as_deref()).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_abort_merge(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::abort_merge(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_continue_rebase(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::continue_rebase(&repo_path).map_err(user_error)).await
}

/// Drops the commit being applied by the paused rebase (or cherry-pick / revert) and goes on.
#[tauri::command]
pub async fn cmd_skip_rebase_step(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<RebaseResult, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::skip_rebase_step(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_abort_rebase(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::abort_rebase(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_is_in_merge_state(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<bool, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::is_in_merge_state(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_get_merge_head(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Option<String>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::get_merge_head(&repo_path).map_err(user_error)).await
}

// ── Pilier 3 — Git Profiles ───────────────────────────────
use crate::git::{GitProfile, get_profiles, save_profile, delete_profile, apply_profile};

#[tauri::command]
pub async fn cmd_get_profiles() -> Result<Vec<GitProfile>, String> {
    get_profiles().map_err(user_error)
}

#[tauri::command]
pub async fn cmd_save_profile(profile: GitProfile) -> Result<(), String> {
    save_profile(profile).map_err(user_error)
}

#[tauri::command]
pub async fn cmd_delete_profile(id: String) -> Result<(), String> {
    delete_profile(&id).map_err(user_error)
}

#[tauri::command]
pub async fn cmd_apply_profile(state: tauri::State<'_, crate::AppState>, repo_id: String, profile_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || apply_profile(&repo_path, &profile_id).map_err(user_error)).await
}

// ── Pilier 3 — Providers ──────────────────────────────────
use std::str::FromStr;
use crate::providers::{self, ProviderType};
use crate::providers::types::{CommitStatus, CreatePRData, PR, ProviderUser};

#[tauri::command]
pub async fn cmd_set_provider_token(provider: String, token: String) -> Result<ProviderUser, String> {
    let p = ProviderType::from_str(&provider)?;
    let user = match p {
        ProviderType::GitHub => providers::github::get_user(&token).await?,
        ProviderType::GitLab => providers::gitlab::get_user(&token).await?,
        ProviderType::Bitbucket => providers::bitbucket::get_user(&token).await?,
    };
    providers::store_token(&p, &token)?;
    Ok(user)
}

#[tauri::command]
pub async fn cmd_get_provider_user(provider: String) -> Result<Option<ProviderUser>, String> {
    let p = ProviderType::from_str(&provider)?;
    match providers::get_token(&p)? {
        None => Ok(None),
        Some(token) => {
            let user = match p {
                ProviderType::GitHub => providers::github::get_user(&token).await?,
                ProviderType::GitLab => providers::gitlab::get_user(&token).await?,
                ProviderType::Bitbucket => providers::bitbucket::get_user(&token).await?,
            };
            Ok(Some(user))
        }
    }
}

#[tauri::command]
pub async fn cmd_is_provider_authenticated(provider: String) -> Result<bool, String> {
    let p = ProviderType::from_str(&provider)?;
    Ok(providers::get_token(&p)?.is_some())
}

#[tauri::command]
pub async fn cmd_provider_logout(provider: String) -> Result<(), String> {
    let p = ProviderType::from_str(&provider)?;
    providers::delete_token(&p)
}

#[tauri::command]
pub async fn cmd_get_provider_settings_url(provider: String) -> Result<String, String> {
    let p = ProviderType::from_str(&provider)?;
    Ok(p.settings_page_url().to_string())
}

#[tauri::command]
pub async fn cmd_list_prs(provider: String, repo_owner: String, repo_name: String) -> Result<Vec<PR>, String> {
    let p = ProviderType::from_str(&provider)?;
    let token = providers::get_token(&p)?.ok_or("Not authenticated")?;
    match p {
        ProviderType::GitHub => providers::github::list_prs(&token, &repo_owner, &repo_name).await,
        ProviderType::GitLab => providers::gitlab::list_prs(&token, &repo_owner, &repo_name).await,
        ProviderType::Bitbucket => providers::bitbucket::list_prs(&token, &repo_owner, &repo_name).await,
    }
}

#[tauri::command]
pub async fn cmd_create_pr(provider: String, repo_owner: String, repo_name: String, title: String, description: Option<String>, head: String, base: String) -> Result<PR, String> {
    let p = ProviderType::from_str(&provider)?;
    let token = providers::get_token(&p)?.ok_or("Not authenticated")?;
    let data = CreatePRData { title, description, head, base };
    match p {
        ProviderType::GitHub => providers::github::create_pr(&token, &repo_owner, &repo_name, &data).await,
        ProviderType::GitLab => providers::gitlab::create_pr(&token, &repo_owner, &repo_name, &data).await,
        ProviderType::Bitbucket => providers::bitbucket::create_pr(&token, &repo_owner, &repo_name, &data).await,
    }
}

#[tauri::command]
pub async fn cmd_get_commit_status(provider: String, repo_owner: String, repo_name: String, sha: String) -> Result<CommitStatus, String> {
    let p = ProviderType::from_str(&provider)?;
    let token = providers::get_token(&p)?.ok_or("Not authenticated")?;
    match p {
        ProviderType::GitHub => providers::github::get_commit_status(&token, &repo_owner, &repo_name, &sha).await,
        ProviderType::GitLab => providers::gitlab::get_commit_status(&token, &repo_owner, &repo_name, &sha).await,
        ProviderType::Bitbucket => providers::bitbucket::get_commit_status(&token, &repo_owner, &repo_name, &sha).await,
    }
}

// ── Pilier 6 — Multi-Repo Workspaces ─────────────────────────────────────────

#[tauri::command]
pub async fn cmd_create_workspace(name: String) -> Result<Workspace, String> {
    blocking(move || WorkspaceEngine::create(name).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_list_workspaces() -> Result<Vec<Workspace>, String> {
    blocking(move || WorkspaceEngine::list().map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_get_workspace(id: String) -> Result<Workspace, String> {
    blocking(move || WorkspaceEngine::get(&id).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_rename_workspace(id: String, new_name: String) -> Result<(), String> {
    blocking(move || WorkspaceEngine::rename(&id, new_name).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_delete_workspace(id: String) -> Result<(), String> {
    blocking(move || WorkspaceEngine::delete(&id).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_add_repo_to_workspace(workspace_id: String, repo_path: String) -> Result<(), String> {
    blocking(move || WorkspaceEngine::add_repo(&workspace_id, repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_remove_repo_from_workspace(workspace_id: String, repo_path: String) -> Result<(), String> {
    blocking(move || WorkspaceEngine::remove_repo(&workspace_id, &repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_get_aggregated_commits(workspace_id: String, limit: usize) -> Result<Vec<AggregatedCommit>, String> {
    blocking(move || WorkspaceEngine::aggregated_commits(&workspace_id, limit).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_get_workspace_stats(workspace_id: String) -> Result<WorkspaceStats, String> {
    blocking(move || WorkspaceEngine::stats(&workspace_id).map_err(user_error)).await
}

// ── Pilier 4 — AI Superpowers ─────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_save_ai_settings(
    provider: String,
    model: String,
    api_key: Option<String>,
    base_url: Option<String>,
    template: String,
) -> Result<(), String> {
    let p = AIProvider::from_str(&provider)?;
    if let Some(key) = api_key {
        if !key.is_empty() {
            store_key(&p, &key)?;
        }
    }
    let cfg = AIConfigFile { provider: p, model, base_url, template };
    save_config(&cfg).map_err(user_error)
}

#[tauri::command]
pub async fn cmd_get_ai_settings() -> Result<AISettingsInfo, String> {
    let cfg = load_config().unwrap_or(AIConfigFile {
        provider: AIProvider::OpenRouter,
        model: "openai/gpt-4o-mini".to_string(),
        base_url: None,
        template: "conventional".to_string(),
    });
    let has_key = !cfg.provider.requires_key() || get_key(&cfg.provider).ok().flatten().is_some();
    Ok(AISettingsInfo {
        provider: cfg.provider.to_str().to_string(),
        model: cfg.model,
        base_url: cfg.base_url,
        template: cfg.template,
        has_key,
    })
}

#[tauri::command]
pub async fn cmd_generate_commit_message(state: tauri::State<'_, crate::AppState>, repo_id: String, template: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let (diff, recent) = blocking(move || {
        let diff = GitEngine::get_staged_diff(&repo_path).map_err(user_error)?;
        let recent: Vec<String> = GitEngine::open_repo(&repo_path)
            .and_then(|engine| engine.walk_commits(5))
            .unwrap_or_default()
            .into_iter()
            .map(|c| c.message_short)
            .collect();
        Ok((diff, recent))
    })
    .await?;
    if diff.trim().is_empty() {
        return Err("No staged changes — stage some files first".to_string());
    }

    let cfg = load_config().ok_or("AI not configured — open Settings · AI first")?;
    // A digest keeps the key small while every byte of the diff still participates.
    let diff_digest = {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        diff.hash(&mut h);
        format!("{:016x}:{}", h.finish(), diff.len())
    };
    let cache_key = format!("commit:{}:{}:{}:{}", cfg.provider.to_str(), cfg.model, template, diff_digest);
    if let Some(cached) = ai_cache::get(&cache_key) {
        return Ok(cached);
    }
    ai_cache::check_rate_limit()?;
    let api_key = resolve_key(&cfg.provider)?;

    let tmpl = CommitTemplate::from_str(&template);
    let (system, user) = commit_prompt(&diff, &recent, tmpl);

    let client = AIClient::new(&cfg, api_key);
    let result = client.complete(&system, &user, 120).await
        .map_err(|e| format!("AI suggestion failed: {e}"))?;

    ai_cache::set(&cache_key, result.clone());
    Ok(result)
}

#[tauri::command]
pub async fn cmd_generate_pr_summary(state: tauri::State<'_, crate::AppState>, repo_id: String, base_sha: String, head_sha: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let cfg = load_config().ok_or("AI not configured — open Settings · AI first")?;
    let cache_key = format!("pr:{}:{}:{}:{}", cfg.provider.to_str(), cfg.model, base_sha, head_sha);
    if let Some(cached) = ai_cache::get(&cache_key) {
        return Ok(cached);
    }

    let (messages, diff_combined) = blocking(move || {
        let commits = GitEngine::walk_commits_range(&repo_path, &base_sha, &head_sha)
            .map_err(user_error)?;
        if commits.is_empty() {
            return Err("No commits in range".to_string());
        }
        let messages: Vec<String> = commits.iter().map(|c| c.message_short.clone()).collect();
        let diff_combined: String = commits.iter()
            .filter_map(|c| c.parents.first().map(|p| (p.clone(), c.sha.clone())))
            .filter_map(|(from, to)| GitEngine::get_diff(&repo_path, &from, &to, None).ok())
            .take(5)
            .collect::<Vec<_>>()
            .join("\n---\n");
        Ok((messages, diff_combined))
    })
    .await?;

    ai_cache::check_rate_limit()?;
    let api_key = resolve_key(&cfg.provider)?;
    let (system, user) = pr_summary_prompt(&messages, &diff_combined);
    let client = AIClient::new(&cfg, api_key);
    let result = client.complete(&system, &user, 600).await
        .map_err(|e| format!("AI failed: {e}"))?;

    ai_cache::set(&cache_key, result.clone());
    Ok(result)
}

#[tauri::command]
pub async fn cmd_generate_changelog(state: tauri::State<'_, crate::AppState>, repo_id: String, base_sha: String, head_sha: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let cfg = load_config().ok_or("AI not configured — open Settings · AI first")?;
    let cache_key = format!("changelog:{}:{}:{}:{}", cfg.provider.to_str(), cfg.model, base_sha, head_sha);
    if let Some(cached) = ai_cache::get(&cache_key) {
        return Ok(cached);
    }

    let messages = blocking(move || {
        let commits = GitEngine::walk_commits_range(&repo_path, &base_sha, &head_sha)
            .map_err(user_error)?;
        if commits.is_empty() {
            return Err("No commits in range".to_string());
        }
        Ok(commits.into_iter().map(|c| c.message).collect::<Vec<String>>())
    })
    .await?;

    ai_cache::check_rate_limit()?;
    let api_key = resolve_key(&cfg.provider)?;
    let (system, user) = changelog_prompt(&messages);
    let client = AIClient::new(&cfg, api_key);
    let result = client.complete(&system, &user, 800).await
        .map_err(|e| format!("AI failed: {e}"))?;

    ai_cache::set(&cache_key, result.clone());
    Ok(result)
}

// ── Pilier 7 — Interactive Rebase ─────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_prepare_rebase(state: tauri::State<'_, crate::AppState>, repo_id: String, onto_ref: String) -> Result<RebasePlan, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || RebaseEngine::prepare_rebase(&repo_path, onto_ref).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_generate_rebase_preview(plan: RebasePlan) -> Result<RebasePreview, String> {
    Ok(RebaseEngine::generate_preview(&plan))
}

#[tauri::command]
pub async fn cmd_apply_rebase(state: tauri::State<'_, crate::AppState>, repo_id: String, plan: RebasePlan) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || RebaseEngine::apply_rebase(&repo_path, &plan).map_err(user_error)).await
}

// ── Phase 3 — Blame & Bisect ──────────────────────────────────────────────────

use crate::git::blame::BlameLine;
use crate::git::bisect::BisectStatus;

#[tauri::command]
pub async fn cmd_get_blame(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    file_path: String,
    sha: Option<String>,
) -> Result<Vec<BlameLine>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::blame::get_blame(&repo_path, &file_path, sha.as_deref())).await
}

#[tauri::command]
pub async fn cmd_start_bisect(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    bad_sha: String,
    good_sha: String,
) -> Result<BisectStatus, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::bisect::start_bisect(&repo_path, &bad_sha, &good_sha)).await
}

#[tauri::command]
pub async fn cmd_bisect_good(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<BisectStatus, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::bisect::bisect_good(&repo_path)).await
}

#[tauri::command]
pub async fn cmd_bisect_bad(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<BisectStatus, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::bisect::bisect_bad(&repo_path)).await
}

#[tauri::command]
pub async fn cmd_bisect_skip(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<BisectStatus, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::bisect::bisect_skip(&repo_path)).await
}

/// `None` when no bisect session is running — lets the UI restore the banner after a restart.
#[tauri::command]
pub async fn cmd_get_bisect_status(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<Option<BisectStatus>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::bisect::get_bisect_status(&repo_path)).await
}

/// One of "clean" | "merge" | "cherry-pick" | "revert" | "rebase" | "bisect" | "am".
#[tauri::command]
pub async fn cmd_get_operation_state(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::operation_state(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_abort_bisect(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::bisect::abort_bisect(&repo_path)).await
}

#[tauri::command]
pub async fn cmd_semantic_search(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    query: String,
) -> Result<Vec<crate::ai::embeddings::SemanticSearchResult>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;

    blocking(move || {
        let engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        let commits = engine
            .walk_commits(300)
            .unwrap_or_default()
            .into_iter()
            .map(|c| (c.sha, c.message_short, c.author, c.date))
            .collect::<Vec<_>>();
        Ok(crate::ai::embeddings::semantic_search(&query, &commits))
    })
    .await
}

/// `base_url` and `api_key` are optional overrides so unsaved form values can be tested;
/// otherwise the saved config (same provider) and keyring entry are used. The saved key is
/// never sent to a base URL other than the saved one (see `connection_test_target`).
#[tauri::command]
pub async fn cmd_test_ai_connection(
    provider: String,
    model: String,
    base_url: Option<String>,
    api_key: Option<String>,
) -> Result<String, String> {
    let p = AIProvider::from_str(&provider)?;
    let saved = load_config();
    let (base_url, api_key) = crate::ai::config::connection_test_target(
        &p,
        base_url,
        api_key,
        saved.as_ref(),
        || resolve_key(&p),
    )?;
    let cfg = AIConfigFile {
        provider: p,
        model: model.clone(),
        base_url,
        template: "conventional".to_string(),
    };
    let client = AIClient::new(&cfg, api_key);
    client.complete("You are a test.", "Reply with OK.", 5).await?;
    Ok(format!("Connected · {}", model))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conflict_strategy_parsing() {
        assert!(matches!(conflict_strategy("ours".into(), None), Ok(ConflictStrategy::Ours)));
        assert!(matches!(conflict_strategy("theirs".into(), None), Ok(ConflictStrategy::Theirs)));
        assert!(matches!(conflict_strategy("both".into(), None), Ok(ConflictStrategy::Both)));
        // Manual content that happens to equal a keyword is no longer ambiguous.
        match conflict_strategy("manual".into(), Some("ours".into())) {
            Ok(ConflictStrategy::Manual(c)) => assert_eq!(c, "ours"),
            other => panic!("{:?}", other),
        }
        assert!(conflict_strategy("manual".into(), None).is_err());
        assert!(conflict_strategy("ours".into(), Some("x".into())).is_err());
        assert!(conflict_strategy("bogus".into(), Some("x".into())).is_err());
        // Legacy form: content passed as the strategy.
        match conflict_strategy("line 1\nline 2\n".into(), None) {
            Ok(ConflictStrategy::Manual(c)) => assert_eq!(c, "line 1\nline 2\n"),
            other => panic!("{:?}", other),
        }
    }

    #[test]
    fn line_selection_parsing() {
        let s = line_selection(None, Some(vec![(1, 2)]), None).unwrap();
        assert_eq!((s.added, s.removed), (vec![(1, 2)], vec![]));
        let s = line_selection(Some(vec![(3, 3)]), None, None).unwrap();
        assert_eq!((s.added, s.removed), (vec![(3, 3)], vec![(3, 3)]));
        let s = line_selection(Some(vec![(9, 9)]), None, Some(vec![(4, 4)])).unwrap();
        assert_eq!((s.added, s.removed), (vec![], vec![(4, 4)]), "explicit ranges win");
        assert!(line_selection(None, None, None).is_err());
    }

    #[test]
    fn write_lock_is_shared_per_repository() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().to_string();
        let a = write_lock(&p);
        let b = write_lock(&format!("{}{}", p, std::path::MAIN_SEPARATOR));
        assert!(Arc::ptr_eq(&a, &b), "path variants share one lock");
        let other = tempfile::tempdir().unwrap();
        assert!(!Arc::ptr_eq(&a, &write_lock(&other.path().to_string_lossy())));
    }

    #[test]
    fn write_lock_serializes_index_writers() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().to_string();
        let repo = git2::Repository::init(&p).unwrap();
        drop(repo);
        let files: Vec<String> = (0..16).map(|i| format!("f{}.txt", i)).collect();
        for f in &files {
            std::fs::write(dir.path().join(f), f).unwrap();
        }
        let handles: Vec<_> = files
            .iter()
            .cloned()
            .map(|f| {
                let p = p.clone();
                let lock = write_lock(&p);
                std::thread::spawn(move || {
                    let _g = crate::util::lock(&lock);
                    GitEngine::stage_file(&p, &f).unwrap();
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(GitEngine::get_status(&p).unwrap().staged.len(), files.len(), "no staged file lost");
    }
}
