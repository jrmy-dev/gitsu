//! File history, whole-file blame, file content (any revision, any encoding), image bytes
//! and the editor's save.
use super::repo::{blocking, repo_path_of};
use super::{blocking_write, write_lock};
use crate::error::user_error;
use crate::git::blame::FileBlame;
use crate::git::file_content::{FileBytes, FileContent, FileStamp};
use crate::git::history::FileHistoryEntry;
use crate::AppState;

/// Most commits returned by one history page.
const MAX_HISTORY_PAGE: usize = 500;

#[tauri::command]
pub async fn cmd_file_history(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    path: String,
    skip: usize,
    limit: usize,
) -> Result<Vec<FileHistoryEntry>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        crate::git::history::file_history(&repo_path, &path, skip, limit.min(MAX_HISTORY_PAGE)).map_err(user_error)
    })
    .await
}

/// Blame of a whole file in the working tree (`rev` None / "WORKTREE") or at a commit,
/// decoded with `encoding` like the file view.
#[tauri::command]
pub async fn cmd_get_file_blame(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    path: String,
    rev: Option<String>,
    encoding: Option<String>,
) -> Result<FileBlame, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::blame::file_blame(&repo_path, &path, rev.as_deref(), encoding.as_deref())).await
}

/// Text of `path` at `rev` ("WORKTREE", "INDEX" or a commit), decoded with `encoding`.
#[tauri::command]
pub async fn cmd_read_file(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    rev: String,
    path: String,
    encoding: Option<String>,
) -> Result<FileContent, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        crate::git::file_content::read_file(&repo_path, &rev, &path, encoding.as_deref()).map_err(user_error)
    })
    .await
}

/// Raw bytes (base64, capped) of `path` at `rev`, for image previews.
#[tauri::command]
pub async fn cmd_read_file_bytes(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    rev: String,
    path: String,
) -> Result<FileBytes, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::file_content::read_file_bytes(&repo_path, &rev, &path).map_err(user_error)).await
}

/// Saves the editor's text. `expected` is the stamp read when the file was opened: the
/// write is refused if the file changed since (pass None to overwrite anyway).
#[tauri::command]
pub async fn cmd_write_worktree_file(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    path: String,
    content: String,
    encoding: Option<String>,
    bom: Option<bool>,
    expected: Option<FileStamp>,
) -> Result<FileStamp, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        crate::git::file_content::write_worktree_file(
            &repo_path,
            &path,
            &content,
            encoding.as_deref(),
            bom.unwrap_or(false),
            expected,
        )
        .map_err(user_error)
    })
    .await
}
