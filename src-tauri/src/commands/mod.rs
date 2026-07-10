pub mod repo;

// ── Terminal ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_create_terminal(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<String, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    let id = uuid::Uuid::new_v4().to_string();
    state.terminal_manager.create_session(id.clone(), repo_path, app)?;
    Ok(id)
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
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    crate::git::worktrees::WorktreeEngine::list_worktrees(&repo_path)
}

#[tauri::command]
pub async fn cmd_add_worktree(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    branch: String,
    new_branch: bool,
) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    if new_branch {
        crate::git::worktrees::WorktreeEngine::add_worktree_new_branch(&repo_path, &path, &branch)
    } else {
        crate::git::worktrees::WorktreeEngine::add_worktree(&repo_path, &path, &branch)
    }
}

#[tauri::command]
pub async fn cmd_remove_worktree(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    force: bool,
) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    crate::git::worktrees::WorktreeEngine::remove_worktree(&repo_path, &path, force)
}

#[tauri::command]
pub async fn cmd_prune_worktrees(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    crate::git::worktrees::WorktreeEngine::prune_worktrees(&repo_path)
}

// ── Submodules ────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_list_submodules(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<Vec<crate::git::submodules::SubmoduleInfo>, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    crate::git::submodules::SubmoduleEngine::list_submodules(&repo_path)
}

#[tauri::command]
pub async fn cmd_init_submodules(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: Option<String>,
) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    crate::git::submodules::SubmoduleEngine::init_submodules(&repo_path, path.as_deref())
}

#[tauri::command]
pub async fn cmd_update_submodules(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: Option<String>,
    recursive: bool,
    init: bool,
) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    crate::git::submodules::SubmoduleEngine::update_submodules(&repo_path, path.as_deref(), recursive, init)
}

#[tauri::command]
pub async fn cmd_sync_submodules(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    recursive: bool,
) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    crate::git::submodules::SubmoduleEngine::sync_submodules(&repo_path, recursive)
}
pub use repo::*;

pub mod settings;
pub use settings::*;

use crate::git::{layout_dag, GitEngine, *};
use crate::workspace::{WorkspaceEngine, Workspace, AggregatedCommit, WorkspaceStats};
use crate::ai::{
    cache as ai_cache,
    client::AIClient,
    config::{AIProvider, AIConfigFile, load_config, save_config, store_key, get_key},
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
    let engine = GitEngine::open_repo(&path).map_err(|e| e.to_string())?;
    engine.get_repo_info().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_list_commits(state: tauri::State<'_, crate::AppState>, repo_id: String, max_count: Option<u32>) -> Result<Vec<CommitInfo>, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    let limit = max_count.map(|n| n as usize).unwrap_or(DEFAULT_MAX_COMMITS);
    let engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    engine.walk_commits(limit).map_err(|e| e.to_string())
}

/// Returns commits + pre-computed DAG layout in one round-trip.
#[tauri::command]
pub async fn cmd_get_commit_graph(state: tauri::State<'_, crate::AppState>, repo_id: String, max_count: Option<u32>) -> Result<CommitGraph, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    let limit = max_count.map(|n| n as usize).unwrap_or(DEFAULT_MAX_COMMITS);
    let engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    let commits = engine.walk_commits(limit).map_err(|e| e.to_string())?;
    let layout = layout_dag(&commits);
    Ok(CommitGraph { commits, layout })
}

#[tauri::command]
pub async fn cmd_list_branches(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<BranchInfo>, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    let engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    engine.list_branches().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_list_tags(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<TagInfo>, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    let engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    engine.list_tags().map_err(|e| e.to_string())
}

#[allow(dead_code)]
#[tauri::command]
pub async fn cmd_list_remotes(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<(String, String)>, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::list_remotes(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_list_stashes(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<StashInfo>, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    let mut engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    engine.list_stashes().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_commit_details(state: tauri::State<'_, crate::AppState>, repo_id: String, sha: String) -> Result<CommitDetailsInfo, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    let engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    engine.get_commit_details(&sha).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_commit_hunks(state: tauri::State<'_, crate::AppState>, repo_id: String, sha: String, path: String) -> Result<Vec<HunkJson>, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    let engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    engine.get_commit_hunks(&sha, &path).map_err(|e| e.to_string())
}

// ── Pilier 2 ──────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_get_status(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<StatusInfo, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::get_status(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stage_file(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::stage_file(&repo_path, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_unstage_file(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::unstage_file(&repo_path, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stage_all(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::stage_all(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_unstage_all(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::unstage_all(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_discard_changes(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::discard_changes(&repo_path, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stage_hunk(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String, hunk_idx: usize) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::stage_hunk(&repo_path, &path, hunk_idx).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stage_lines(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String, line_ranges: Vec<(usize, usize)>) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::stage_lines(&repo_path, &path, line_ranges).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_create_commit(state: tauri::State<'_, crate::AppState>, repo_id: String, message: String, amend: bool, sign: bool) -> Result<String, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::create_commit(&repo_path, &message, amend, sign).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_fetch(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: Option<String>) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::fetch(&repo_path, remote.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_pull(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: Option<String>, rebase: Option<bool>) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::pull(&repo_path, remote.as_deref(), rebase.unwrap_or(false)).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_push(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: Option<String>, branch: Option<String>, force: Option<bool>) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::push(&repo_path, remote.as_deref(), branch.as_deref(), force.unwrap_or(false)).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_create_branch(state: tauri::State<'_, crate::AppState>, repo_id: String, name: String, from_sha: Option<String>) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::create_branch(&repo_path, &name, from_sha.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_delete_branch(state: tauri::State<'_, crate::AppState>, repo_id: String, name: String, force: bool) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::delete_branch(&repo_path, &name, force).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_rename_branch(state: tauri::State<'_, crate::AppState>, repo_id: String, old_name: String, new_name: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::rename_branch(&repo_path, &old_name, &new_name).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_checkout(state: tauri::State<'_, crate::AppState>, repo_id: String, ref_name: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::checkout(&repo_path, &ref_name).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_merge(state: tauri::State<'_, crate::AppState>, repo_id: String, from_branch: String, commit_message: Option<String>) -> Result<MergeResult, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::merge(&repo_path, &from_branch, commit_message.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_rebase(state: tauri::State<'_, crate::AppState>, repo_id: String, onto_branch: String) -> Result<RebaseResult, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::rebase(&repo_path, &onto_branch).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_cherry_pick(state: tauri::State<'_, crate::AppState>, repo_id: String, commit_sha: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::cherry_pick(&repo_path, &commit_sha).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_revert(state: tauri::State<'_, crate::AppState>, repo_id: String, commit_sha: String) -> Result<String, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::revert(&repo_path, &commit_sha).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_reset(state: tauri::State<'_, crate::AppState>, repo_id: String, to_sha: String, mode: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    let reset_mode = match mode.as_str() {
        "soft" => ResetMode::Soft,
        "hard" => ResetMode::Hard,
        _ => ResetMode::Mixed,
    };
    GitEngine::reset(&repo_path, &to_sha, reset_mode).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stash_create(state: tauri::State<'_, crate::AppState>, repo_id: String, message: Option<String>, include_untracked: bool, keep_index: Option<bool>) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::stash_create(&repo_path, message.as_deref(), include_untracked, keep_index.unwrap_or(false)).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stash_apply(state: tauri::State<'_, crate::AppState>, repo_id: String, index: usize) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::stash_apply(&repo_path, index).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stash_pop(state: tauri::State<'_, crate::AppState>, repo_id: String, index: usize) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::stash_pop(&repo_path, index).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stash_drop(state: tauri::State<'_, crate::AppState>, repo_id: String, index: usize) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::stash_drop(&repo_path, index).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_create_tag(state: tauri::State<'_, crate::AppState>, repo_id: String, name: String, sha: String, message: Option<String>) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::create_tag(&repo_path, &name, &sha, message.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_delete_tag(state: tauri::State<'_, crate::AppState>, repo_id: String, name: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::delete_tag(&repo_path, &name).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_push_tags(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::push_tags(&repo_path, &remote).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_diff(state: tauri::State<'_, crate::AppState>, repo_id: String, from_sha: String, to_sha: String, path: Option<String>) -> Result<String, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::get_diff(&repo_path, &from_sha, &to_sha, path.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_workdir_diff(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<String, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::get_workdir_diff(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_file_at_commit(state: tauri::State<'_, crate::AppState>, repo_id: String, sha: String, path: String) -> Result<String, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::get_file_at_commit(&repo_path, &sha, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_reflog(state: tauri::State<'_, crate::AppState>, repo_id: String, limit: usize) -> Result<Vec<ReflogEntry>, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::get_reflog(&repo_path, limit).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_undo_last_operation(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::undo_last_operation(&repo_path).map_err(|e| e.to_string())
}

// ── Pilier 3 — Conflicts ──────────────────────────────────

#[tauri::command]
pub async fn cmd_get_conflicts(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<ConflictFile>, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::get_conflicts(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_conflict_details(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String) -> Result<ConflictDetails, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::get_conflict_details(&repo_path, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_resolve_conflict(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String, strategy: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    use crate::git::ConflictStrategy;
    let s = match strategy.as_str() {
        "ours"   => ConflictStrategy::Ours,
        "theirs" => ConflictStrategy::Theirs,
        "both"   => ConflictStrategy::Both,
        manual   => ConflictStrategy::Manual(manual.to_string()),
    };
    GitEngine::resolve_conflict(&repo_path, &path, s).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_mark_conflict_resolved(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::mark_resolved(&repo_path, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_complete_merge(state: tauri::State<'_, crate::AppState>, repo_id: String, message: Option<String>) -> Result<String, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::complete_merge(&repo_path, message.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_abort_merge(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::abort_merge(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_continue_rebase(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::continue_rebase(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_abort_rebase(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::abort_rebase(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_is_in_merge_state(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<bool, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::is_in_merge_state(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_merge_head(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Option<String>, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    GitEngine::get_merge_head(&repo_path).map_err(|e| e.to_string())
}

// ── Pilier 3 — Git Profiles ───────────────────────────────
use crate::git::{GitProfile, get_profiles, save_profile, delete_profile, apply_profile};

#[tauri::command]
pub async fn cmd_get_profiles() -> Result<Vec<GitProfile>, String> {
    get_profiles().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_save_profile(profile: GitProfile) -> Result<(), String> {
    save_profile(profile).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_delete_profile(id: String) -> Result<(), String> {
    delete_profile(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_apply_profile(state: tauri::State<'_, crate::AppState>, repo_id: String, profile_id: String) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    apply_profile(&repo_path, &profile_id).map_err(|e| e.to_string())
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
    WorkspaceEngine::create(name).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_list_workspaces() -> Result<Vec<Workspace>, String> {
    WorkspaceEngine::list().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_workspace(id: String) -> Result<Workspace, String> {
    WorkspaceEngine::get(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_rename_workspace(id: String, new_name: String) -> Result<(), String> {
    WorkspaceEngine::rename(&id, new_name).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_delete_workspace(id: String) -> Result<(), String> {
    WorkspaceEngine::delete(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_add_repo_to_workspace(workspace_id: String, repo_path: String) -> Result<(), String> {
    WorkspaceEngine::add_repo(&workspace_id, repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_remove_repo_from_workspace(workspace_id: String, repo_path: String) -> Result<(), String> {
    WorkspaceEngine::remove_repo(&workspace_id, &repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_aggregated_commits(workspace_id: String, limit: usize) -> Result<Vec<AggregatedCommit>, String> {
    WorkspaceEngine::aggregated_commits(&workspace_id, limit).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_workspace_stats(workspace_id: String) -> Result<WorkspaceStats, String> {
    WorkspaceEngine::stats(&workspace_id).map_err(|e| e.to_string())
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
    save_config(&cfg).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_ai_settings() -> Result<AISettingsInfo, String> {
    let cfg = load_config().unwrap_or(AIConfigFile {
        provider: AIProvider::OpenRouter,
        model: "openai/gpt-4o-mini".to_string(),
        base_url: None,
        template: "conventional".to_string(),
    });
    let has_key = get_key(&cfg.provider)?.is_some();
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
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    ai_cache::check_rate_limit()?;

    let diff = GitEngine::get_staged_diff(&repo_path).map_err(|e| e.to_string())?;
    if diff.trim().is_empty() {
        return Err("No staged changes — stage some files first".to_string());
    }

    let cache_key = format!("commit:{}:{}", template, &diff[..diff.len().min(500)]);
    if let Some(cached) = ai_cache::get(&cache_key) {
        return Ok(cached);
    }

    let cfg = load_config().ok_or("AI not configured — open Settings · AI first")?;
    let api_key = get_key(&cfg.provider)?.ok_or("No API key saved — open Settings · AI")?;

    let engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    let recent: Vec<String> = engine
        .walk_commits(5)
        .unwrap_or_default()
        .into_iter()
        .map(|c| c.message_short)
        .collect();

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
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    ai_cache::check_rate_limit()?;

    let cache_key = format!("pr:{}:{}", base_sha, head_sha);
    if let Some(cached) = ai_cache::get(&cache_key) {
        return Ok(cached);
    }

    let commits = GitEngine::walk_commits_range(&repo_path, &base_sha, &head_sha)
        .map_err(|e| e.to_string())?;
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

    let cfg = load_config().ok_or("AI not configured")?;
    let api_key = get_key(&cfg.provider)?.ok_or("No API key saved")?;

    let (system, user) = pr_summary_prompt(&messages, &diff_combined);
    let client = AIClient::new(&cfg, api_key);
    let result = client.complete(&system, &user, 600).await
        .map_err(|e| format!("AI failed: {e}"))?;

    ai_cache::set(&cache_key, result.clone());
    Ok(result)
}

#[tauri::command]
pub async fn cmd_generate_changelog(state: tauri::State<'_, crate::AppState>, repo_id: String, base_sha: String, head_sha: String) -> Result<String, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    ai_cache::check_rate_limit()?;

    let cache_key = format!("changelog:{}:{}", base_sha, head_sha);
    if let Some(cached) = ai_cache::get(&cache_key) {
        return Ok(cached);
    }

    let commits = GitEngine::walk_commits_range(&repo_path, &base_sha, &head_sha)
        .map_err(|e| e.to_string())?;
    if commits.is_empty() {
        return Err("No commits in range".to_string());
    }

    let messages: Vec<String> = commits.iter().map(|c| c.message.clone()).collect();
    let cfg = load_config().ok_or("AI not configured")?;
    let api_key = get_key(&cfg.provider)?.ok_or("No API key saved")?;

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
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    RebaseEngine::prepare_rebase(&repo_path, onto_ref)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_generate_rebase_preview(plan: RebasePlan) -> Result<RebasePreview, String> {
    Ok(RebaseEngine::generate_preview(&plan))
}

#[tauri::command]
pub async fn cmd_apply_rebase(state: tauri::State<'_, crate::AppState>, repo_id: String, plan: RebasePlan) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    RebaseEngine::apply_rebase(&repo_path, &plan)
        .map_err(|e| e.to_string())
}

// ── Phase 3 — Blame & Bisect ──────────────────────────────────────────────────

use std::collections::HashMap;
use crate::git::blame::BlameLine;
use crate::git::bisect::BisectStatus;

#[tauri::command]
pub async fn cmd_get_blame(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    file_path: String,
    sha: Option<String>,
) -> Result<HashMap<usize, BlameLine>, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    crate::git::blame::get_blame(&repo_path, &file_path, sha.as_deref())
}

#[tauri::command]
pub async fn cmd_start_bisect(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    bad_sha: String,
    good_sha: String,
) -> Result<BisectStatus, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    crate::git::bisect::start_bisect(&repo_path, &bad_sha, &good_sha)
}

#[tauri::command]
pub async fn cmd_bisect_good(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<BisectStatus, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    crate::git::bisect::bisect_good(&repo_path)
}

#[tauri::command]
pub async fn cmd_bisect_bad(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<BisectStatus, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    crate::git::bisect::bisect_bad(&repo_path)
}

#[tauri::command]
pub async fn cmd_abort_bisect(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<(), String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    crate::git::bisect::abort_bisect(&repo_path)
}

#[tauri::command]
pub async fn cmd_semantic_search(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    query: String,
) -> Result<Vec<crate::ai::embeddings::SemanticSearchResult>, String> {
    let repo_path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };

    let engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    let commits = engine
        .walk_commits(300)
        .unwrap_or_default()
        .into_iter()
        .map(|c| (c.sha, c.message_short, c.author, c.date))
        .collect::<Vec<_>>();

    let results = crate::ai::embeddings::semantic_search(&query, &commits);
    Ok(results)
}

#[tauri::command]
pub async fn cmd_test_ai_connection(provider: String, model: String) -> Result<String, String> {
    let p = AIProvider::from_str(&provider)?;
    let api_key = get_key(&p)?.ok_or("No API key stored for this provider")?;
    let cfg = crate::ai::config::AIConfigFile {
        provider: p,
        model: model.clone(),
        base_url: None,
        template: "conventional".to_string(),
    };
    let client = AIClient::new(&cfg, api_key);
    // Minimal prompt to verify connectivity
    client.complete("You are a test.", "Reply with OK.", 5).await.map_err(|e| e.to_string())?;
    Ok(format!("Connected · {}", model))
}

#[tauri::command]
pub async fn cmd_clone(
    state: tauri::State<'_, crate::AppState>,
    url: String,
    dest: Option<String>,
) -> Result<crate::repo_manager::ManagedRepo, String> {
    // Derive destination from repo name in URL if not supplied
    let dest_path = dest.unwrap_or_else(|| {
        url.trim_end_matches('/')
            .rsplit('/')
            .next()
            .unwrap_or("repo")
            .trim_end_matches(".git")
            .to_string()
    });
    git2::Repository::clone(&url, &dest_path).map_err(|e| e.to_string())?;
    let manager = state.repo_manager.lock().unwrap();
    manager.open_repo(dest_path)
}
