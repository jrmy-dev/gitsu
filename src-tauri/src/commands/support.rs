//! Support tools: the application log, the repository commit template editor and the allowed
//! signers helper.

use super::repo::{blocking, repo_path_of};
use super::{blocking_write, write_lock};
use crate::error::user_error;
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct LogView {
    pub path: String,
    pub lines: Vec<String>,
}

/// The last `lines` (default 500, at most 5000) lines of Gitsu's log file.
#[tauri::command]
pub async fn cmd_read_logs(lines: Option<usize>) -> Result<LogView, String> {
    blocking(move || {
        let path = crate::applog::log_path()?;
        let lines = crate::applog::tail(&path, lines.unwrap_or(500).clamp(1, 5000))?;
        Ok(LogView { path: path.to_string_lossy().into_owned(), lines })
    })
    .await
}

#[tauri::command]
pub async fn cmd_open_logs_folder() -> Result<(), String> {
    blocking(move || {
        let dir = crate::applog::log_dir()?;
        std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create {}: {}", dir.display(), e))?;
        crate::library::reveal(&dir.to_string_lossy())
    })
    .await
}

#[tauri::command]
pub async fn cmd_read_commit_template_file(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<crate::git::commit_meta::TemplateFile, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let custom = crate::repo_prefs::load(&repo_path).commit_template;
        crate::git::commit_meta::read_template_file(&repo_path, custom.as_deref()).map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_write_commit_template_file(state: tauri::State<'_, crate::AppState>, repo_id: String, content: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        let custom = crate::repo_prefs::load(&repo_path).commit_template;
        crate::git::commit_meta::write_template_file(&repo_path, custom.as_deref(), &content).map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_allowed_signers_info() -> Result<crate::git::signers::SignersInfo, String> {
    blocking(crate::git::signers::info).await
}

#[tauri::command]
pub async fn cmd_add_allowed_signer(email: String, public_key: String) -> Result<crate::git::signers::AddedSigner, String> {
    blocking(move || crate::git::signers::add_signer(&email, &public_key)).await
}
