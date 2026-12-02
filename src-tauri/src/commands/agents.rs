use super::{blocking, blocking_write, repo_path_of, write_lock};
use crate::agents::{cli, hooks, integrations, status, worktrees};

#[tauri::command]
pub async fn cmd_detect_agents() -> Result<Vec<cli::AgentCli>, String> {
    blocking(|| Ok(cli::detect())).await
}

#[tauri::command]
pub async fn cmd_agent_worktree_cards(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<worktrees::WorktreeCard>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || worktrees::cards(&repo_path)).await
}

/// Creates `branch` from `base` in a new worktree (default folder next to the repository).
#[tauri::command]
pub async fn cmd_create_agent_worktree(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    branch: String,
    base: String,
    path: Option<String>,
) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || worktrees::create(&repo_path, &branch, &base, path.as_deref())).await
}

#[tauri::command]
pub async fn cmd_get_agent_setup(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<String>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || Ok(worktrees::get_setup_at(&worktrees::setup_file()?, &repo_path))).await
}

#[tauri::command]
pub async fn cmd_set_agent_setup(state: tauri::State<'_, crate::AppState>, repo_id: String, commands: Vec<String>) -> Result<Vec<String>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || worktrees::set_setup_at(&worktrees::setup_file()?, &repo_path, &commands)).await
}

#[tauri::command]
pub async fn cmd_claude_hooks_state() -> Result<hooks::HooksState, String> {
    blocking(|| Ok(hooks::state_at(&hooks::claude_settings_path()?))).await
}

/// Adds Gitsu's status hooks to the Claude Code user settings (backup first, other hooks kept).
#[tauri::command]
pub async fn cmd_install_claude_hooks() -> Result<hooks::HooksState, String> {
    blocking(|| {
        let command = hooks::prepare_reporter()?;
        hooks::install_at(&hooks::claude_settings_path()?, &command)
    })
    .await
}

#[tauri::command]
pub async fn cmd_uninstall_claude_hooks() -> Result<hooks::HooksState, String> {
    blocking(|| hooks::uninstall_at(&hooks::claude_settings_path()?)).await
}

#[tauri::command]
pub async fn cmd_agent_statuses() -> Result<Vec<status::AgentState>, String> {
    Ok(status::current())
}

/// Live-status integration of every agent but Claude Code: installed or not, or why it is unavailable.
#[tauri::command]
pub async fn cmd_agent_integrations() -> Result<Vec<integrations::IntegrationState>, String> {
    blocking(|| Ok(integrations::states())).await
}

#[tauri::command]
pub async fn cmd_install_agent_integration(agent: String) -> Result<integrations::IntegrationState, String> {
    blocking(move || integrations::install(&agent)).await
}

#[tauri::command]
pub async fn cmd_uninstall_agent_integration(agent: String) -> Result<integrations::IntegrationState, String> {
    blocking(move || integrations::uninstall(&agent)).await
}
