//! Commit graph: paged history from the visible refs, full-history search, author list,
//! diff stats of visible rows and the other worktrees' uncommitted changes.
use std::time::Duration;

use super::repo::{blocking, repo_path_of};
use crate::error::user_error;
use crate::git::graph::{
    AuthorCount, CommitPage, CommitStatsEntry, GraphFilter, Located, SearchPage, SearchQuery, WorktreeWip,
};
use crate::AppState;

/// Most commits returned by one stats request (the visible rows).
const MAX_STATS_BATCH: usize = 500;

#[tauri::command]
pub async fn cmd_graph_commits(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    filter: Option<GraphFilter>,
    skip: usize,
    limit: Option<usize>,
    known_walk: Option<String>,
) -> Result<CommitPage, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        crate::git::graph::graph_page_since(&repo_path, &filter.unwrap_or_default(), skip, limit, known_walk.as_deref())
            .map_err(user_error)
    })
    .await
}

/// Position of a commit or ref in the graph walk, to load the rows up to it.
#[tauri::command]
pub async fn cmd_graph_locate(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    filter: Option<GraphFilter>,
    rev: String,
) -> Result<Option<Located>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::graph::locate(&repo_path, &filter.unwrap_or_default(), &rev).map_err(user_error)).await
}

/// One slice of a full-history search: at most `max_hits` matches or `budget_ms` of work,
/// continued by calling again with `from = next` until `done`.
#[tauri::command]
pub async fn cmd_graph_search(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    filter: Option<GraphFilter>,
    query: SearchQuery,
    from: usize,
    max_hits: Option<usize>,
    budget_ms: Option<u64>,
) -> Result<SearchPage, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let max_hits = max_hits.unwrap_or(500).clamp(1, 5_000);
    let budget = Duration::from_millis(budget_ms.unwrap_or(200).clamp(10, 2_000));
    blocking(move || {
        crate::git::graph::search(&repo_path, &filter.unwrap_or_default(), &query, from, max_hits, budget)
            .map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_graph_authors(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    filter: Option<GraphFilter>,
) -> Result<Vec<AuthorCount>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::graph::authors(&repo_path, &filter.unwrap_or_default()).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_commit_stats(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    shas: Vec<String>,
) -> Result<Vec<CommitStatsEntry>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let shas: Vec<String> = shas.into_iter().take(MAX_STATS_BATCH).collect();
    blocking(move || crate::git::graph::commit_stats(&repo_path, &shas).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_worktree_wips(state: tauri::State<'_, AppState>, repo_id: String) -> Result<Vec<WorktreeWip>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::graph::worktree_wips(&repo_path)).await
}
