//! Repository management view support: project folders scanned for repositories (depth cap,
//! heavy and hidden folders skipped, cancellable, cached), lazy per-repository summaries.

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use crate::util::lock;

pub const DEFAULT_SCAN_DEPTH: usize = 4;
pub const MAX_SCAN_DEPTH: usize = 8;
/// A scan stops after visiting this many folders (a home folder full of dependencies).
const MAX_VISITED: usize = 50_000;

/// Folders never searched: dependencies, build output, VCS internals, system folders.
const SKIP_DIRS: &[&str] = &[
    "node_modules", "target", "dist", "build", "out", "vendor", "bower_components", "__pycache__", "venv",
    "Library", "AppData", "Applications", "$RECYCLE.BIN", "System Volume Information", "Windows", "Program Files",
    "Program Files (x86)", "ProgramData",
];

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FoundRepo {
    pub path: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FolderScan {
    pub folder: String,
    pub repos: Vec<FoundRepo>,
    /// The scan stopped early (folder limit reached or cancelled): results are partial.
    pub truncated: bool,
    pub error: Option<String>,
    /// Unix seconds when the folder was scanned (cached results keep their time).
    pub scanned_at: u64,
}

fn skipped(name: &str) -> bool {
    name.starts_with('.') || SKIP_DIRS.iter().any(|s| s.eq_ignore_ascii_case(name))
}

/// Repositories under `root` (`root` included) down to `max_depth` folder levels. A folder
/// holding `.git` is a repository and is not searched further (submodules and nested
/// checkouts belong to it). Symlinks are not followed.
pub fn scan(root: &Path, max_depth: usize, cancelled: &dyn Fn() -> bool) -> (Vec<FoundRepo>, bool) {
    let mut found = Vec::new();
    let mut stack: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    let mut visited = 0usize;
    let mut seen = HashSet::new();
    while let Some((dir, depth)) = stack.pop() {
        if cancelled() || visited >= MAX_VISITED {
            sort_found(&mut found);
            return (found, true);
        }
        visited += 1;
        if dir.join(".git").exists() {
            let path = crate::repo_manager::normalize_path(&dir.to_string_lossy());
            if seen.insert(crate::repo_manager::path_key(&path)) {
                let name = dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.clone());
                found.push(FoundRepo { path, name });
            }
            continue;
        }
        if depth >= max_depth {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        let mut children: Vec<PathBuf> = entries
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .filter(|e| !skipped(&e.file_name().to_string_lossy()))
            .map(|e| e.path())
            .collect();
        // Reverse so the stack pops them in name order.
        children.sort();
        children.reverse();
        stack.extend(children.into_iter().map(|c| (c, depth + 1)));
    }
    sort_found(&mut found);
    (found, false)
}

fn sort_found(found: &mut [FoundRepo]) {
    found.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.path.cmp(&b.path)));
}

// ── Cache and cancellation ──────────────────────────────────────────────────

fn cache() -> &'static Mutex<HashMap<(String, usize), FolderScan>> {
    static CACHE: OnceLock<Mutex<HashMap<(String, usize), FolderScan>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

fn running() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static RUNNING: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    RUNNING.get_or_init(Default::default)
}

pub fn cancel_scan(scan_id: &str) {
    if let Some(flag) = lock(running()).get(scan_id) {
        flag.store(true, Ordering::Relaxed);
    }
}

fn now() -> u64 {
    chrono::Utc::now().timestamp().max(0) as u64
}

/// Scans each folder (or returns its cached result unless `refresh`). Folders are scanned one
/// after the other; a cancelled scan returns what it found so far, marked truncated, uncached.
pub fn scan_folders(folders: &[String], max_depth: usize, refresh: bool, scan_id: &str) -> Vec<FolderScan> {
    let depth = max_depth.clamp(1, MAX_SCAN_DEPTH);
    let flag = Arc::new(AtomicBool::new(false));
    lock(running()).insert(scan_id.to_string(), flag.clone());
    let cancelled = || flag.load(Ordering::Relaxed);
    let mut out = Vec::new();
    for folder in folders {
        let normalized = crate::repo_manager::normalize_path(folder);
        let key = (crate::repo_manager::path_key(&normalized), depth);
        if !refresh {
            if let Some(hit) = lock(cache()).get(&key).cloned() {
                out.push(hit);
                continue;
            }
        }
        let path = Path::new(&normalized);
        let result = if !path.is_dir() {
            FolderScan { folder: normalized.clone(), repos: Vec::new(), truncated: false, error: Some("Folder not found".into()), scanned_at: now() }
        } else {
            let (repos, truncated) = scan(path, depth, &cancelled);
            FolderScan { folder: normalized.clone(), repos, truncated, error: None, scanned_at: now() }
        };
        if !cancelled() && result.error.is_none() {
            lock(cache()).insert(key, result.clone());
        }
        out.push(result);
    }
    lock(running()).remove(scan_id);
    out
}

// ── Summaries ───────────────────────────────────────────────────────────────

/// Branch and status of a repository that may not be open in a tab.
#[derive(Debug, Clone, Serialize)]
pub struct RepoSummary {
    pub path: String,
    /// The folder exists and is a repository.
    pub available: bool,
    pub branch: String,
    pub dirty: bool,
    pub changes: u32,
    pub ahead: u64,
    pub behind: u64,
    pub last_fetch: Option<u64>,
    /// Configured remotes, so the UI can tell "never fetched" from "nothing to fetch from".
    pub remotes: u32,
}

fn remote_count(path: &str) -> u32 {
    git2::Repository::open(path).and_then(|r| r.remotes().map(|l| l.len() as u32)).unwrap_or(0)
}

pub fn summary(path: &str) -> RepoSummary {
    match crate::repo_manager::check_repo(path) {
        Some(s) => RepoSummary {
            path: path.to_string(),
            available: true,
            branch: s.branch,
            dirty: s.is_dirty,
            changes: s.staged_count + s.unstaged_count + s.untracked_count + s.conflicted_count,
            ahead: s.ahead,
            behind: s.behind,
            last_fetch: s.last_fetch,
            remotes: remote_count(path),
        },
        None => RepoSummary { path: path.to_string(), available: false, branch: String::new(), dirty: false, changes: 0, ahead: 0, behind: 0, last_fetch: None, remotes: 0 },
    }
}

/// Opens a folder in the system file manager.
pub fn reveal(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    if !p.is_dir() {
        return Err(format!("Folder not found: {}", path));
    }
    let program = if cfg!(windows) {
        "explorer"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    std::process::Command::new(program)
        .arg(p)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Cannot open the file manager: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        git2::Repository::init(dir).unwrap();
    }

    #[test]
    fn scan_respects_depth_and_skips_heavy_and_hidden_folders() {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        repo(&r.join("a"));
        repo(&r.join("group/b"));
        repo(&r.join("group/deep/deeper/c"));
        repo(&r.join("node_modules/pkg"));
        repo(&r.join(".cache/hidden"));
        repo(&r.join("a/nested")); // inside a repository: not listed
        let names = |(found, _): (Vec<FoundRepo>, bool)| found.into_iter().map(|f| f.name).collect::<Vec<_>>();
        assert_eq!(names(scan(r, 2, &|| false)), vec!["a", "b"]);
        assert_eq!(names(scan(r, 4, &|| false)), vec!["a", "b", "c"]);
        let (found, truncated) = scan(r, 4, &|| true);
        assert!(found.is_empty() && truncated);
        // The root itself may be a repository.
        assert_eq!(names(scan(&r.join("a"), 3, &|| false)), vec!["a"]);
    }

    #[test]
    fn folder_scans_are_cached_until_refresh() {
        let root = tempfile::tempdir().unwrap();
        repo(&root.path().join("one"));
        let folder = root.path().to_string_lossy().into_owned();
        let first = scan_folders(std::slice::from_ref(&folder), 3, false, "s1");
        assert_eq!(first[0].repos.len(), 1);
        repo(&root.path().join("two"));
        assert_eq!(scan_folders(std::slice::from_ref(&folder), 3, false, "s2")[0].repos.len(), 1, "cached");
        assert_eq!(scan_folders(std::slice::from_ref(&folder), 3, true, "s3")[0].repos.len(), 2, "refreshed");
        let missing = scan_folders(&[root.path().join("nope").to_string_lossy().into_owned()], 3, false, "s4");
        assert_eq!(missing[0].error.as_deref(), Some("Folder not found"));
    }

    #[test]
    fn summary_of_repository_and_missing_folder() {
        let root = tempfile::tempdir().unwrap();
        repo(&root.path().join("r"));
        std::fs::write(root.path().join("r/new.txt"), "x").unwrap();
        let s = summary(&root.path().join("r").to_string_lossy());
        assert!(s.available && s.dirty && s.changes == 1);
        assert_eq!(s.remotes, 0);
        git2::Repository::open(root.path().join("r")).unwrap().remote("origin", "https://example.com/r.git").unwrap();
        assert_eq!(summary(&root.path().join("r").to_string_lossy()).remotes, 1);
        let missing = summary(&root.path().join("missing").to_string_lossy());
        assert!(!missing.available && missing.remotes == 0);
    }

    #[test]
    fn pull_all_only_fast_forwards() {
        let root = tempfile::tempdir().unwrap();
        let git = |cwd: &Path, args: &[&str]| {
            let out = std::process::Command::new("git")
                .args(["-c", "user.name=T", "-c", "user.email=t@t", "-c", "init.defaultBranch=main"])
                .args(args)
                .current_dir(cwd)
                .output()
                .unwrap();
            assert!(out.status.success(), "{:?}: {}", args, String::from_utf8_lossy(&out.stderr));
        };
        let r = root.path();
        git(r, &["init", "-q", "--bare", "origin.git"]);
        git(r, &["clone", "-q", "origin.git", "a"]);
        git(&r.join("a"), &["commit", "-q", "--allow-empty", "-m", "one"]);
        git(&r.join("a"), &["push", "-q", "origin", "HEAD:main"]);
        git(r, &["clone", "-q", "origin.git", "b"]);
        git(&r.join("a"), &["commit", "-q", "--allow-empty", "-m", "two"]);
        git(&r.join("a"), &["push", "-q", "origin", "HEAD:main"]);

        let b = r.join("b").to_string_lossy().into_owned();
        assert!(crate::git::GitEngine::pull_fast_forward(&b).unwrap());
        assert!(!crate::git::GitEngine::pull_fast_forward(&b).unwrap(), "already up to date");

        // Diverged: refused, the local commit stays.
        git(&r.join("a"), &["commit", "-q", "--allow-empty", "-m", "three"]);
        git(&r.join("a"), &["push", "-q", "origin", "HEAD:main"]);
        git(&r.join("b"), &["commit", "-q", "--allow-empty", "-m", "local"]);
        let err = crate::git::GitEngine::pull_fast_forward(&b).unwrap_err().to_string();
        assert!(err.contains("not a fast-forward"), "{err}");
        let repo = git2::Repository::open(&b).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.summary(), Some("local"));
    }
}
