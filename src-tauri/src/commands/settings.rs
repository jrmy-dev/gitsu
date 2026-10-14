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

/// Interface zoom (Settings › Appearance), applied to the webview so every size scales alike.
#[tauri::command]
pub async fn cmd_set_ui_scale(window: tauri::WebviewWindow, percent: u32) -> Result<(), String> {
    if !(50..=200).contains(&percent) {
        return Err(format!("Unsupported interface scale {}%", percent));
    }
    window.set_zoom(f64::from(percent) / 100.0).map_err(|e| e.to_string())
}
