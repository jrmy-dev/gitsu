use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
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

/// Open tabs, in display order. Wrapped in a `Mutex` by `AppState`: callers must only hold
/// that lock for bookkeeping — anything touching git (`probe`, `compute_repo_status`) runs
/// without it.
pub struct RepoManager {
    repos: Vec<ManagedRepo>,
    active_repo_id: Option<String>,
    store_path: Option<PathBuf>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PersistedState {
    #[serde(default)]
    repos: Vec<PersistedRepo>,
    #[serde(default)]
    active_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct PersistedRepo {
    id: String,
    path: String,
    #[serde(default)]
    opened_at: u64,
}

#[derive(Debug, Clone, Default)]
pub struct RepoStatus {
    pub branch: String,
    pub is_dirty: bool,
    pub staged_count: u32,
    pub unstaged_count: u32,
    pub ahead: u64,
    pub behind: u64,
    pub last_fetch: Option<u64>,
}

// ── Path normalization ───────────────────────────────────────────────────────

fn strip_verbatim_prefix(p: &str) -> String {
    if let Some(rest) = p.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = p.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        p.to_string()
    }
}

fn trim_trailing_separators(p: &str) -> &str {
    let mut s = p;
    while s.len() > 1 && (s.ends_with('/') || s.ends_with('\\')) {
        let candidate = &s[..s.len() - 1];
        // Keep the root of a drive ("C:\") intact.
        if candidate.len() == 2 && candidate.ends_with(':') {
            break;
        }
        s = candidate;
    }
    s
}

/// Canonical display form of a path: resolved when it exists, no `\\?\` prefix,
/// native separators, no trailing separator.
pub fn normalize_path(p: &str) -> String {
    let trimmed = p.trim();
    let resolved = std::fs::canonicalize(trimmed)
        .map(|pb| pb.to_string_lossy().into_owned())
        .unwrap_or_else(|_| trimmed.to_string());
    let mut s = strip_verbatim_prefix(&resolved);
    if cfg!(windows) {
        s = s.replace('/', "\\");
    }
    trim_trailing_separators(&s).to_string()
}

/// Comparison key: two paths pointing at the same folder yield the same key
/// (case-insensitive and separator-insensitive on Windows).
pub fn path_key(p: &str) -> String {
    let s = normalize_path(p);
    if cfg!(windows) {
        s.replace('/', "\\").to_lowercase()
    } else {
        s
    }
}

// ── Status ───────────────────────────────────────────────────────────────────

fn now() -> u64 {
    chrono::Utc::now().timestamp().max(0) as u64
}

fn head_branch_name(repo: &git2::Repository) -> String {
    match repo.head() {
        Ok(h) => h.shorthand().unwrap_or("HEAD").to_string(),
        // Unborn branch: HEAD is a symbolic ref to a branch with no commits yet.
        Err(_) => repo
            .find_reference("HEAD")
            .ok()
            .and_then(|r| r.symbolic_target().map(|t| t.trim_start_matches("refs/heads/").to_string()))
            .unwrap_or_else(|| "HEAD".to_string()),
    }
}

fn ahead_behind(repo: &git2::Repository) -> (u64, u64) {
    let Ok(head) = repo.head() else { return (0, 0) };
    if !head.is_branch() {
        return (0, 0);
    }
    let (Some(local_oid), Some(name)) = (head.target(), head.shorthand()) else {
        return (0, 0);
    };
    let upstream_oid = repo
        .find_branch(name, git2::BranchType::Local)
        .ok()
        .and_then(|b| b.upstream().ok())
        .and_then(|u| u.get().target())
        .or_else(|| {
            repo.find_reference(&format!("refs/remotes/origin/{}", name))
                .ok()
                .and_then(|r| r.target())
        });
    match upstream_oid {
        Some(up) => repo
            .graph_ahead_behind(local_oid, up)
            .map(|(a, b)| (a as u64, b as u64))
            .unwrap_or((0, 0)),
        None => (0, 0),
    }
}

/// Shared git dir: `.git` for a normal checkout, the main repo's `.git` for a linked worktree.
fn common_dir(repo: &git2::Repository) -> PathBuf {
    let git_dir = repo.path().to_path_buf();
    match std::fs::read_to_string(git_dir.join("commondir")) {
        Ok(rel) => git_dir.join(rel.trim()),
        Err(_) => git_dir,
    }
}

/// Opens the repository and computes the tab badge info. Potentially slow on big repos:
/// never call it while holding the `RepoManager` lock.
pub fn compute_repo_status(path: &str) -> RepoStatus {
    let repo = match git2::Repository::open(path) {
        Ok(r) => r,
        Err(_) => return RepoStatus { branch: "HEAD".to_string(), ..Default::default() },
    };

    let mut staged = 0u32;
    let mut unstaged = 0u32;
    let mut opts = git2::StatusOptions::new();
    opts.include_untracked(false).include_ignored(false);
    if let Ok(statuses) = repo.statuses(Some(&mut opts)) {
        for entry in statuses.iter() {
            let s = entry.status();
            if s.intersects(
                git2::Status::INDEX_NEW
                    | git2::Status::INDEX_MODIFIED
                    | git2::Status::INDEX_DELETED
                    | git2::Status::INDEX_RENAMED
                    | git2::Status::INDEX_TYPECHANGE,
            ) {
                staged += 1;
            }
            if s.intersects(
                git2::Status::WT_MODIFIED
                    | git2::Status::WT_DELETED
                    | git2::Status::WT_RENAMED
                    | git2::Status::WT_TYPECHANGE
                    | git2::Status::CONFLICTED,
            ) {
                unstaged += 1;
            }
        }
    }

    let (ahead, behind) = ahead_behind(&repo);

    // FETCH_HEAD lives in the common dir, which differs from `.git` for linked worktrees.
    let last_fetch = std::fs::metadata(common_dir(&repo).join("FETCH_HEAD"))
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs());

    RepoStatus {
        branch: head_branch_name(&repo),
        is_dirty: staged > 0 || unstaged > 0,
        staged_count: staged,
        unstaged_count: unstaged,
        ahead,
        behind,
        last_fetch,
    }
}

fn apply_status_to(repo: &mut ManagedRepo, status: RepoStatus) {
    repo.branch = status.branch;
    repo.is_dirty = status.is_dirty;
    repo.staged_count = status.staged_count;
    repo.unstaged_count = status.unstaged_count;
    repo.ahead = status.ahead;
    repo.behind = status.behind;
    repo.last_fetch = status.last_fetch;
}

/// Validates `path` as a non-bare repository and returns its normalized working directory.
fn resolve_workdir(path: &str) -> Result<(git2::Repository, String), String> {
    let normalized = normalize_path(path);
    if !Path::new(&normalized).exists() {
        return Err(format!("Folder does not exist: {}", normalized));
    }
    let repo = git2::Repository::open(&normalized).map_err(|e| {
        format!("Not a Git repository: {} ({})", normalized, crate::error::user_error(e))
    })?;
    let workdir = repo
        .workdir()
        .ok_or_else(|| "Bare repositories are not supported".to_string())?
        .to_string_lossy()
        .into_owned();
    Ok((repo, normalize_path(&workdir)))
}

fn repo_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string())
}

impl RepoManager {
    /// In-memory manager without persistence.
    pub fn new() -> Self {
        RepoManager { repos: Vec::new(), active_repo_id: None, store_path: None }
    }

    /// Manager persisted to `<app config dir>/open_repos.json`.
    pub fn load_default() -> Self {
        match crate::settings_manager::config_file("open_repos.json") {
            Ok(path) => Self::with_store(path),
            Err(_) => Self::new(),
        }
    }

    /// Restores the open repositories saved at `store_path`, dropping ones that no longer
    /// exist. Status fields are left empty; fill them with `compute_repo_status` off-lock.
    pub fn with_store(store_path: PathBuf) -> Self {
        let persisted: PersistedState = std::fs::read_to_string(&store_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        let mut manager = RepoManager { repos: Vec::new(), active_repo_id: None, store_path: Some(store_path) };
        for entry in persisted.repos {
            let Ok((repo, path)) = resolve_workdir(&entry.path) else { continue };
            let key = path_key(&path);
            if manager.repos.iter().any(|r| path_key(&r.path) == key) {
                continue;
            }
            let id = if entry.id.is_empty() { Uuid::new_v4().to_string() } else { entry.id };
            let opened_at = if entry.opened_at == 0 { now() } else { entry.opened_at };
            manager.repos.push(ManagedRepo {
                id,
                name: repo_name(&path),
                branch: head_branch_name(&repo),
                path,
                is_dirty: false,
                staged_count: 0,
                unstaged_count: 0,
                ahead: 0,
                behind: 0,
                last_fetch: None,
                opened_at,
                last_accessed_at: opened_at,
            });
        }
        manager.active_repo_id = persisted
            .active_id
            .filter(|id| manager.repos.iter().any(|r| &r.id == id))
            .or_else(|| manager.repos.first().map(|r| r.id.clone()));
        manager
    }

    fn persist(&self) {
        let Some(path) = &self.store_path else { return };
        let state = PersistedState {
            repos: self
                .repos
                .iter()
                .map(|r| PersistedRepo { id: r.id.clone(), path: r.path.clone(), opened_at: r.opened_at })
                .collect(),
            active_id: self.active_repo_id.clone(),
        };
        let result = serde_json::to_string_pretty(&state)
            .map_err(|e| e.to_string())
            .and_then(|json| crate::settings_manager::write_atomic(path, &json));
        if let Err(e) = result {
            tracing::warn!("Failed to persist open repositories: {}", e);
        }
    }

    /// Validates the repository and computes its status. Does git work: call it without
    /// holding the manager lock, then hand the result to `insert`.
    pub fn probe(path: &str) -> Result<ManagedRepo, String> {
        let (_repo, workdir) = resolve_workdir(path)?;
        let mut managed = ManagedRepo {
            id: Uuid::new_v4().to_string(),
            name: repo_name(&workdir),
            path: workdir.clone(),
            branch: String::new(),
            is_dirty: false,
            staged_count: 0,
            unstaged_count: 0,
            ahead: 0,
            behind: 0,
            last_fetch: None,
            opened_at: now(),
            last_accessed_at: now(),
        };
        apply_status_to(&mut managed, compute_repo_status(&workdir));
        Ok(managed)
    }

    /// Registers a probed repository (or refreshes the existing tab for the same folder)
    /// and makes it active.
    pub fn insert(&mut self, probed: ManagedRepo) -> ManagedRepo {
        let key = path_key(&probed.path);
        let result = if let Some(existing) = self.repos.iter_mut().find(|r| path_key(&r.path) == key) {
            let opened_at = existing.opened_at;
            let id = existing.id.clone();
            *existing = ManagedRepo { id, opened_at, ..probed };
            existing.clone()
        } else {
            self.repos.push(probed.clone());
            probed
        };
        self.active_repo_id = Some(result.id.clone());
        self.persist();
        result
    }

    /// Convenience for callers that do not hold an outer lock (tests).
    #[allow(dead_code)]
    pub fn open_repo(&mut self, path: String) -> Result<ManagedRepo, String> {
        let probed = Self::probe(&path)?;
        Ok(self.insert(probed))
    }

    pub fn close_repo(&mut self, repo_id: &str) -> Result<(), String> {
        let idx = self
            .repos
            .iter()
            .position(|r| r.id == repo_id)
            .ok_or_else(|| format!("Repository '{}' is not open", repo_id))?;
        self.repos.remove(idx);
        if self.active_repo_id.as_deref() == Some(repo_id) {
            // Activate the neighbour tab, like closing a browser tab.
            let next = idx.min(self.repos.len().saturating_sub(1));
            self.active_repo_id = self.repos.get(next).map(|r| r.id.clone());
        }
        self.persist();
        Ok(())
    }

    pub fn list_repos(&self) -> Vec<ManagedRepo> {
        self.repos.clone()
    }

    pub fn get_repo(&self, repo_id: &str) -> Result<ManagedRepo, String> {
        self.repos
            .iter()
            .find(|r| r.id == repo_id)
            .cloned()
            .ok_or_else(|| format!("Repository '{}' is not open", repo_id))
    }

    pub fn repo_path(&self, repo_id: &str) -> Result<String, String> {
        self.repos
            .iter()
            .find(|r| r.id == repo_id)
            .map(|r| r.path.clone())
            .ok_or_else(|| format!("Repository '{}' is not open", repo_id))
    }

    pub fn get_active_repo(&self) -> Result<ManagedRepo, String> {
        let id = self.active_repo_id.clone().ok_or_else(|| "No active repository".to_string())?;
        self.get_repo(&id)
    }

    pub fn set_active_repo(&mut self, repo_id: &str) -> Result<(), String> {
        self.get_repo(repo_id)?;
        if self.active_repo_id.as_deref() != Some(repo_id) {
            self.active_repo_id = Some(repo_id.to_string());
            self.persist();
        }
        Ok(())
    }

    #[allow(dead_code)]
    pub fn get_active_repo_id(&self) -> Option<String> {
        self.active_repo_id.clone()
    }

    pub fn apply_status(&mut self, repo_id: &str, status: RepoStatus) -> Result<ManagedRepo, String> {
        let repo = self
            .repos
            .iter_mut()
            .find(|r| r.id == repo_id)
            .ok_or_else(|| format!("Repository '{}' is not open", repo_id))?;
        apply_status_to(repo, status);
        repo.last_accessed_at = now();
        Ok(repo.clone())
    }

    /// Convenience for callers that do not hold an outer lock (tests).
    #[allow(dead_code)]
    pub fn refresh_repo_status(&mut self, repo_id: &str) -> Result<ManagedRepo, String> {
        let path = self.repo_path(repo_id)?;
        self.apply_status(repo_id, compute_repo_status(&path))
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

    fn p(dir: &tempfile::TempDir) -> String {
        dir.path().to_str().unwrap().to_string()
    }

    #[test]
    fn test_open_repo() {
        let dir = make_git_repo();
        let mut manager = RepoManager::new();
        let repo = manager.open_repo(p(&dir)).unwrap();
        assert_eq!(path_key(&repo.path), path_key(&p(&dir)));
        assert!(!repo.path.starts_with(r"\\?\"));
        assert!(!repo.id.is_empty());
    }

    #[test]
    fn test_open_same_repo_twice_returns_same_id() {
        let dir = make_git_repo();
        let mut manager = RepoManager::new();
        let r1 = manager.open_repo(p(&dir)).unwrap();
        let r2 = manager.open_repo(p(&dir)).unwrap();
        assert_eq!(r1.id, r2.id);
        assert_eq!(manager.list_repos().len(), 1);
    }

    #[test]
    fn test_open_same_repo_with_path_variants_dedupes() {
        let dir = make_git_repo();
        let mut manager = RepoManager::new();
        let base = p(&dir);
        let r1 = manager.open_repo(base.clone()).unwrap();
        let r2 = manager.open_repo(format!("{}{}", base, std::path::MAIN_SEPARATOR)).unwrap();
        let r3 = manager.open_repo(base.replace('\\', "/")).unwrap();
        assert_eq!(r1.id, r2.id);
        assert_eq!(r1.id, r3.id);
        if cfg!(windows) {
            let r4 = manager.open_repo(base.to_uppercase()).unwrap();
            assert_eq!(r1.id, r4.id);
        }
        assert_eq!(manager.list_repos().len(), 1);
    }

    #[test]
    fn test_open_non_repo_fails_readably() {
        let dir = tempfile::tempdir().unwrap();
        let mut manager = RepoManager::new();
        let err = manager.open_repo(p(&dir)).unwrap_err();
        assert!(err.starts_with("Not a Git repository"), "{err}");
        assert!(!err.contains("class="), "{err}");
    }

    #[test]
    fn test_close_repo() {
        let dir = make_git_repo();
        let mut manager = RepoManager::new();
        let repo = manager.open_repo(p(&dir)).unwrap();
        manager.close_repo(&repo.id).unwrap();
        assert!(manager.get_active_repo().is_err());
        assert!(manager.list_repos().is_empty());
    }

    #[test]
    fn test_opening_makes_repo_active_and_close_activates_neighbour() {
        let dir1 = make_git_repo();
        let dir2 = make_git_repo();
        let mut manager = RepoManager::new();
        let r1 = manager.open_repo(p(&dir1)).unwrap();
        let r2 = manager.open_repo(p(&dir2)).unwrap();
        assert_eq!(manager.get_active_repo_id().unwrap(), r2.id);
        manager.close_repo(&r2.id).unwrap();
        assert_eq!(manager.get_active_repo_id().unwrap(), r1.id);
    }

    #[test]
    fn test_set_active_repo() {
        let dir1 = make_git_repo();
        let dir2 = make_git_repo();
        let mut manager = RepoManager::new();
        let r1 = manager.open_repo(p(&dir1)).unwrap();
        let _r2 = manager.open_repo(p(&dir2)).unwrap();
        manager.set_active_repo(&r1.id).unwrap();
        assert_eq!(manager.get_active_repo_id().unwrap(), r1.id);
    }

    #[test]
    fn test_list_keeps_open_order() {
        let dirs: Vec<_> = (0..3).map(|_| make_git_repo()).collect();
        let mut manager = RepoManager::new();
        let ids: Vec<String> = dirs.iter().map(|d| manager.open_repo(p(d)).unwrap().id).collect();
        let listed: Vec<String> = manager.list_repos().into_iter().map(|r| r.id).collect();
        assert_eq!(ids, listed);
    }

    #[test]
    fn test_persistence_round_trip() {
        let store_dir = tempfile::tempdir().unwrap();
        let store = store_dir.path().join("open_repos.json");
        let dir1 = make_git_repo();
        let dir2 = make_git_repo();
        let gone = make_git_repo();

        let (r1, r2, r_gone) = {
            let mut m = RepoManager::with_store(store.clone());
            let r1 = m.open_repo(p(&dir1)).unwrap();
            let r2 = m.open_repo(p(&dir2)).unwrap();
            let rg = m.open_repo(p(&gone)).unwrap();
            m.set_active_repo(&r1.id).unwrap();
            (r1, r2, rg)
        };
        let gone_path = p(&gone);
        drop(gone);
        assert!(!Path::new(&gone_path).exists());

        let restored = RepoManager::with_store(store.clone());
        let ids: Vec<String> = restored.list_repos().into_iter().map(|r| r.id).collect();
        assert_eq!(ids, vec![r1.id.clone(), r2.id.clone()]);
        assert!(!ids.contains(&r_gone.id));
        assert_eq!(restored.get_active_repo_id(), Some(r1.id.clone()));
        assert_eq!(restored.get_repo(&r2.id).unwrap().name, r2.name);
    }

    #[test]
    fn test_persistence_survives_corrupt_file() {
        let store_dir = tempfile::tempdir().unwrap();
        let store = store_dir.path().join("open_repos.json");
        std::fs::write(&store, "{not json").unwrap();
        let m = RepoManager::with_store(store);
        assert!(m.list_repos().is_empty());
    }

    #[test]
    fn test_normalize_path_helpers() {
        assert_eq!(strip_verbatim_prefix(r"\\?\C:\repo"), r"C:\repo");
        assert_eq!(strip_verbatim_prefix(r"\\?\UNC\server\share"), r"\\server\share");
        assert_eq!(trim_trailing_separators(r"C:\repo\\"), r"C:\repo");
        assert_eq!(trim_trailing_separators(r"C:\"), r"C:\");
        assert_eq!(trim_trailing_separators("/"), "/");
        assert_eq!(trim_trailing_separators("/a/b/"), "/a/b");
        // Non-existent paths are still normalized textually.
        let missing = if cfg!(windows) { r"Z:\no\such\dir\" } else { "/no/such/dir/" };
        let n = normalize_path(missing);
        assert!(!n.ends_with('\\') && !n.ends_with('/'));
        if cfg!(windows) {
            assert_eq!(path_key(r"Z:/No/Such/Dir/"), path_key(r"z:\no\such\dir"));
        }
    }

    #[test]
    fn test_status_counts() {
        let dir = make_git_repo();
        std::fs::write(dir.path().join("a.txt"), "x").unwrap();
        let repo = git2::Repository::open(dir.path()).unwrap();
        let mut idx = repo.index().unwrap();
        idx.add_path(Path::new("a.txt")).unwrap();
        idx.write().unwrap();
        let st = compute_repo_status(&p(&dir));
        assert_eq!(st.staged_count, 1);
        assert!(st.is_dirty);
        assert!(!st.branch.is_empty() && st.branch != "HEAD");
    }
}
