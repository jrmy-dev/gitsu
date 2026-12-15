//! One filesystem watcher per open repository. Events are filtered (Git internals other than
//! HEAD / index / refs / operation state, ignored build folders), debounced, then the
//! repository status and refs are compared with the last snapshot: only a real change updates
//! the tab and emits `repo-changed`, so the UI never reloads for noise.

use notify::{EventKind, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

use crate::repo_manager::{check_repo, ManagedRepo, RepoStatus};
use crate::util::lock;

/// Quiet period after the last relevant event before the status is checked.
const QUIET: Duration = Duration::from_millis(300);
/// Continuous churn (a build writing files) still gets a check this often.
const MAX_WAIT: Duration = Duration::from_secs(3);
/// While a Gitsu operation holds the repository lock, the check waits this long and retries.
const BUSY_RETRY: Duration = Duration::from_millis(500);
/// Events delivered this long after a Gitsu write operation finished still belong to it (OS
/// delivery latency). Kept short: a later event is an external change the UI must reload for.
const OP_GRACE: Duration = Duration::from_millis(150);
/// inotify needs one watch per directory: above this many, poll instead of exhausting the
/// user's watch limit. Native recursive watchers (Windows, macOS) have no such cost.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const MAX_WATCHED_DIRS: usize = 20_000;
/// Distinct paths of one batch checked against `.gitignore`; beyond that the batch counts as
/// relevant (the status comparison still decides).
const MAX_IGNORE_CHECKS: usize = 64;

/// Build output and dependency folders: events inside them are dropped when the folder is
/// ignored by Git (checked once per folder).
const HEAVY_DIRS: &[&str] = &["node_modules", "target", "dist", "build", "out", ".venv", "venv", "__pycache__", ".next", ".gradle", "bin", "obj"];

// ── Event filtering (pure) ──────────────────────────────────────────────────

/// Whether a path inside a git directory (`.git`, a linked worktree's gitdir or the common
/// dir), relative to it, can change what the UI shows.
pub(crate) fn git_path_relevant(rel: &Path) -> bool {
    let parts: Vec<&str> = rel
        .components()
        .filter_map(|c| match c {
            Component::Normal(s) => s.to_str(),
            _ => None,
        })
        .collect();
    let Some(first) = parts.first() else { return false };
    if parts.last().is_some_and(|l| l.ends_with(".lock")) {
        return false;
    }
    match *first {
        "HEAD" | "index" | "packed-refs" | "config" | "MERGE_HEAD" | "CHERRY_PICK_HEAD" | "REVERT_HEAD" | "REBASE_HEAD" => parts.len() == 1,
        "refs" | "rebase-merge" | "rebase-apply" | "sequencer" => true,
        _ => false,
    }
}

/// Where an event path falls for a repository.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum PathClass {
    /// Not worth a status check.
    Ignore,
    /// Git state (HEAD, index, refs…).
    Git,
    /// A working-tree file; `heavy` is the build/dependency folder prefix it lies in, if any.
    Worktree { rel: PathBuf, heavy: Option<PathBuf> },
}

/// Classifies `path` against the working tree and the git directories of a repository.
pub(crate) fn classify(path: &Path, workdir: &Path, git_dirs: &[PathBuf]) -> PathClass {
    for dir in git_dirs {
        if let Ok(rel) = path.strip_prefix(dir) {
            return if git_path_relevant(rel) { PathClass::Git } else { PathClass::Ignore };
        }
    }
    let Ok(rel) = path.strip_prefix(workdir) else { return PathClass::Ignore };
    let mut prefix = PathBuf::new();
    for c in rel.components() {
        let Component::Normal(name) = c else { return PathClass::Ignore };
        // A nested repository's own .git (submodule) or a stray one: its internals are noise.
        if name == ".git" {
            return PathClass::Ignore;
        }
        prefix.push(name);
        if name.to_str().is_some_and(|n| HEAVY_DIRS.contains(&n)) {
            return PathClass::Worktree { rel: rel.to_path_buf(), heavy: Some(prefix) };
        }
    }
    if rel.as_os_str().is_empty() {
        return PathClass::Ignore;
    }
    PathClass::Worktree { rel: rel.to_path_buf(), heavy: None }
}

/// Debounce state: due `QUIET` after the last event, or `MAX_WAIT` after the first one;
/// `postpone` (repository busy) moves the check to a fixed later time.
#[derive(Debug, Clone)]
pub(crate) struct Debouncer {
    quiet: Duration,
    max_wait: Duration,
    first: Option<Instant>,
    last: Option<Instant>,
    retry_at: Option<Instant>,
}

impl Debouncer {
    pub fn new(quiet: Duration, max_wait: Duration) -> Self {
        Debouncer { quiet, max_wait, first: None, last: None, retry_at: None }
    }

    pub fn note(&mut self, now: Instant) {
        self.first.get_or_insert(now);
        self.last = Some(now);
    }

    #[cfg(test)]
    pub fn pending(&self) -> bool {
        self.last.is_some()
    }

    /// When the pending check is due, or None when nothing is pending.
    pub fn deadline(&self) -> Option<Instant> {
        let (first, last) = (self.first?, self.last?);
        Some(self.retry_at.unwrap_or_else(|| (last + self.quiet).min(first + self.max_wait)))
    }

    /// Time of the last relevant event of the pending check.
    pub fn last_event(&self) -> Option<Instant> {
        self.last
    }

    pub fn due(&self, now: Instant) -> bool {
        self.deadline().is_some_and(|d| now >= d)
    }

    pub fn postpone(&mut self, now: Instant, delay: Duration) {
        self.retry_at = Some(now + delay);
    }

    pub fn clear(&mut self) {
        *self = Debouncer::new(self.quiet, self.max_wait);
    }
}

/// Number of directories under `root` (`root` included), counting at most `cap`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn count_dirs(root: &Path, cap: usize) -> usize {
    let mut count = 0;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        count += 1;
        if count >= cap {
            return cap;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            // Symlinked folders are not followed by the watcher either.
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                stack.push(entry.path());
            }
        }
    }
    count
}

/// Whether the changes of a due check come only from Gitsu write operations that finished since
/// the last check (`writes` moved on and the last event arrived at most `OP_GRACE` after the
/// last one finished). Their caller already reloads the active tab's views.
pub(crate) fn caused_by_operation(seen_writes: u64, writes: u64, finished: Option<Instant>, last_event: Option<Instant>) -> bool {
    writes != seen_writes
        && match (finished, last_event) {
            (Some(f), Some(e)) => e <= f + OP_GRACE,
            (Some(_), None) => true,
            (None, _) => false,
        }
}

// ── Snapshot ────────────────────────────────────────────────────────────────

/// What a change must alter to be reported: the tab status plus every ref and the operation state.
#[derive(Debug, Clone, PartialEq)]
struct Snapshot {
    status: Option<RepoStatus>,
    refs: u64,
}

fn refs_fingerprint(path: &str) -> u64 {
    let mut h = DefaultHasher::new();
    let Ok(repo) = git2::Repository::open(path) else { return 0 };
    (repo.state() as i32).hash(&mut h);
    if let Ok(head) = repo.find_reference("HEAD") {
        head.symbolic_target().hash(&mut h);
        head.target().map(|o| o.to_string()).hash(&mut h);
    }
    if let Ok(refs) = repo.references() {
        for r in refs.flatten() {
            r.name().hash(&mut h);
            r.target().map(|o| o.to_string()).hash(&mut h);
            r.symbolic_target().hash(&mut h);
        }
    }
    h.finish()
}

fn snapshot(path: &str) -> Snapshot {
    Snapshot { status: check_repo(path), refs: refs_fingerprint(path) }
}

// ── Watch manager ───────────────────────────────────────────────────────────

/// State of one repository's watcher, returned to the UI.
#[derive(Debug, Clone, Serialize)]
pub struct WatchState {
    pub repo_id: String,
    pub watching: bool,
    /// Why the repository is polled instead (watcher unavailable, too many folders…).
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
struct RepoChanged {
    repo_id: String,
    repo: ManagedRepo,
    /// Only a Gitsu operation changed the repository: its caller already reloads the views
    /// of the active tab, so only the tab status needs updating.
    own: bool,
}

struct Watch {
    path: String,
    state: WatchState,
    stop: Arc<AtomicBool>,
    // Dropping the watcher closes the channel, which ends the debounce thread.
    _watcher: Option<notify::RecommendedWatcher>,
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

#[derive(Default)]
pub struct WatchManager {
    watches: Mutex<HashMap<String, Watch>>,
}

struct Layout {
    workdir: PathBuf,
    git_dirs: Vec<PathBuf>,
}

fn layout_of(path: &str) -> Result<Layout, String> {
    let repo = git2::Repository::open(path).map_err(crate::error::user_error)?;
    let workdir = repo.workdir().ok_or("Bare repositories are not watched")?.to_path_buf();
    let git_dir = repo.path().to_path_buf();
    let common = match std::fs::read_to_string(git_dir.join("commondir")) {
        Ok(rel) => git_dir.join(rel.trim()),
        Err(_) => git_dir.clone(),
    };
    // No `\\?\` prefix: event paths are built from the watched roots and compared by component.
    let canon = |p: &Path| PathBuf::from(crate::repo_manager::normalize_path(&p.to_string_lossy()));
    let workdir = canon(&workdir);
    let mut git_dirs = vec![canon(&git_dir)];
    let common = canon(&common);
    if !git_dirs.contains(&common) {
        git_dirs.push(common);
    }
    Ok(Layout { workdir, git_dirs })
}

impl WatchManager {
    /// Makes the set of watched repositories match `repos` ((id, path) of the open tabs whose
    /// folder exists): watchers of closed tabs are dropped, new ones started.
    pub fn sync(&self, app: &tauri::AppHandle, repos: Vec<(String, String)>) -> Vec<WatchState> {
        let wanted: HashMap<String, String> = repos.into_iter().collect();
        let mut watches = lock(&self.watches);
        watches.retain(|id, w| wanted.get(id).is_some_and(|p| *p == w.path));
        for (id, path) in &wanted {
            if !watches.contains_key(id) {
                let watch = start(app.clone(), id.clone(), path.clone());
                watches.insert(id.clone(), watch);
            }
        }
        watches.values().map(|w| w.state.clone()).collect()
    }
}

fn polled(id: &str, path: &str, stop: Arc<AtomicBool>, reason: String) -> Watch {
    tracing::info!(repo = %path, %reason, "polling instead of watching");
    Watch {
        path: path.to_string(),
        state: WatchState { repo_id: id.to_string(), watching: false, reason: Some(reason) },
        stop,
        _watcher: None,
    }
}

/// Called with the new status when the watcher finds a change, and whether only a Gitsu
/// operation made it.
type OnChange = Box<dyn Fn(Option<RepoStatus>, bool) + Send>;

fn start(app: tauri::AppHandle, id: String, path: String) -> Watch {
    let stop = Arc::new(AtomicBool::new(false));
    if crate::wsl::is_wsl_path(&path) {
        return polled(&id, &path, stop, "Folders inside WSL do not report changes to Windows".into());
    }
    let thread_id = id.clone();
    let on_change: OnChange = Box::new(move |status, own| {
        let state = app.state::<crate::AppState>();
        let Ok(repo) = lock(&state.repo_manager).apply_check(&thread_id, status) else { return };
        let _ = app.emit("repo-changed", RepoChanged { repo_id: thread_id.clone(), repo, own });
    });
    match watch_repo(&path, stop.clone(), on_change) {
        Ok(watcher) => Watch {
            path,
            state: WatchState { repo_id: id, watching: true, reason: None },
            stop,
            _watcher: Some(watcher),
        },
        Err(reason) => polled(&id, &path, stop, reason),
    }
}

/// Watches the repository at `path` and calls `on_change` for each external change, until
/// `stop` is set or the returned watcher is dropped. Err: why it cannot be watched.
fn watch_repo(path: &str, stop: Arc<AtomicBool>, on_change: OnChange) -> Result<notify::RecommendedWatcher, String> {
    let layout = layout_of(path)?;
    #[cfg(target_os = "linux")]
    {
        let dirs = count_dirs(&layout.workdir, MAX_WATCHED_DIRS);
        if dirs >= MAX_WATCHED_DIRS {
            return Err(format!("More than {} folders to watch", MAX_WATCHED_DIRS));
        }
    }

    let (tx, rx) = mpsc::channel::<Vec<PathBuf>>();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let paths = match res {
            Ok(event) if matches!(event.kind, EventKind::Access(_)) => return,
            // An empty batch means "something changed, paths unknown" (overflow, rescan).
            Ok(event) if event.need_rescan() => Vec::new(),
            Ok(event) => event.paths,
            Err(_) => Vec::new(),
        };
        let _ = tx.send(paths);
    })
    .map_err(|e| format!("File watcher unavailable: {}", e))?;
    let mut roots = vec![layout.workdir.clone()];
    roots.extend(layout.git_dirs.iter().filter(|d| !d.starts_with(&layout.workdir)).cloned());
    for root in &roots {
        watcher
            .watch(root, RecursiveMode::Recursive)
            .map_err(|e| format!("Cannot watch {}: {}", root.display(), e))?;
    }

    let thread_path = path.to_string();
    std::thread::Builder::new()
        .name("gitsu-watch".into())
        .spawn(move || debounce_loop(thread_path, layout, rx, stop, on_change))
        .map_err(|e| format!("File watcher unavailable: {}", e))?;
    Ok(watcher)
}

/// Drops events in Git-ignored build folders; `heavy_cache` remembers each folder's verdict
/// until a `.gitignore` changes.
fn batch_relevant(
    paths: &[PathBuf],
    layout: &Layout,
    repo_path: &str,
    heavy_cache: &mut HashMap<PathBuf, bool>,
) -> bool {
    if paths.is_empty() {
        return true;
    }
    let mut worktree: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();
    let mut seen = HashSet::new();
    for p in paths {
        match classify(p, &layout.workdir, &layout.git_dirs) {
            PathClass::Git => return true,
            PathClass::Ignore => {}
            PathClass::Worktree { rel, heavy } => {
                if rel.file_name().is_some_and(|n| n == ".gitignore") {
                    heavy_cache.clear();
                }
                if seen.insert(rel.clone()) {
                    worktree.push((rel, heavy));
                }
            }
        }
    }
    if worktree.is_empty() {
        return false;
    }
    if worktree.len() > MAX_IGNORE_CHECKS {
        return true;
    }
    let Ok(repo) = git2::Repository::open(repo_path) else { return true };
    worktree.iter().any(|(rel, heavy)| match heavy {
        Some(prefix) => {
            let ignored = *heavy_cache
                .entry(prefix.clone())
                .or_insert_with(|| {
                    // Trailing slash: a directory, so `node_modules/` patterns match.
                    let dir = format!("{}/", prefix.to_string_lossy().replace('\\', "/"));
                    repo.is_path_ignored(dir).unwrap_or(false)
                });
            !ignored
        }
        None => !repo.is_path_ignored(rel).unwrap_or(false),
    })
}

fn debounce_loop(path: String, layout: Layout, rx: mpsc::Receiver<Vec<PathBuf>>, stop: Arc<AtomicBool>, on_change: OnChange) {
    let repo_lock = crate::commands::write_lock(&path);
    let mut seen_writes = repo_lock.last_write().0;
    let mut last = snapshot(&path);
    let mut debouncer = Debouncer::new(QUIET, MAX_WAIT);
    let mut heavy_cache: HashMap<PathBuf, bool> = HashMap::new();
    loop {
        let received = match debouncer.deadline() {
            Some(deadline) => match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(paths) => Some(paths),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => return,
            },
            None => match rx.recv() {
                Ok(paths) => Some(paths),
                Err(_) => return,
            },
        };
        if stop.load(Ordering::Relaxed) {
            return;
        }
        if let Some(mut paths) = received {
            // Drain what is already queued so a burst is classified in one batch.
            while let Ok(more) = rx.try_recv() {
                if more.is_empty() {
                    paths.clear();
                    break;
                }
                paths.extend(more);
            }
            if batch_relevant(&paths, &layout, &path, &mut heavy_cache) {
                debouncer.note(Instant::now());
            }
        }
        if !debouncer.due(Instant::now()) {
            continue;
        }
        // A Gitsu operation is rewriting the repository: check once it is done.
        if repo_lock.is_busy() {
            debouncer.postpone(Instant::now(), BUSY_RETRY);
            continue;
        }
        let (writes, finished) = repo_lock.last_write();
        let own = caused_by_operation(seen_writes, writes, finished, debouncer.last_event());
        seen_writes = writes;
        debouncer.clear();
        let current = snapshot(&path);
        if current == last {
            continue;
        }
        last = current.clone();
        // Even a Gitsu operation's change updates the tab: the caller only refreshes the
        // active tab (a library fetch on a background tab would leave it stale).
        on_change(current.status, own);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_internal_paths() {
        for p in ["HEAD", "index", "packed-refs", "MERGE_HEAD", "refs/heads/main", "refs/remotes/origin/x", "rebase-merge/done", "config"] {
            assert!(git_path_relevant(Path::new(p)), "{p}");
        }
        for p in ["objects/ab/cdef", "logs/HEAD", "FETCH_HEAD", "ORIG_HEAD", "index.lock", "refs/heads/main.lock", "hooks/pre-commit", "worktrees/wt/HEAD", "HEAD/x"] {
            assert!(!git_path_relevant(Path::new(p)), "{p}");
        }
    }

    #[test]
    fn classify_paths() {
        let wd = PathBuf::from("/r");
        let gd = vec![PathBuf::from("/r/.git"), PathBuf::from("/main/.git")];
        assert_eq!(classify(Path::new("/r/.git/index"), &wd, &gd), PathClass::Git);
        assert_eq!(classify(Path::new("/r/.git/objects/aa/bb"), &wd, &gd), PathClass::Ignore);
        assert_eq!(classify(Path::new("/main/.git/refs/heads/x"), &wd, &gd), PathClass::Git);
        assert_eq!(classify(Path::new("/elsewhere/file"), &wd, &gd), PathClass::Ignore);
        assert_eq!(classify(Path::new("/r"), &wd, &gd), PathClass::Ignore);
        assert_eq!(classify(Path::new("/r/sub/.git/HEAD"), &wd, &gd), PathClass::Ignore);
        assert_eq!(
            classify(Path::new("/r/src/main.rs"), &wd, &gd),
            PathClass::Worktree { rel: PathBuf::from("src/main.rs"), heavy: None }
        );
        assert_eq!(
            classify(Path::new("/r/web/node_modules/a/index.js"), &wd, &gd),
            PathClass::Worktree { rel: PathBuf::from("web/node_modules/a/index.js"), heavy: Some(PathBuf::from("web/node_modules")) }
        );
    }

    #[test]
    fn debounce_waits_for_quiet_then_caps_wait() {
        let t0 = Instant::now();
        let ms = Duration::from_millis;
        let mut d = Debouncer::new(ms(300), ms(3000));
        assert!(!d.pending() && d.deadline().is_none() && !d.due(t0));
        d.note(t0);
        assert!(!d.due(t0 + ms(299)));
        d.note(t0 + ms(200));
        assert!(!d.due(t0 + ms(400)));
        assert!(d.due(t0 + ms(500)));
        // Continuous churn: events every 100 ms never leave a quiet gap, the cap fires.
        let mut d = Debouncer::new(ms(300), ms(3000));
        for i in 0..40 {
            d.note(t0 + ms(i * 100));
        }
        assert_eq!(d.deadline(), Some(t0 + ms(3000)));
        d.clear();
        assert!(!d.pending());
        d.note(t0);
        d.postpone(t0 + ms(400), ms(500));
        assert!(!d.due(t0 + ms(800)));
        assert!(d.due(t0 + ms(900)));
    }

    #[test]
    fn dir_count_is_capped() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..5 {
            std::fs::create_dir_all(dir.path().join(format!("d{i}/sub"))).unwrap();
        }
        std::fs::write(dir.path().join("f.txt"), "x").unwrap();
        assert_eq!(count_dirs(dir.path(), 1000), 11);
        assert_eq!(count_dirs(dir.path(), 4), 4);
    }

    #[test]
    fn ignored_heavy_folders_are_dropped() {
        let dir = tempfile::tempdir().unwrap();
        git2::Repository::init(dir.path()).unwrap();
        std::fs::write(dir.path().join(".gitignore"), "node_modules/\n*.log\n").unwrap();
        let path = dir.path().to_string_lossy().into_owned();
        let layout = layout_of(&path).unwrap();
        let wd = layout.workdir.clone();
        let mut cache = HashMap::new();
        assert!(!batch_relevant(&[wd.join("node_modules/a/b.js")], &layout, &path, &mut cache));
        assert_eq!(cache.get(Path::new("node_modules")), Some(&true));
        assert!(!batch_relevant(&[wd.join("debug.log")], &layout, &path, &mut cache));
        // `target` is not ignored here: its changes are real.
        assert!(batch_relevant(&[wd.join("target/out.bin")], &layout, &path, &mut cache));
        assert!(batch_relevant(&[wd.join("src/a.rs")], &layout, &path, &mut cache));
        assert!(!batch_relevant(&[layout.git_dirs[0].join("objects/aa/bb")], &layout, &path, &mut cache));
        assert!(batch_relevant(&[layout.git_dirs[0].join("HEAD")], &layout, &path, &mut cache));
        assert!(batch_relevant(&[], &layout, &path, &mut cache));
        // Editing .gitignore forgets the folder verdicts.
        batch_relevant(&[wd.join(".gitignore")], &layout, &path, &mut cache);
        assert!(cache.is_empty());
    }

    #[test]
    fn snapshot_changes_with_refs_and_status() {
        let dir = tempfile::tempdir().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        let path = dir.path().to_string_lossy().into_owned();
        let sig = git2::Signature::now("T", "t@t").unwrap();
        let tree = repo.find_tree(repo.index().unwrap().write_tree().unwrap()).unwrap();
        let c = repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[]).unwrap();
        let a = snapshot(&path);
        assert_eq!(a, snapshot(&path));
        repo.reference("refs/tags/v1", c, false, "tag").unwrap();
        let b = snapshot(&path);
        assert_ne!(a, b);
        std::fs::write(dir.path().join("new.txt"), "x").unwrap();
        assert_ne!(b, snapshot(&path));
    }
    #[test]
    fn operation_changes_are_recognized() {
        let t0 = Instant::now();
        let ms = Duration::from_millis;
        assert!(!caused_by_operation(3, 3, Some(t0), Some(t0)), "no write since the last check");
        assert!(caused_by_operation(3, 4, Some(t0), Some(t0 - ms(50))), "events during the operation");
        assert!(caused_by_operation(3, 4, Some(t0), Some(t0 + ms(100))), "events delivered just after it");
        assert!(!caused_by_operation(3, 4, Some(t0), Some(t0 + ms(400))), "an external change shortly after it");
        assert!(!caused_by_operation(3, 4, Some(t0), Some(t0 + ms(5000))), "an external change much later");
        assert!(!caused_by_operation(3, 4, None, Some(t0)));
    }

    /// Waits up to 10 s for `cond`.
    fn wait_for(cond: impl Fn() -> bool) -> bool {
        let until = Instant::now() + Duration::from_secs(10);
        while Instant::now() < until {
            if cond() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        cond()
    }

    #[test]
    fn watcher_reports_external_changes_but_not_gitsu_operations() {
        let dir = tempfile::tempdir().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        std::fs::write(dir.path().join("a.txt"), "1\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("a.txt")).unwrap();
        index.write().unwrap();
        let sig = git2::Signature::now("T", "t@t").unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[]).unwrap();
        let path = crate::repo_manager::normalize_path(&dir.path().to_string_lossy());

        let changes: Arc<Mutex<Vec<Option<RepoStatus>>>> = Arc::default();
        let owns: Arc<Mutex<Vec<bool>>> = Arc::default();
        let (sink, own_sink) = (changes.clone(), owns.clone());
        let stop = Arc::new(AtomicBool::new(false));
        let watcher = watch_repo(&path, stop.clone(), Box::new(move |s, own| {
            lock(&sink).push(s);
            lock(&own_sink).push(own);
        }))
        .unwrap();
        let count = || lock(&changes).len();
        std::thread::sleep(Duration::from_millis(500));

        std::fs::write(dir.path().join("a.txt"), "2\n").unwrap();
        assert!(wait_for(|| count() == 1), "external edit reported");
        assert_eq!(lock(&changes)[0].as_ref().unwrap().unstaged_count, 1);

        std::fs::write(dir.path().join("a.txt"), "2\n3\n").unwrap();
        assert!(wait_for(|| count() == 2), "editing the modified file again is reported");

        // A Gitsu operation still updates the tab (a background tab has no other refresh),
        // marked as its own so the active tab's views are not reloaded twice.
        crate::commands::write_lock(&path).run(|| crate::git::GitEngine::stage_file(&path, "a.txt").unwrap());
        assert!(wait_for(|| count() == 3), "the operation's change updates the tab");
        assert_eq!(lock(&changes)[2].as_ref().unwrap().staged_count, 1);
        assert_eq!(*lock(&owns), [false, false, true]);
        std::thread::sleep(Duration::from_secs(1));
        assert_eq!(count(), 3, "reported once");

        std::fs::write(dir.path().join("b.txt"), "new").unwrap();
        assert!(wait_for(|| count() == 4), "later external change reported");
        assert_eq!(lock(&changes)[3].as_ref().unwrap().untracked_count, 1);

        // An external change right after an operation is not taken for the operation's.
        crate::commands::write_lock(&path).run(|| crate::git::GitEngine::stage_file(&path, "b.txt").unwrap());
        std::thread::sleep(Duration::from_millis(400));
        std::fs::write(dir.path().join("c.txt"), "external").unwrap();
        assert!(wait_for(|| lock(&changes).last().and_then(|s| s.as_ref()).is_some_and(|s| s.untracked_count == 1 && s.staged_count == 2)));
        let owns_now = lock(&owns).clone();
        assert_eq!(owns_now.last(), Some(&false), "external change within a second of an operation: {:?}", owns_now);
        stop.store(true, Ordering::Relaxed);
        drop(watcher);
    }
}
