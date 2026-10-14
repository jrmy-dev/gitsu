use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use super::types::*;
use crate::git::{GitEngine, GitResult, GitError};

static COUNTER: AtomicU64 = AtomicU64::new(0);

const REPO_COLORS: &[&str] = &[
    "var(--br-0)", "var(--br-1)", "var(--br-2)",
    "var(--br-3)", "var(--br-4)", "var(--br-5)",
];

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

fn new_id() -> String {
    let secs = now();
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    format!("{:x}{:04x}", secs, n)
}

fn workspaces_dir() -> GitResult<std::path::PathBuf> {
    let dir = crate::settings_manager::config_file("workspaces").map_err(GitError::Git)?;
    std::fs::create_dir_all(&dir).map_err(GitError::Io)?;
    Ok(dir)
}

fn workspace_path(id: &str) -> GitResult<std::path::PathBuf> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(GitError::Git(format!("Invalid workspace id '{}'", id)));
    }
    Ok(workspaces_dir()?.join(format!("{}.json", id)))
}

fn save(ws: &Workspace) -> GitResult<()> {
    let json = serde_json::to_string_pretty(ws).map_err(|e| GitError::Git(e.to_string()))?;
    crate::settings_manager::write_atomic(&workspace_path(&ws.id)?, &json).map_err(GitError::Git)
}

fn load_all() -> GitResult<Vec<Workspace>> {
    let dir = workspaces_dir()?;
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(GitError::Io)? {
        let path = entry.map_err(GitError::Io)?.path();
        if path.extension().is_some_and(|e| e == "json") {
            if let Ok(content) = std::fs::read_to_string(&path) {
                if let Ok(ws) = serde_json::from_str::<Workspace>(&content) {
                    out.push(ws);
                }
            }
        }
    }
    out.sort_by_key(|w| w.created_at);
    Ok(out)
}

#[cfg(test)]
fn load_one(id: &str) -> GitResult<Workspace> {
    read_workspace(&workspace_path(id)?, id)
}

fn read_workspace(path: &std::path::Path, id: &str) -> GitResult<Workspace> {
    let content = std::fs::read_to_string(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => GitError::Git(format!("Workspace '{}' not found", id)),
        _ => GitError::Io(e),
    })?;
    serde_json::from_str(&content).map_err(|e| GitError::Git(e.to_string()))
}

/// Read-modify-write of one workspace under its file lock, so concurrent edits (two repos
/// added at once) never overwrite each other. `updated_at` is bumped on success.
fn update(id: &str, f: impl FnOnce(&mut Workspace) -> GitResult<()>) -> GitResult<()> {
    let path = workspace_path(id)?;
    let lock = crate::settings_manager::file_lock(&path);
    let _guard = crate::util::lock(&lock);
    let mut ws = read_workspace(&path, id)?;
    f(&mut ws)?;
    ws.updated_at = now();
    let json = serde_json::to_string_pretty(&ws).map_err(|e| GitError::Git(e.to_string()))?;
    crate::settings_manager::write_atomic_locked(&path, &json).map_err(GitError::Git)
}

/// Trimmed name (1–80 chars), `#rrggbb` color, icon name of lowercase letters and dashes.
pub(crate) fn validate_meta(name: &str, color: Option<String>, icon: Option<String>) -> Result<(String, Option<String>, Option<String>), String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err("Workspace names have 1 to 80 characters".into());
    }
    let color = color.map(|c| c.trim().to_ascii_lowercase()).filter(|c| !c.is_empty());
    if let Some(c) = &color {
        let hex = c.strip_prefix('#').unwrap_or("");
        if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(format!("'{}' is not a color (#rrggbb)", c));
        }
    }
    let icon = icon.map(|i| i.trim().to_string()).filter(|i| !i.is_empty());
    if let Some(i) = &icon {
        if i.len() > 24 || !i.bytes().all(|b| b.is_ascii_lowercase() || b == b'-') {
            return Err(format!("'{}' is not an icon name", i));
        }
    }
    Ok((name.to_string(), color, icon))
}

pub struct WorkspaceEngine;

impl WorkspaceEngine {
    pub fn create(name: String) -> GitResult<Workspace> {
        let ws = Workspace {
            id: new_id(),
            name,
            repos: vec![],
            color: None,
            icon: None,
            created_at: now(),
            updated_at: now(),
        };
        save(&ws)?;
        Ok(ws)
    }

    pub fn list() -> GitResult<Vec<Workspace>> {
        load_all()
    }

    #[cfg(test)]
    pub fn get(id: &str) -> GitResult<Workspace> {
        load_one(id)
    }

    /// Name, color and icon at once (the edit dialog).
    pub fn update_meta(id: &str, name: String, color: Option<String>, icon: Option<String>) -> GitResult<()> {
        let (name, color, icon) = validate_meta(&name, color, icon).map_err(GitError::Git)?;
        update(id, |ws| {
            ws.name = name;
            ws.color = color;
            ws.icon = icon;
            Ok(())
        })
    }

    pub fn delete(id: &str) -> GitResult<()> {
        let path = workspace_path(id)?;
        let lock = crate::settings_manager::file_lock(&path);
        let _guard = crate::util::lock(&lock);
        std::fs::remove_file(&path).map_err(GitError::Io)
    }

    pub fn add_repo(workspace_id: &str, repo_path: String) -> GitResult<()> {
        let repo_path = crate::repo_manager::normalize_path(&repo_path);
        let key = crate::repo_manager::path_key(&repo_path);
        // Validate it's actually a git repo (outside the file lock: may be slow).
        GitEngine::open_repo(&repo_path)?;
        let name = std::path::Path::new(&repo_path)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "repo".to_string());

        update(workspace_id, |ws| {
            if ws.repos.iter().any(|r| crate::repo_manager::path_key(&r.path) == key) {
                return Err(GitError::Git("Repo already in workspace".to_string()));
            }
            let color = REPO_COLORS[ws.repos.len() % REPO_COLORS.len()].to_string();
            ws.repos.push(WorkspaceRepo { path: repo_path, name, color, added_at: now() });
            Ok(())
        })
    }

    pub fn remove_repo(workspace_id: &str, repo_path: &str) -> GitResult<()> {
        let key = crate::repo_manager::path_key(repo_path);
        update(workspace_id, |ws| {
            ws.repos.retain(|r| r.path != repo_path && crate::repo_manager::path_key(&r.path) != key);
            Ok(())
        })
    }


}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;
    use std::process::Command;

    fn make_repo(dir: &TempDir) -> String {
        let p = dir.path().to_str().unwrap();
        Command::new("git").args(["init", "--initial-branch=main"]).current_dir(p).output().unwrap();
        Command::new("git").args(["config", "user.email", "t@t.com"]).current_dir(p).output().unwrap();
        Command::new("git").args(["config", "user.name", "T"]).current_dir(p).output().unwrap();
        std::fs::write(format!("{}/f.txt", p), "hi").unwrap();
        Command::new("git").args(["add", "."]).current_dir(p).output().unwrap();
        Command::new("git").args(["commit", "-m", "init"]).current_dir(p).output().unwrap();
        p.to_string()
    }

    #[test]
    fn workspace_meta_validation() {
        let (n, c, i) = validate_meta("  Team  ", Some("#A1B2C3".into()), Some("folder".into())).unwrap();
        assert_eq!((n.as_str(), c.as_deref(), i.as_deref()), ("Team", Some("#a1b2c3"), Some("folder")));
        assert_eq!(validate_meta("x", Some(" ".into()), None).unwrap().1, None);
        assert!(validate_meta(" ", None, None).is_err());
        assert!(validate_meta("x", Some("red".into()), None).is_err());
        assert!(validate_meta("x", Some("url(evil)".into()), None).is_err());
        assert!(validate_meta("x", None, Some("<svg>".into())).is_err());
        // Workspaces saved before colors and icons existed still load.
        let old: Workspace = serde_json::from_str(r#"{"id":"a","name":"n","repos":[],"created_at":1,"updated_at":1}"#).unwrap();
        assert!(old.color.is_none() && old.icon.is_none());
    }

    #[test]
    fn test_create_rename_delete() {
        let ws = WorkspaceEngine::create("test-ws".to_string()).unwrap();
        assert_eq!(ws.name, "test-ws");

        WorkspaceEngine::update_meta(&ws.id, "renamed".to_string(), None, None).unwrap();
        let loaded = WorkspaceEngine::get(&ws.id).unwrap();
        assert_eq!(loaded.name, "renamed");

        WorkspaceEngine::delete(&ws.id).unwrap();
        assert!(WorkspaceEngine::get(&ws.id).is_err());
    }

    #[test]
    fn test_add_remove_repo() {
        let dir = tempfile::tempdir().unwrap();
        let repo_path = make_repo(&dir);
        let ws = WorkspaceEngine::create("repo-test".to_string()).unwrap();

        WorkspaceEngine::add_repo(&ws.id, repo_path.clone()).unwrap();
        let loaded = WorkspaceEngine::get(&ws.id).unwrap();
        assert_eq!(loaded.repos.len(), 1);
        assert_eq!(crate::repo_manager::path_key(&loaded.repos[0].path), crate::repo_manager::path_key(&repo_path));

        // Duplicate add should fail
        assert!(WorkspaceEngine::add_repo(&ws.id, repo_path.clone()).is_err());

        WorkspaceEngine::remove_repo(&ws.id, &repo_path).unwrap();
        let after = WorkspaceEngine::get(&ws.id).unwrap();
        assert!(after.repos.is_empty());

        WorkspaceEngine::delete(&ws.id).unwrap();
    }

    #[test]
    fn test_concurrent_add_repo_keeps_all() {
        let dirs: Vec<TempDir> = (0..4).map(|_| tempfile::tempdir().unwrap()).collect();
        let paths: Vec<String> = dirs.iter().map(make_repo).collect();
        let ws = WorkspaceEngine::create("concurrent-test".to_string()).unwrap();
        let handles: Vec<_> = paths
            .into_iter()
            .map(|p| {
                let id = ws.id.clone();
                std::thread::spawn(move || WorkspaceEngine::add_repo(&id, p).unwrap())
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(WorkspaceEngine::get(&ws.id).unwrap().repos.len(), 4);
        WorkspaceEngine::delete(&ws.id).unwrap();
    }
}
