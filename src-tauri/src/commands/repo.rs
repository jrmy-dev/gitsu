use crate::AppState;
use crate::repo_manager::ManagedRepo;
use crate::git::GitEngine;

#[tauri::command]
pub async fn cmd_register_repo(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<ManagedRepo, String> {
    let manager = state.repo_manager.lock().unwrap();
    manager.open_repo(path)
}

#[tauri::command]
pub async fn cmd_close_repo(
    state: tauri::State<'_, AppState>,
    repo_id: String,
) -> Result<(), String> {
    let manager = state.repo_manager.lock().unwrap();
    manager.close_repo(&repo_id)
}

#[tauri::command]
pub async fn cmd_list_open_repos(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ManagedRepo>, String> {
    let manager = state.repo_manager.lock().unwrap();
    Ok(manager.list_repos())
}

#[tauri::command]
pub async fn cmd_get_active_repo(
    state: tauri::State<'_, AppState>,
) -> Result<ManagedRepo, String> {
    let manager = state.repo_manager.lock().unwrap();
    manager.get_active_repo()
}

#[tauri::command]
pub async fn cmd_set_active_repo(
    state: tauri::State<'_, AppState>,
    repo_id: String,
) -> Result<(), String> {
    let manager = state.repo_manager.lock().unwrap();
    manager.set_active_repo(&repo_id)
}

#[tauri::command]
pub async fn cmd_refresh_repo_status(
    state: tauri::State<'_, AppState>,
    repo_id: String,
) -> Result<ManagedRepo, String> {
    let manager = state.repo_manager.lock().unwrap();
    manager.refresh_repo_status(&repo_id)
}

#[tauri::command]
pub async fn cmd_get_repo_info_by_id(
    state: tauri::State<'_, AppState>,
    repo_id: String,
) -> Result<crate::git::RepoInfo, String> {
    let path = {
        let manager = state.repo_manager.lock().unwrap();
        manager.get_repo(&repo_id)?.path.clone()
    };
    let engine = GitEngine::open_repo(&path).map_err(|e| e.to_string())?;
    engine.get_repo_info().map_err(|e| e.to_string())
}
