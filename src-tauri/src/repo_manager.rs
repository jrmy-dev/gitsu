use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManagedRepo {
    pub id: String,
    pub path: String,
    pub name: String,
    pub branch: String,
    pub is_dirty: bool,
    pub staged_count: u32,
    /// Tracked files with unstaged changes (conflicted files are counted separately).
    pub unstaged_count: u32,
    /// Untracked files (not ignored), counted file by file like the staging panel lists them.
    #[serde(default)]
    pub untracked_count: u32,
    /// Files with unresolved conflicts.
    #[serde(default)]
    pub conflicted_count: u32,
    pub ahead: u64,
    pub behind: u64,
    pub last_fetch: Option<u64>,
    pub opened_at: u64,
    pub last_accessed_at: u64,
    /// The folder was unavailable (deleted, unmounted drive, no longer a repository) at the
    /// last check. The tab is kept so it comes back once the folder does.
    #[serde(default)]
    pub missing: bool,
    /// `path_key` of `path`, computed once off-lock so lookups never touch the disk.
    #[serde(skip)]
    key: String,
}

/// Open tabs, in display order. Wrapped in a `Mutex` by `AppState`: callers must only hold
/// that lock for bookkeeping. No method does disk I/O: git work (`probe`, `check_repo`) runs
/// before taking the lock and persistence (`PersistJob::run`) after releasing it.
pub struct RepoManager {
    repos: Vec<ManagedRepo>,
    active_repo_id: Option<String>,
    store: Option<Arc<Store>>,
    revision: u64,
}

struct Store {
    path: PathBuf,
    /// Revision last written, so a slow older snapshot never overwrites a newer one.
    written: Mutex<u64>,
}

/// Snapshot of the open-repos list to write once the manager lock is released.
#[must_use = "run the job after releasing the RepoManager lock"]
pub struct PersistJob {
    store: Arc<Store>,
    revision: u64,
    json: String,
}

impl PersistJob {
    pub fn run(self) {
        let mut written = crate::util::lock(&self.store.written);
        if self.revision <= *written {
            return;
        }
        match crate::settings_manager::write_atomic(&self.store.path, &self.json) {
            Ok(()) => *written = self.revision,
            Err(e) => tracing::warn!("Failed to persist open repositories: {}", e),
        }
    }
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
    pub untracked_count: u32,
    pub conflicted_count: u32,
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
/// (case-insensitive and separator-insensitive on Windows). Resolves the path on disk.
pub fn path_key(p: &str) -> String {
    lexical_key(&normalize_path(p))
}

/// `path_key` for an already normalized path, without touching the disk.
fn lexical_key(p: &str) -> String {
    let mut s = strip_verbatim_prefix(p.trim());
    if cfg!(windows) {
        s = s.replace('/', "\\");
    }
    let s = trim_trailing_separators(&s).to_string();
    if cfg!(windows) {
        s.to_lowercase()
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

/// Opens the repository and computes the tab badge info, or None when the folder is gone or
/// no longer a repository. Potentially slow on big repos: never call it while holding the
/// `RepoManager` lock.
pub fn check_repo(path: &str) -> Option<RepoStatus> {
    if !Path::new(path).is_dir() {
        return None;
    }
    git2::Repository::open(path).ok().map(|repo| status_of(&repo))
}

fn status_of(repo: &git2::Repository) -> RepoStatus {

    let mut staged = 0u32;
    let mut unstaged = 0u32;
    let mut untracked = 0u32;
    let mut conflicted = 0u32;
    // Same options as the staging panel (GitEngine::get_status) so the counts match it.
    let mut opts = git2::StatusOptions::new();
    opts.include_untracked(true).recurse_untracked_dirs(true).include_ignored(false);
    if let Ok(statuses) = repo.statuses(Some(&mut opts)) {
        for entry in statuses.iter() {
            let s = entry.status();
            if s.is_conflicted() {
                conflicted += 1;
                continue;
            }
            if s.is_wt_new() {
                untracked += 1;
            }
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
                    | git2::Status::WT_TYPECHANGE,
            ) {
                unstaged += 1;
            }
        }
    }

    let (ahead, behind) = ahead_behind(repo);

    // FETCH_HEAD lives in the common dir, which differs from `.git` for linked worktrees.
    let last_fetch = std::fs::metadata(common_dir(repo).join("FETCH_HEAD"))
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs());

    RepoStatus {
        branch: head_branch_name(repo),
        is_dirty: staged > 0 || unstaged > 0 || untracked > 0 || conflicted > 0,
        staged_count: staged,
        unstaged_count: unstaged,
        untracked_count: untracked,
        conflicted_count: conflicted,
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
    repo.untracked_count = status.untracked_count;
    repo.conflicted_count = status.conflicted_count;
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
        RepoManager { repos: Vec::new(), active_repo_id: None, store: None, revision: 0 }
    }

    /// Manager persisted to `<app config dir>/open_repos.json`.
    pub fn load_default() -> Self {
        match crate::settings_manager::config_file("open_repos.json") {
            Ok(path) => Self::with_store(path),
            Err(_) => Self::new(),
        }
    }

    /// Restores the open repositories saved at `store_path` without checking them: startup
    /// must not wait on slow or unplugged drives. Run `check_repo` per entry off-lock and
    /// hand the result to `apply_check`, which flags unavailable folders as `missing`.
    pub fn with_store(store_path: PathBuf) -> Self {
        let persisted: PersistedState = std::fs::read_to_string(&store_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        let mut manager = RepoManager {
            repos: Vec::new(),
            active_repo_id: None,
            store: Some(Arc::new(Store { path: store_path, written: Mutex::new(0) })),
            revision: 0,
        };
        for entry in persisted.repos {
            let path = entry.path.trim().to_string();
            if path.is_empty() {
                continue;
            }
            let key = lexical_key(&path);
            if manager.repos.iter().any(|r| r.key == key) {
                continue;
            }
            let id = if entry.id.is_empty() { Uuid::new_v4().to_string() } else { entry.id };
            let opened_at = if entry.opened_at == 0 { now() } else { entry.opened_at };
            manager.repos.push(ManagedRepo {
                id,
                name: repo_name(&path),
                branch: String::new(),
                path,
                is_dirty: false,
                staged_count: 0,
                unstaged_count: 0,
                untracked_count: 0,
                conflicted_count: 0,
                ahead: 0,
                behind: 0,
                last_fetch: None,
                opened_at,
                last_accessed_at: opened_at,
                missing: false,
                key,
            });
        }
        manager.active_repo_id = persisted
            .active_id
            .filter(|id| manager.repos.iter().any(|r| &r.id == id))
            .or_else(|| manager.repos.first().map(|r| r.id.clone()));
        manager
    }

    /// Records a change and returns the snapshot to write after releasing the lock.
    fn changed(&mut self) -> Option<PersistJob> {
        self.revision += 1;
        let store = self.store.clone()?;
        let state = PersistedState {
            repos: self
                .repos
                .iter()
                .map(|r| PersistedRepo { id: r.id.clone(), path: r.path.clone(), opened_at: r.opened_at })
                .collect(),
            active_id: self.active_repo_id.clone(),
        };
        let json = serde_json::to_string_pretty(&state).ok()?;
        Some(PersistJob { store, revision: self.revision, json })
    }

    /// Validates the repository and computes its status. Does git work: call it without
    /// holding the manager lock, then hand the result to `insert`.
    pub fn probe(path: &str) -> Result<ManagedRepo, String> {
        let (repo, workdir) = resolve_workdir(path)?;
        let status = status_of(&repo);
        let mut managed = ManagedRepo {
            id: Uuid::new_v4().to_string(),
            name: repo_name(&workdir),
            key: lexical_key(&workdir),
            path: workdir,
            branch: String::new(),
            is_dirty: false,
            staged_count: 0,
            unstaged_count: 0,
            untracked_count: 0,
            conflicted_count: 0,
            ahead: 0,
            behind: 0,
            last_fetch: None,
            opened_at: now(),
            last_accessed_at: now(),
            missing: false,
        };
        apply_status_to(&mut managed, status);
        Ok(managed)
    }

    /// Registers a probed repository (or refreshes the existing tab for the same folder)
    /// and makes it active.
    pub fn insert(&mut self, probed: ManagedRepo) -> (ManagedRepo, Option<PersistJob>) {
        let result = if let Some(existing) = self.repos.iter_mut().find(|r| r.key == probed.key) {
            let opened_at = existing.opened_at;
            let id = existing.id.clone();
            *existing = ManagedRepo { id, opened_at, ..probed };
            existing.clone()
        } else {
            self.repos.push(probed.clone());
            probed
        };
        self.active_repo_id = Some(result.id.clone());
        (result, self.changed())
    }

    /// Convenience for callers that do not hold an outer lock (tests).
    #[allow(dead_code)]
    pub fn open_repo(&mut self, path: String) -> Result<ManagedRepo, String> {
        let probed = Self::probe(&path)?;
        let (repo, job) = self.insert(probed);
        if let Some(job) = job {
            job.run();
        }
        Ok(repo)
    }

    pub fn close_repo(&mut self, repo_id: &str) -> Result<Option<PersistJob>, String> {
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
        Ok(self.changed())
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

    pub fn set_active_repo(&mut self, repo_id: &str) -> Result<Option<PersistJob>, String> {
        self.get_repo(repo_id)?;
        if self.active_repo_id.as_deref() == Some(repo_id) {
            return Ok(None);
        }
        self.active_repo_id = Some(repo_id.to_string());
        Ok(self.changed())
    }

    #[allow(dead_code)]
    pub fn get_active_repo_id(&self) -> Option<String> {
        self.active_repo_id.clone()
    }

    /// Stores the result of `check_repo`: fresh status, or the `missing` flag when None.
    pub fn apply_check(&mut self, repo_id: &str, status: Option<RepoStatus>) -> Result<ManagedRepo, String> {
        let repo = self
            .repos
            .iter_mut()
            .find(|r| r.id == repo_id)
            .ok_or_else(|| format!("Repository '{}' is not open", repo_id))?;
        match status {
            Some(status) => {
                repo.missing = false;
                apply_status_to(repo, status);
            }
            None => repo.missing = true,
        }
        repo.last_accessed_at = now();
        Ok(repo.clone())
    }

    /// Convenience for callers that do not hold an outer lock (tests).
    #[allow(dead_code)]
    pub fn refresh_repo_status(&mut self, repo_id: &str) -> Result<ManagedRepo, String> {
        let path = self.repo_path(repo_id)?;
        self.apply_check(repo_id, check_repo(&path))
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
            m.set_active_repo(&r1.id).unwrap().expect("active tab changed").run();
            (r1, r2, rg)
        };
        let gone_path = p(&gone);
        drop(gone);
        assert!(!Path::new(&gone_path).exists());

        // Restoring does no I/O on the entries: the vanished repo is still listed.
        let mut restored = RepoManager::with_store(store.clone());
        let ids: Vec<String> = restored.list_repos().into_iter().map(|r| r.id).collect();
        assert_eq!(ids, vec![r1.id.clone(), r2.id.clone(), r_gone.id.clone()]);
        assert!(restored.list_repos().iter().all(|r| !r.missing));
        assert_eq!(restored.get_active_repo_id(), Some(r1.id.clone()));
        assert_eq!(restored.get_repo(&r2.id).unwrap().name, r2.name);

        // Background validation flags it instead of dropping it.
        for (id, path) in restored.list_repos().into_iter().map(|r| (r.id, r.path)) {
            restored.apply_check(&id, check_repo(&path)).unwrap();
        }
        assert!(restored.get_repo(&r_gone.id).unwrap().missing);
        assert!(!restored.get_repo(&r1.id).unwrap().missing);
        assert!(!restored.get_repo(&r1.id).unwrap().branch.is_empty());

        // And it survives the next save.
        restored.set_active_repo(&r2.id).unwrap().expect("active tab changed").run();
        let again = RepoManager::with_store(store);
        assert_eq!(again.list_repos().len(), 3);
        assert_eq!(again.get_active_repo_id(), Some(r2.id));
    }

    #[test]
    fn test_missing_repo_recovers_when_folder_returns() {
        let dir = make_git_repo();
        let mut m = RepoManager::new();
        let r = m.open_repo(p(&dir)).unwrap();
        assert!(m.apply_check(&r.id, None).unwrap().missing);
        assert!(!m.refresh_repo_status(&r.id).unwrap().missing);
    }

    #[test]
    fn test_restore_dedupes_without_touching_disk() {
        let store_dir = tempfile::tempdir().unwrap();
        let store = store_dir.path().join("open_repos.json");
        let (a, b) = if cfg!(windows) {
            (r"Z:\Not\Mounted\Repo", r"z:/not/mounted/repo/")
        } else {
            ("/not/mounted/repo", "/not/mounted/repo/")
        };
        let json = serde_json::json!({
            "repos": [{ "id": "1", "path": a }, { "id": "2", "path": b }],
            "active_id": "2"
        });
        std::fs::write(&store, json.to_string()).unwrap();
        let m = RepoManager::with_store(store);
        let repos = m.list_repos();
        assert_eq!(repos.len(), 1);
        assert_eq!(repos[0].id, "1");
        assert_eq!(repos[0].name.to_lowercase(), "repo");
        assert_eq!(m.get_active_repo_id().as_deref(), Some("1"));
    }

    #[test]
    fn test_stale_persist_job_never_overwrites_newer_one() {
        let store_dir = tempfile::tempdir().unwrap();
        let store = store_dir.path().join("open_repos.json");
        let d1 = make_git_repo();
        let d2 = make_git_repo();
        let mut m = RepoManager::with_store(store.clone());
        let (r1, old_job) = m.insert(RepoManager::probe(&p(&d1)).unwrap());
        let (_r2, new_job) = m.insert(RepoManager::probe(&p(&d2)).unwrap());
        new_job.unwrap().run();
        old_job.unwrap().run();
        let restored = RepoManager::with_store(store);
        assert_eq!(restored.list_repos().len(), 2);
        assert_ne!(restored.get_active_repo_id(), Some(r1.id));
    }

    #[test]
    fn test_missing_flag_serializes_for_frontend() {
        let dir = make_git_repo();
        let mut m = RepoManager::new();
        let r = m.open_repo(p(&dir)).unwrap();
        let v = serde_json::to_value(&r).unwrap();
        assert_eq!(v["missing"], serde_json::json!(false));
        assert!(v.get("key").is_none());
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
        let st = check_repo(&p(&dir)).unwrap();
        assert_eq!(st.staged_count, 1);
        assert!(st.is_dirty);
        assert!(!st.branch.is_empty() && st.branch != "HEAD");
        assert!(check_repo(&dir.path().join("nope").to_string_lossy()).is_none());
    }

    #[test]
    fn test_status_counts_untracked_and_conflicted_like_staging_panel() {
        let dir = tempfile::tempdir().unwrap();
        let p = p(&dir);
        let git = |args: &[&str]| {
            std::process::Command::new("git").args(args).current_dir(&p).output().unwrap();
        };
        git(&["init", "--initial-branch=main"]);
        git(&["config", "user.email", "t@t.com"]);
        git(&["config", "user.name", "T"]);
        git(&["config", "core.autocrlf", "false"]);
        std::fs::write(dir.path().join("c.txt"), "base\n").unwrap();
        std::fs::write(dir.path().join("m.txt"), "m\n").unwrap();
        git(&["add", "."]);
        git(&["commit", "-m", "base"]);
        git(&["checkout", "-b", "side"]);
        std::fs::write(dir.path().join("c.txt"), "side\n").unwrap();
        git(&["commit", "-am", "side"]);
        git(&["checkout", "main"]);
        std::fs::write(dir.path().join("c.txt"), "main\n").unwrap();
        git(&["commit", "-am", "main"]);
        git(&["merge", "side"]);
        std::fs::write(dir.path().join("m.txt"), "changed\n").unwrap();
        std::fs::create_dir_all(dir.path().join("newdir")).unwrap();
        std::fs::write(dir.path().join("newdir/a.txt"), "a").unwrap();
        std::fs::write(dir.path().join("newdir/b.txt"), "b").unwrap();

        let st = check_repo(&p).unwrap();
        assert_eq!(st.conflicted_count, 1);
        assert_eq!(st.unstaged_count, 1, "conflicted file is not counted as modified");
        assert_eq!(st.untracked_count, 2, "untracked files are counted one by one");
        assert!(st.is_dirty);

        let status = crate::git::GitEngine::get_status(&p).unwrap();
        assert_eq!(status.untracked.len() as u32, st.untracked_count);
        assert_eq!(status.unstaged.len() as u32, st.unstaged_count);
        assert_eq!(status.conflicted.len() as u32, st.conflicted_count);
    }
}
