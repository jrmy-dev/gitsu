//! External tools: detection, editor, terminal, file manager, diff and merge tools.
use super::repo::{blocking, repo_path_of};
use crate::settings_manager::SettingsManager;
use crate::tools::{self, run, DetectedTools};
use crate::AppState;
use tauri::Emitter;

/// Emitted when a diff or merge tool started by Gitsu exits (`run::ToolExit`).
pub const TOOL_EXIT_EVENT: &str = "external-tool-exit";

fn settings() -> crate::settings::Settings {
    SettingsManager::load().unwrap_or_default()
}

#[tauri::command]
pub async fn cmd_detect_tools() -> Result<DetectedTools, String> {
    blocking(|| Ok(tools::detect_all())).await
}

/// Opens the repository, or `path` (relative) at `line`, in `editor` or the configured editor.
#[tauri::command]
pub async fn cmd_open_in_editor(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    path: Option<String>,
    line: Option<u32>,
    editor: Option<String>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || run::open_in_editor(&settings(), &repo_path, path.as_deref(), line, editor.as_deref())).await
}

/// Opens the configured terminal in the repository or one of its folders.
#[tauri::command]
pub async fn cmd_open_terminal(state: tauri::State<'_, AppState>, repo_id: String, path: Option<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || run::open_terminal(&settings(), &repo_path, path.as_deref())).await
}

/// Shows the repository, or `path` in it, in the system file manager.
#[tauri::command]
pub async fn cmd_reveal_in_file_manager(state: tauri::State<'_, AppState>, repo_id: String, path: Option<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let target = match path {
            Some(p) => run::absolute(&repo_path, &crate::git::engine::validate_workdir_path(&p).map_err(|e| e.to_string())?),
            None => repo_path,
        };
        run::reveal(std::path::Path::new(&target))
    })
    .await
}

/// Opens `path` in the diff tool: `side` "unstaged" / "staged" for the working tree, or `sha`
/// for a commit's change. Returns at once with a run id; `external-tool-exit` reports the end.
#[tauri::command]
pub async fn cmd_open_diff_tool(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    repo_id: String,
    path: String,
    side: Option<String>,
    sha: Option<String>,
) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let source = match (sha, side.as_deref()) {
        (Some(sha), _) => run::DiffSource::Commit(sha),
        (None, Some("staged")) => run::DiffSource::Staged,
        _ => run::DiffSource::Unstaged,
    };
    blocking(move || {
        let prepared = run::prepare_diff(&settings(), &repo_path, &path, &source)?;
        run::start(prepared, "diff", repo_path, path, Box::new(move |exit| { let _ = app.emit(TOOL_EXIT_EVENT, exit); }))
    })
    .await
}

/// Opens conflicted `path` in the merge tool; `external-tool-exit` reports whether it is still
/// conflicted and still has conflict markers.
#[tauri::command]
pub async fn cmd_open_merge_tool(app: tauri::AppHandle, state: tauri::State<'_, AppState>, repo_id: String, path: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let prepared = run::prepare_merge(&settings(), &repo_path, &path)?;
        run::start(prepared, "merge", repo_path, path, Box::new(move |exit| { let _ = app.emit(TOOL_EXIT_EVENT, exit); }))
    })
    .await
}
