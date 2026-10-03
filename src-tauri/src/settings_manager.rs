use crate::settings::Settings;
use std::path::{Path, PathBuf};

pub struct SettingsManager;

/// Single app config directory shared by settings, profiles, workspaces, AI config and
/// the open-repos list (`%APPDATA%\gitsu` on Windows, `~/.config/gitsu` on Linux).
pub fn config_dir() -> Result<PathBuf, String> {
    let dir = dirs::config_dir()
        .ok_or_else(|| "No config directory found".to_string())?
        .join("gitsu");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Cannot create config directory {}: {}", dir.display(), e))?;
    Ok(dir)
}

pub fn config_file(name: &str) -> Result<PathBuf, String> {
    Ok(config_dir()?.join(name))
}

/// Writes through a temp file + rename so a crash mid-write never leaves truncated JSON.
pub fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, content).map_err(|e| format!("Cannot write {}: {}", tmp.display(), e))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Cannot write {}: {}", path.display(), e)
    })
}

/// Moves files written by older versions under `~/.gitsu` into the app config dir.
/// Never overwrites anything that already exists at the new location.
pub fn migrate_legacy_config() {
    let Some(home) = dirs::home_dir() else { return };
    let Ok(new_dir) = config_dir() else { return };
    migrate_dir(&home.join(".gitsu"), &new_dir);
}

fn migrate_dir(old_dir: &Path, new_dir: &Path) {
    if !old_dir.is_dir() || old_dir == new_dir {
        return;
    }
    for name in ["profiles.json", "ai_config.json"] {
        move_if_absent(&old_dir.join(name), &new_dir.join(name));
    }
    let old_ws = old_dir.join("workspaces");
    if let Ok(entries) = std::fs::read_dir(&old_ws) {
        let new_ws = new_dir.join("workspaces");
        let _ = std::fs::create_dir_all(&new_ws);
        for entry in entries.flatten() {
            let src = entry.path();
            if let Some(file_name) = src.file_name() {
                move_if_absent(&src, &new_ws.join(file_name));
            }
        }
    }
}

fn move_if_absent(src: &Path, dst: &Path) {
    if !src.is_file() || dst.exists() {
        return;
    }
    if std::fs::rename(src, dst).is_err() && std::fs::copy(src, dst).is_ok() {
        let _ = std::fs::remove_file(src);
    }
}

impl SettingsManager {
    fn settings_path() -> Result<PathBuf, String> {
        config_file("settings.json")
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
        let path = Self::settings_path()?;
        let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
        write_atomic(&path, &json)
    }

    pub fn reset() -> Result<(), String> {
        let path = Self::settings_path()?;
        if path.exists() {
            std::fs::remove_file(path).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_legacy_files_without_overwriting() {
        let old = tempfile::tempdir().unwrap();
        let new = tempfile::tempdir().unwrap();
        std::fs::write(old.path().join("profiles.json"), "[1]").unwrap();
        std::fs::write(old.path().join("ai_config.json"), "{}").unwrap();
        std::fs::write(new.path().join("ai_config.json"), "keep").unwrap();
        std::fs::create_dir_all(old.path().join("workspaces")).unwrap();
        std::fs::write(old.path().join("workspaces").join("a.json"), "ws").unwrap();

        migrate_dir(old.path(), new.path());

        assert_eq!(std::fs::read_to_string(new.path().join("profiles.json")).unwrap(), "[1]");
        assert_eq!(std::fs::read_to_string(new.path().join("ai_config.json")).unwrap(), "keep");
        assert_eq!(
            std::fs::read_to_string(new.path().join("workspaces").join("a.json")).unwrap(),
            "ws"
        );
        assert!(!old.path().join("profiles.json").exists());
    }

    #[test]
    fn write_atomic_replaces_content() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("x.json");
        write_atomic(&p, "one").unwrap();
        write_atomic(&p, "two").unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "two");
    }
}
