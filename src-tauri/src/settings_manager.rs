use crate::settings::Settings;
use std::path::PathBuf;

pub struct SettingsManager;

impl SettingsManager {
    fn settings_path() -> Result<PathBuf, String> {
        let dir = dirs::config_dir()
            .ok_or_else(|| "No config directory found".to_string())?
            .join("gitsu");
        Ok(dir.join("settings.json"))
    }

    fn ensure_settings_dir() -> Result<PathBuf, String> {
        let dir = dirs::config_dir()
            .ok_or_else(|| "No config directory found".to_string())?
            .join("gitsu");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Ok(dir.join("settings.json"))
    }

    pub fn load() -> Result<Settings, String> {
        let path = Self::settings_path()?;
        if !path.exists() {
            return Ok(Settings::default());
        }
        let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        serde_json::from_str(&content).map_err(|e| format!("Invalid settings: {}", e))
    }

    pub fn save(settings: &Settings) -> Result<(), String> {
        let path = Self::ensure_settings_dir()?;
        let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
        std::fs::write(path, json).map_err(|e| e.to_string())
    }

    pub fn reset() -> Result<(), String> {
        let path = Self::settings_path()?;
        if path.exists() {
            std::fs::remove_file(path).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}
