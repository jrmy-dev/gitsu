use crate::settings::Settings;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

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

static FILE_LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();

/// Process-wide lock for one config file. Hold it across a read-modify-write cycle and save
/// with `write_atomic_locked`, so concurrent commands never drop each other's changes.
pub fn file_lock(path: &Path) -> Arc<Mutex<()>> {
    let locks = FILE_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    crate::util::lock(locks).entry(path.to_path_buf()).or_default().clone()
}

/// Writes through a temp file + rename so a crash mid-write never leaves truncated JSON.
pub fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
    let lock = file_lock(path);
    let _guard = crate::util::lock(&lock);
    write_atomic_locked(path, content)
}

/// `write_atomic` for callers already holding `file_lock(path)` (std mutexes are not reentrant).
pub fn write_atomic_locked(path: &Path, content: &str) -> Result<(), String> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    // Unique name: two writers never share (and truncate) the same temp file.
    let file_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = path.with_file_name(format!("{}.{}.tmp", file_name, uuid::Uuid::new_v4().simple()));
    let result = (|| -> std::io::Result<()> {
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        file.write_all(content.as_bytes())?;
        // Data must be on disk before the rename publishes it, or a power loss can leave an empty file.
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, path)
    })();
    result.map_err(|e| {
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
        // No temp files left behind.
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn concurrent_writers_never_corrupt_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("x.json");
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let p = p.clone();
                std::thread::spawn(move || {
                    for _ in 0..20 {
                        write_atomic(&p, &format!("{{\"writer\":{}}}", i)).unwrap();
                    }
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
        assert!(v["writer"].is_u64());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn file_lock_serializes_read_modify_write() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("counter.json");
        write_atomic(&p, "0").unwrap();
        let handles: Vec<_> = (0..8)
            .map(|_| {
                let p = p.clone();
                std::thread::spawn(move || {
                    for _ in 0..10 {
                        let lock = file_lock(&p);
                        let _g = crate::util::lock(&lock);
                        let n: u32 = std::fs::read_to_string(&p).unwrap().parse().unwrap();
                        write_atomic_locked(&p, &(n + 1).to_string()).unwrap();
                    }
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "80");
    }
}
