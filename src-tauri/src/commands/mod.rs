use crate::git::{layout_dag, GitEngine, *};

const DEFAULT_MAX_COMMITS: usize = 10_000;

#[tauri::command]
pub async fn cmd_open_repo(path: String) -> Result<RepoInfo, String> {
    let engine = GitEngine::open_repo(&path).map_err(|e| e.to_string())?;
    engine.get_repo_info().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_list_commits(repo_path: String, max_count: Option<u32>) -> Result<Vec<CommitInfo>, String> {
    let limit = max_count.map(|n| n as usize).unwrap_or(DEFAULT_MAX_COMMITS);
    let engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    engine.walk_commits(limit).map_err(|e| e.to_string())
}

/// Returns commits + pre-computed DAG layout in one round-trip.
#[tauri::command]
pub async fn cmd_get_commit_graph(repo_path: String, max_count: Option<u32>) -> Result<CommitGraph, String> {
    let limit = max_count.map(|n| n as usize).unwrap_or(DEFAULT_MAX_COMMITS);
    let engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    let commits = engine.walk_commits(limit).map_err(|e| e.to_string())?;
    let layout = layout_dag(&commits);
    Ok(CommitGraph { commits, layout })
}

#[tauri::command]
pub async fn cmd_list_branches(repo_path: String) -> Result<Vec<BranchInfo>, String> {
    let engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    engine.list_branches().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_list_tags(repo_path: String) -> Result<Vec<TagInfo>, String> {
    let engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    engine.list_tags().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_list_stashes(repo_path: String) -> Result<Vec<StashInfo>, String> {
    let mut engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    engine.list_stashes().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_commit_details(repo_path: String, sha: String) -> Result<CommitDetailsInfo, String> {
    let engine = GitEngine::open_repo(&repo_path).map_err(|e| e.to_string())?;
    engine.get_commit_details(&sha).map_err(|e| e.to_string())
}

// ── Pilier 2 ──────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_get_status(repo_path: String) -> Result<StatusInfo, String> {
    GitEngine::get_status(&repo_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stage_file(repo_path: String, path: String) -> Result<(), String> {
    GitEngine::stage_file(&repo_path, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_unstage_file(repo_path: String, path: String) -> Result<(), String> {
    GitEngine::unstage_file(&repo_path, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_discard_changes(repo_path: String, path: String) -> Result<(), String> {
    GitEngine::discard_changes(&repo_path, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stage_hunk(repo_path: String, path: String, hunk_idx: usize) -> Result<(), String> {
    GitEngine::stage_hunk(&repo_path, &path, hunk_idx).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stage_lines(repo_path: String, path: String, line_ranges: Vec<(usize, usize)>) -> Result<(), String> {
    GitEngine::stage_lines(&repo_path, &path, line_ranges).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_create_commit(repo_path: String, message: String, amend: bool, sign: bool) -> Result<String, String> {
    GitEngine::create_commit(&repo_path, &message, amend, sign).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_fetch(repo_path: String, remote: Option<String>) -> Result<(), String> {
    GitEngine::fetch(&repo_path, remote.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_pull(repo_path: String, remote: Option<String>, rebase: bool) -> Result<(), String> {
    GitEngine::pull(&repo_path, remote.as_deref(), rebase).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_push(repo_path: String, remote: Option<String>, branch: Option<String>, force: bool) -> Result<(), String> {
    GitEngine::push(&repo_path, remote.as_deref(), branch.as_deref(), force).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_create_branch(repo_path: String, name: String, from_sha: Option<String>) -> Result<(), String> {
    GitEngine::create_branch(&repo_path, &name, from_sha.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_delete_branch(repo_path: String, name: String, force: bool) -> Result<(), String> {
    GitEngine::delete_branch(&repo_path, &name, force).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_rename_branch(repo_path: String, old_name: String, new_name: String) -> Result<(), String> {
    GitEngine::rename_branch(&repo_path, &old_name, &new_name).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_checkout(repo_path: String, ref_name: String) -> Result<(), String> {
    GitEngine::checkout(&repo_path, &ref_name).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_merge(repo_path: String, from_branch: String, commit_message: Option<String>) -> Result<MergeResult, String> {
    GitEngine::merge(&repo_path, &from_branch, commit_message.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_rebase(repo_path: String, onto_branch: String) -> Result<RebaseResult, String> {
    GitEngine::rebase(&repo_path, &onto_branch).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_cherry_pick(repo_path: String, commit_sha: String) -> Result<(), String> {
    GitEngine::cherry_pick(&repo_path, &commit_sha).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_revert(repo_path: String, commit_sha: String) -> Result<String, String> {
    GitEngine::revert(&repo_path, &commit_sha).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_reset(repo_path: String, to_sha: String, mode: String) -> Result<(), String> {
    let reset_mode = match mode.as_str() {
        "soft" => ResetMode::Soft,
        "hard" => ResetMode::Hard,
        _ => ResetMode::Mixed,
    };
    GitEngine::reset(&repo_path, &to_sha, reset_mode).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stash_create(repo_path: String, message: Option<String>, include_untracked: bool) -> Result<(), String> {
    GitEngine::stash_create(&repo_path, message.as_deref(), include_untracked).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stash_apply(repo_path: String, index: usize) -> Result<(), String> {
    GitEngine::stash_apply(&repo_path, index).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stash_pop(repo_path: String, index: usize) -> Result<(), String> {
    GitEngine::stash_pop(&repo_path, index).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_stash_drop(repo_path: String, index: usize) -> Result<(), String> {
    GitEngine::stash_drop(&repo_path, index).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_create_tag(repo_path: String, name: String, sha: String, message: Option<String>) -> Result<(), String> {
    GitEngine::create_tag(&repo_path, &name, &sha, message.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_delete_tag(repo_path: String, name: String) -> Result<(), String> {
    GitEngine::delete_tag(&repo_path, &name).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_push_tags(repo_path: String, remote: String) -> Result<(), String> {
    GitEngine::push_tags(&repo_path, &remote).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_diff(repo_path: String, from_sha: String, to_sha: String, path: Option<String>) -> Result<String, String> {
    GitEngine::get_diff(&repo_path, &from_sha, &to_sha, path.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_file_at_commit(repo_path: String, sha: String, path: String) -> Result<String, String> {
    GitEngine::get_file_at_commit(&repo_path, &sha, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_get_reflog(repo_path: String, limit: usize) -> Result<Vec<ReflogEntry>, String> {
    GitEngine::get_reflog(&repo_path, limit).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cmd_undo_last_operation(repo_path: String) -> Result<(), String> {
    GitEngine::undo_last_operation(&repo_path).map_err(|e| e.to_string())
}
