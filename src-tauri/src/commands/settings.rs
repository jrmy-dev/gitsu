use crate::settings::Settings;
use crate::settings_manager::SettingsManager;

#[tauri::command]
pub async fn cmd_get_settings() -> Result<Settings, String> {
    SettingsManager::load()
}

#[tauri::command]
pub async fn cmd_save_settings(settings: Settings) -> Result<(), String> {
    SettingsManager::save(&settings)
}

#[tauri::command]
pub async fn cmd_reset_settings() -> Result<(), String> {
    SettingsManager::reset()
}
