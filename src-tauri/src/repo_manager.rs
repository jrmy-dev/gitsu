use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManagedRepo {
    pub id: String,
    pub path: String,
    pub name: String,
    pub branch: String,
    pub is_dirty: bool,
    pub staged_count: u32,
    pub unstaged_count: u32,
    pub ahead: u64,
    pub behind: u64,
    pub last_fetch: Option<u64>,
    pub opened_at: u64,
    pub last_accessed_at: u64,
}

pub struct RepoManager {
    repos: Arc<Mutex<HashMap<String, ManagedRepo>>>,
    active_repo_id: Arc<Mutex<Option<String>>>,
}

fn compute_repo_status(path: &str) -> (String, bool, u32, u32, u64, u64, Option<u64>) {
    let repo = match git2::Repository::open(path) {
        Ok(r) => r,
        Err(_) => return ("HEAD".to_string(), false, 0, 0, 0, 0, None),
    };

    let branch = repo.head()
        .ok()
        .and_then(|h| h.shorthand().map(|s| s.to_string()))
        .unwrap_or_else(|| "HEAD".to_string());

    let mut staged = 0u32;
    let mut unstaged = 0u32;
    if let Ok(statuses) = {
        let mut o = git2::StatusOptions::new();
        o.include_untracked(false).include_ignored(false);
        repo.statuses(Some(&mut o))
    } {
        for entry in statuses.iter() {
            let s = entry.status();
            if s.intersects(
                git2::Status::INDEX_NEW | git2::Status::INDEX_MODIFIED |
                git2::Status::INDEX_DELETED | git2::Status::INDEX_RENAMED,
            ) {
                staged += 1;
            }
            if s.intersects(git2::Status::WT_MODIFIED | git2::Status::WT_DELETED | git2::Status::WT_RENAMED) {
                unstaged += 1;
            }
        }
    }
    let is_dirty = staged > 0 || unstaged > 0;

    let (ahead, behind) = {
        let mut result = (0u64, 0u64);
        for remote in &["origin", "upstream"] {
            let local_ref = format!("refs/heads/{}", branch);
            let upstream_ref = format!("refs/remotes/{}/{}", remote, branch);
            if let (Ok(local), Ok(upstream)) = (
                repo.revparse_single(&local_ref),
                repo.revparse_single(&upstream_ref),
            ) {
                if let Ok((a, b)) = repo.graph_ahead_behind(local.id(), upstream.id()) {
                    result = (a as u64, b as u64);
                    break;
                }
            }
        }
        result
    };

    let last_fetch = std::fs::metadata(
        std::path::Path::new(path).join(".git").join("FETCH_HEAD")
    )
    .ok()
    .and_then(|m| m.modified().ok())
    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
    .map(|d| d.as_secs());

    (branch, is_dirty, staged, unstaged, ahead, behind, last_fetch)
}

impl RepoManager {
    pub fn new() -> Self {
        RepoManager {
            repos: Arc::new(Mutex::new(HashMap::new())),
            active_repo_id: Arc::new(Mutex::new(None)),
        }
    }

    pub fn open_repo(&self, path: String) -> Result<ManagedRepo, String> {
        // Validate it's a real git repo
        git2::Repository::open(&path)
            .map_err(|e| format!("Not a valid Git repository: {}", e))?;

        // Return existing if already open
        {
            let repos = self.repos.lock().unwrap();
            if let Some(existing) = repos.values().find(|r| r.path == path) {
                return Ok(existing.clone());
            }
        }

        let name = std::path::Path::new(&path)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "unknown".to_string());

        let (branch, is_dirty, staged_count, unstaged_count, ahead, behind, last_fetch) =
            compute_repo_status(&path);

        let now = chrono::Utc::now().timestamp() as u64;
        let managed_repo = ManagedRepo {
            id: Uuid::new_v4().to_string(),
            path: path.clone(),
            name,
            branch,
            is_dirty,
            staged_count,
            unstaged_count,
            ahead,
            behind,
            last_fetch,
            opened_at: now,
            last_accessed_at: now,
        };

        let mut repos = self.repos.lock().unwrap();
        repos.insert(managed_repo.id.clone(), managed_repo.clone());

        let mut active = self.active_repo_id.lock().unwrap();
        if active.is_none() {
            *active = Some(managed_repo.id.clone());
        }

        Ok(managed_repo)
    }

    pub fn close_repo(&self, repo_id: &str) -> Result<(), String> {
        let next_id = {
            let mut repos = self.repos.lock().unwrap();
            repos.remove(repo_id)
                .ok_or_else(|| format!("Repo '{}' not found", repo_id))?;
            repos.keys().next().cloned()
        };

        let mut active = self.active_repo_id.lock().unwrap();
        if active.as_deref() == Some(repo_id) {
            *active = next_id;
        }

        Ok(())
    }

    pub fn list_repos(&self) -> Vec<ManagedRepo> {
        let repos = self.repos.lock().unwrap();
        let mut list: Vec<ManagedRepo> = repos.values().cloned().collect();
        list.sort_by_key(|r| (r.opened_at, r.id.clone()));
        list
    }

    pub fn get_repo(&self, repo_id: &str) -> Result<ManagedRepo, String> {
        let repos = self.repos.lock().unwrap();
        repos.get(repo_id)
            .cloned()
            .ok_or_else(|| format!("Repo '{}' not found", repo_id))
    }

    pub fn get_active_repo(&self) -> Result<ManagedRepo, String> {
        let active_id = self.active_repo_id.lock().unwrap().clone();
        let id = active_id.ok_or_else(|| "No active repository".to_string())?;
        self.get_repo(&id)
    }

    pub fn set_active_repo(&self, repo_id: &str) -> Result<(), String> {
        self.get_repo(repo_id)?;
        let mut active = self.active_repo_id.lock().unwrap();
        *active = Some(repo_id.to_string());
        Ok(())
    }

    pub fn get_active_repo_id(&self) -> Option<String> {
        self.active_repo_id.lock().unwrap().clone()
    }

    pub fn refresh_repo_status(&self, repo_id: &str) -> Result<ManagedRepo, String> {
        let path = {
            let repos = self.repos.lock().unwrap();
            repos.get(repo_id)
                .map(|r| r.path.clone())
                .ok_or_else(|| format!("Repo '{}' not found", repo_id))?
        };

        let (branch, is_dirty, staged_count, unstaged_count, ahead, behind, last_fetch) =
            compute_repo_status(&path);

        let now = chrono::Utc::now().timestamp() as u64;

        let mut repos = self.repos.lock().unwrap();
        let repo = repos.get_mut(repo_id).unwrap();
        repo.branch = branch;
        repo.is_dirty = is_dirty;
        repo.staged_count = staged_count;
        repo.unstaged_count = unstaged_count;
        repo.ahead = ahead;
        repo.behind = behind;
        repo.last_fetch = last_fetch;
        repo.last_accessed_at = now;

        Ok(repo.clone())
    }
}

impl Default for RepoManager {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_git_repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        git2::Repository::init(dir.path()).unwrap();
        dir
    }

    #[test]
    fn test_open_repo() {
        let dir = make_git_repo();
        let manager = RepoManager::new();
        let repo = manager.open_repo(dir.path().to_str().unwrap().to_string()).unwrap();
        assert_eq!(repo.path, dir.path().to_str().unwrap());
        assert!(!repo.id.is_empty());
    }

    #[test]
    fn test_open_same_repo_twice_returns_same_id() {
        let dir = make_git_repo();
        let manager = RepoManager::new();
        let path = dir.path().to_str().unwrap().to_string();
        let r1 = manager.open_repo(path.clone()).unwrap();
        let r2 = manager.open_repo(path).unwrap();
        assert_eq!(r1.id, r2.id);
    }

    #[test]
    fn test_close_repo() {
        let dir = make_git_repo();
        let manager = RepoManager::new();
        let repo = manager.open_repo(dir.path().to_str().unwrap().to_string()).unwrap();
        manager.close_repo(&repo.id).unwrap();
        assert!(manager.get_active_repo().is_err());
        assert!(manager.list_repos().is_empty());
    }

    #[test]
    fn test_multiple_repos_active_switches_on_close() {
        let dir1 = make_git_repo();
        let dir2 = make_git_repo();
        let manager = RepoManager::new();
        let r1 = manager.open_repo(dir1.path().to_str().unwrap().to_string()).unwrap();
        let _r2 = manager.open_repo(dir2.path().to_str().unwrap().to_string()).unwrap();
        assert_eq!(manager.get_active_repo_id().unwrap(), r1.id);
        let r1_id = r1.id.clone();
        manager.close_repo(&r1_id).unwrap();
        // After closing first, some repo should still be active
        assert!(manager.get_active_repo_id().is_some());
    }

    #[test]
    fn test_set_active_repo() {
        let dir1 = make_git_repo();
        let dir2 = make_git_repo();
        let manager = RepoManager::new();
        let _r1 = manager.open_repo(dir1.path().to_str().unwrap().to_string()).unwrap();
        let r2 = manager.open_repo(dir2.path().to_str().unwrap().to_string()).unwrap();
        manager.set_active_repo(&r2.id).unwrap();
        assert_eq!(manager.get_active_repo_id().unwrap(), r2.id);
    }
}
