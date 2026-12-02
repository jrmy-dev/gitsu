//! Clone with options. libgit2 handles depth, a branch and single-branch clones with transfer
//! progress and cancellation; a shallow clone "since" a date and sparse checkout need the Git
//! CLI (`--shallow-since`, `--sparse`), which runs non-interactively (stored provider tokens
//! only, no prompt) and reports no transfer percentage.

use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct CloneOptions {
    /// Shallow clone with this many commits.
    pub depth: Option<u32>,
    /// Shallow clone of the commits after this date (`YYYY-MM-DD`, Git CLI).
    pub since: Option<String>,
    /// Branch to check out (default: the remote's HEAD).
    pub branch: Option<String>,
    /// Fetch only that branch.
    pub single_branch: bool,
    /// Sparse checkout (cone mode) of these folders (Git CLI); empty = full checkout.
    pub sparse: Vec<String>,
    /// Initialize and update submodules recursively after the clone.
    pub recurse_submodules: bool,
    /// Partial clone without file contents (`--filter=blob:none`, Git CLI).
    pub blobless: bool,
    /// Extra `git clone` flags, one per entry; only the allow-list of `extra_flag_error`.
    pub extra_flags: Vec<String>,
}

/// Why `flag` cannot be passed to `git clone`, or None. Flags are an allow-list in `--name` or
/// `--name=value` form (never a separate value, never a path or a command), because options such
/// as `--upload-pack`, `--config` or `--template` run programs or read arbitrary files.
pub fn extra_flag_error(flag: &str) -> Option<String> {
    let bad = |hint: &str| Some(format!("'{}' is not an allowed clone flag ({})", flag, hint));
    let allowed_hint = "allowed: --no-tags, --no-single-branch, --shallow-submodules, --no-hardlinks, --reject-shallow, --jobs=N, --filter=tree:0, --filter=blob:limit=SIZE";
    if flag.len() > 64 || !flag.is_ascii() || flag.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return bad(allowed_hint);
    }
    match flag {
        "--no-tags" | "--no-single-branch" | "--shallow-submodules" | "--no-hardlinks" | "--reject-shallow" | "--filter=tree:0" => None,
        _ => {
            if let Some(n) = flag.strip_prefix("--jobs=") {
                return match n.parse::<u32>() {
                    Ok(1..=64) => None,
                    _ => bad("--jobs takes a number from 1 to 64"),
                };
            }
            if let Some(size) = flag.strip_prefix("--filter=blob:limit=") {
                let digits = size.trim_end_matches(['k', 'm', 'g', 'K', 'M', 'G']);
                let suffix_len = size.len() - digits.len();
                return if !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()) && digits.len() <= 9 && suffix_len <= 1 {
                    None
                } else {
                    bad("--filter=blob:limit takes a size such as 1m")
                };
            }
            bad(allowed_hint)
        }
    }
}

/// Progress event (`clone-progress`).
#[derive(Debug, Clone, Default, Serialize)]
pub struct CloneProgress {
    pub clone_id: String,
    /// "receiving" | "resolving" | "checkout" | "cli" | "sparse" | "submodules" | "lfs" | "warning"
    pub phase: String,
    pub received_objects: usize,
    pub total_objects: usize,
    pub indexed_deltas: usize,
    pub total_deltas: usize,
    pub received_bytes: usize,
    /// Overall percentage of the current phase, None when unknown (Git CLI phases).
    pub percent: Option<u8>,
    /// "warning" phase: what went wrong after the clone itself succeeded.
    pub message: Option<String>,
}

impl CloneOptions {
    /// Trimmed copy; empty strings become None.
    pub fn normalized(&self) -> CloneOptions {
        let clean = |s: &Option<String>| s.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        CloneOptions {
            depth: self.depth.filter(|d| *d > 0),
            since: clean(&self.since),
            branch: clean(&self.branch),
            single_branch: self.single_branch,
            sparse: self.sparse.iter().map(|s| s.trim().trim_start_matches('/').trim_end_matches('/').to_string()).filter(|s| !s.is_empty()).collect(),
            recurse_submodules: self.recurse_submodules,
            blobless: self.blobless,
            extra_flags: self.extra_flags.iter().map(|f| f.trim().to_string()).filter(|f| !f.is_empty()).collect(),
        }
    }

    /// `--shallow-since`, `--sparse`, `--filter` and extra flags, and a single-branch clone of the
    /// remote's default branch, have no libgit2 equivalent.
    pub fn needs_cli(&self) -> bool {
        self.since.is_some()
            || !self.sparse.is_empty()
            || self.blobless
            || !self.extra_flags.is_empty()
            || (self.single_branch && self.branch.is_none())
    }

    /// `needs_cli`, plus depth on a local repository: libgit2's local transport cannot fetch
    /// shallow.
    pub fn needs_cli_for(&self, url: &str) -> bool {
        self.needs_cli() || (self.depth.is_some() && is_local_url(url))
    }

    pub fn validate(&self) -> Result<(), String> {
        if let Some(d) = self.depth {
            if d > 1_000_000 {
                return Err("Depth must be between 1 and 1,000,000".into());
            }
        }
        if let Some(since) = &self.since {
            chrono::NaiveDate::parse_from_str(since, "%Y-%m-%d").map_err(|_| format!("'{}' is not a date (YYYY-MM-DD)", since))?;
            if self.depth.is_some() {
                return Err("Choose either a depth or a date, not both".into());
            }
        }
        if let Some(b) = &self.branch {
            if b.starts_with('-') || !git2::Branch::name_is_valid(b).unwrap_or(false) {
                return Err(format!("'{}' is not a valid branch name", b));
            }
        }
        for f in &self.extra_flags {
            if let Some(e) = extra_flag_error(f) {
                return Err(e);
            }
        }
        let filters = self.extra_flags.iter().filter(|f| f.starts_with("--filter=")).count() + usize::from(self.blobless);
        if filters > 1 {
            return Err("Only one partial clone filter can be used (blobless or --filter)".into());
        }
        for p in &self.sparse {
            let bad = p.starts_with('-') || p.contains(['\n', '\r', '\0', '*', '?', '[', '\\']) || p.split('/').any(|c| c.is_empty() || c == "." || c == "..");
            if bad {
                return Err(format!("'{}' is not a folder path for sparse checkout (use folders like src/app)", p));
            }
        }
        Ok(())
    }
}

/// A `file://` URL or a plain path (not `host:path` scp syntax).
fn is_local_url(url: &str) -> bool {
    let u = url.trim();
    if u.to_ascii_lowercase().starts_with("file://") {
        return true;
    }
    if u.contains("://") {
        return false;
    }
    let windows_drive = u.len() >= 2 && u.as_bytes()[1] == b':' && u.as_bytes()[0].is_ascii_alphabetic();
    windows_drive || !u.contains(':')
}

/// `git clone` arguments for the CLI path (options are validated; URL and destination follow `--`).
pub fn cli_args(opts: &CloneOptions, url: &str, dest: &str) -> Vec<String> {
    let mut args = vec!["clone".to_string(), "--progress".to_string()];
    if let Some(d) = opts.depth {
        args.push(format!("--depth={}", d));
    }
    if let Some(s) = &opts.since {
        args.push(format!("--shallow-since={}", s));
    }
    if opts.single_branch {
        args.push("--single-branch".into());
    }
    if let Some(b) = &opts.branch {
        args.push(format!("--branch={}", b));
    }
    if !opts.sparse.is_empty() {
        args.push("--sparse".into());
    }
    if opts.recurse_submodules {
        args.push("--recurse-submodules".into());
    }
    if opts.blobless {
        args.push("--filter=blob:none".into());
    }
    args.extend(opts.extra_flags.iter().cloned());
    args.extend(["--".to_string(), url.to_string(), dest.to_string()]);
    args
}

/// Emits at most every `interval`, plus the final state of each phase.
pub(crate) struct Throttle {
    interval: Duration,
    last: Option<(Instant, String)>,
}

impl Throttle {
    pub fn new(interval: Duration) -> Self {
        Throttle { interval, last: None }
    }

    pub fn ready(&mut self, now: Instant, phase: &str, done: bool) -> bool {
        let due = match &self.last {
            None => true,
            Some((t, p)) => p != phase || done || now.duration_since(*t) >= self.interval,
        };
        if due {
            self.last = Some((now, phase.to_string()));
        }
        due
    }
}

fn percent(done: usize, total: usize) -> Option<u8> {
    (total > 0).then(|| ((done.min(total) * 100) / total) as u8)
}

/// Progress of a libgit2 transfer: receiving objects, then resolving deltas.
pub(crate) fn transfer_progress(clone_id: &str, p: &git2::Progress<'_>) -> CloneProgress {
    let resolving = p.total_objects() > 0 && p.received_objects() == p.total_objects() && p.total_deltas() > 0;
    CloneProgress {
        clone_id: clone_id.to_string(),
        phase: if resolving { "resolving" } else { "receiving" }.into(),
        received_objects: p.received_objects(),
        total_objects: p.total_objects(),
        indexed_deltas: p.indexed_deltas(),
        total_deltas: p.total_deltas(),
        received_bytes: p.received_bytes(),
        percent: if resolving { percent(p.indexed_deltas(), p.total_deltas()) } else { percent(p.received_objects(), p.total_objects()) },
        message: None,
    }
}

pub(crate) fn phase(clone_id: &str, phase: &str, percent: Option<u8>) -> CloneProgress {
    CloneProgress { clone_id: clone_id.to_string(), phase: phase.into(), percent, ..Default::default() }
}

/// Clones with libgit2. `session` provides authentication (and prompts when installed);
/// progress callbacks stop the transfer once `cancelled` returns true.
pub(crate) fn clone_with_libgit2(
    url: &str,
    dest: &Path,
    opts: &CloneOptions,
    clone_id: &str,
    session: &super::auth::AuthSession,
    emit: &dyn Fn(CloneProgress),
    cancelled: &dyn Fn() -> bool,
) -> Result<(), git2::Error> {
    let throttle = std::cell::RefCell::new(Throttle::new(Duration::from_millis(100)));
    let mut callbacks = session.callbacks();
    callbacks.transfer_progress(|p| {
        let progress = transfer_progress(clone_id, &p);
        let done = progress.percent == Some(100);
        if throttle.borrow_mut().ready(Instant::now(), &progress.phase, done) {
            emit(progress);
        }
        !cancelled()
    });
    callbacks.sideband_progress(|_| !cancelled());
    let mut fetch = git2::FetchOptions::new();
    fetch.remote_callbacks(callbacks);
    if let Some(d) = opts.depth {
        fetch.depth(d.min(i32::MAX as u32) as i32);
    }
    let mut checkout = git2::build::CheckoutBuilder::new();
    checkout.progress(|_, done, total| {
        let pct = percent(done, total);
        if throttle.borrow_mut().ready(Instant::now(), "checkout", pct == Some(100)) {
            emit(phase(clone_id, "checkout", pct));
        }
    });
    let mut builder = git2::build::RepoBuilder::new();
    builder.fetch_options(fetch).with_checkout(checkout);
    if let Some(b) = &opts.branch {
        builder.branch(b);
        if opts.single_branch {
            let spec = format!("+refs/heads/{0}:refs/remotes/origin/{0}", b);
            builder.remote_create(move |repo, name, url| repo.remote_with_fetch(name, url, &spec));
        }
    }
    builder.clone(url, dest).map(|_| ())
}

/// `git clone` for options libgit2 lacks: stored provider tokens only (no prompt), stopped by
/// the clone's cancellation, no limit on the transfer's length while it reports progress.
pub(crate) fn clone_with_cli(url: &str, parent: &str, dest: &str, opts: &CloneOptions, cancelled: &dyn Fn() -> bool) -> Result<(), String> {
    let credentials = super::auth::cli_credentials_for(url);
    let mut args: Vec<String> = credentials.as_ref().map(|c| c.config_args()).unwrap_or_default();
    // `git clone --depth <path>` ignores the depth: only a file:// URL is fetched shallow.
    let shallow = opts.depth.is_some() || opts.since.is_some();
    // Git inside a WSL distribution needs Linux paths for the destination and a local source.
    let local = is_local_url(url) && !url.to_ascii_lowercase().starts_with("file://");
    let source = if local { crate::util::git_path_arg(parent, &crate::repo_manager::normalize_path(url))? } else { url.to_string() };
    let url = if shallow && local {
        let path = source.replace('\\', "/");
        if path.starts_with('/') { format!("file://{}", path) } else { format!("file:///{}", path) }
    } else {
        source
    };
    let dest = crate::util::git_path_arg(parent, dest)?;
    args.extend(cli_args(opts, &url, &dest));
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let envs: Vec<(&str, &str)> = credentials.as_ref().map(|c| c.envs().to_vec()).unwrap_or_default();
    let out = crate::util::git_output_limited(parent, &arg_refs, &envs, None, &crate::util::RunLimits::transfer(cancelled))?;
    if out.status.success() {
        return Ok(());
    }
    let stderr = crate::util::without_progress(&String::from_utf8_lossy(&out.stderr));
    let detail = stderr
        .lines()
        .filter(|l| !l.starts_with("Cloning into") && !l.contains("objects:") && !l.contains("deltas:"))
        .collect::<Vec<_>>()
        .join("\n");
    Err(crate::util::redact_url_credentials(detail.trim()))
}

/// A clone destination in use: a second clone into the same folder is refused until the
/// first one ends (the claim is dropped).
#[derive(Debug)]
pub(crate) struct DestinationClaim(String);

fn claimed() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    static CLAIMED: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> = std::sync::OnceLock::new();
    CLAIMED.get_or_init(Default::default)
}

pub(crate) fn claim_destination(dest: &Path) -> Result<DestinationClaim, String> {
    let key = crate::repo_manager::path_key(&dest.to_string_lossy());
    if !crate::util::lock(claimed()).insert(key.clone()) {
        return Err(format!("Another clone into {} is in progress", dest.display()));
    }
    Ok(DestinationClaim(key))
}

impl Drop for DestinationClaim {
    fn drop(&mut self) {
        crate::util::lock(claimed()).remove(&self.0);
    }
}

/// Top-level names a clone writes in its destination: `.git` and the first component of every
/// path of its index and HEAD tree (a partial checkout writes a subset of these).
fn clone_entries(dest: &Path) -> std::collections::HashSet<std::ffi::OsString> {
    let mut names = std::collections::HashSet::new();
    names.insert(std::ffi::OsString::from(".git"));
    let Ok(repo) = git2::Repository::open(dest) else { return names };
    let first = |path: &[u8]| {
        let p = String::from_utf8_lossy(path);
        p.split('/').next().filter(|c| !c.is_empty()).map(std::ffi::OsString::from)
    };
    if let Ok(index) = repo.index() {
        names.extend(index.iter().filter_map(|e| first(&e.path)));
    }
    if let Ok(tree) = repo.head().and_then(|h| h.peel_to_tree()) {
        names.extend(tree.iter().filter_map(|e| first(e.name_bytes())));
    }
    names
}

/// Removes what a failed or cancelled clone created: the folder itself when the clone created
/// it; inside a folder that existed (empty) before, only what the clone writes — a killed
/// `git clone` cleans up nothing, and files the user put there meanwhile are kept.
pub(crate) fn clean_destination(dest: &Path, existed_before: bool) {
    if !existed_before {
        let _ = std::fs::remove_dir_all(dest);
        return;
    }
    let created = clone_entries(dest);
    let Ok(entries) = std::fs::read_dir(dest) else { return };
    for entry in entries.flatten() {
        if !created.contains(&entry.file_name()) {
            continue;
        }
        let path = entry.path();
        let _ = if entry.file_type().is_ok_and(|t| t.is_dir()) { std::fs::remove_dir_all(&path) } else { std::fs::remove_file(&path) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn options_are_normalized_and_validated() {
        let raw = CloneOptions {
            depth: Some(0),
            since: Some("  ".into()),
            branch: Some(" main ".into()),
            single_branch: true,
            sparse: vec![" /src/app/ ".into(), "".into()],
            recurse_submodules: false,
            blobless: false,
            extra_flags: vec![" --no-tags ".into(), "".into()],
        };
        let o = raw.normalized();
        assert_eq!(o.extra_flags, vec!["--no-tags".to_string()]);
        assert_eq!(o.depth, None);
        assert_eq!(o.since, None);
        assert_eq!(o.branch.as_deref(), Some("main"));
        assert_eq!(o.sparse, vec!["src/app".to_string()]);
        assert!(o.validate().is_ok());
        assert!(o.needs_cli(), "sparse checkout needs the CLI");

        let o = CloneOptions { depth: Some(1), branch: Some("main".into()), single_branch: true, ..Default::default() };
        assert!(!o.needs_cli());
        assert!(CloneOptions { single_branch: true, ..Default::default() }.needs_cli());
        assert!(CloneOptions { since: Some("2026-01-01".into()), ..Default::default() }.needs_cli());

        for bad in [
            CloneOptions { since: Some("01/02/2026".into()), ..Default::default() },
            CloneOptions { since: Some("2026-01-01".into()), depth: Some(3), ..Default::default() },
            CloneOptions { branch: Some("-upload-pack=x".into()), ..Default::default() },
            CloneOptions { branch: Some("a..b".into()), ..Default::default() },
            CloneOptions { sparse: vec!["../up".into()], ..Default::default() },
            CloneOptions { sparse: vec!["-x".into()], ..Default::default() },
            CloneOptions { sparse: vec!["src/*.rs".into()], ..Default::default() },
        ] {
            assert!(bad.validate().is_err(), "{bad:?}");
        }
    }

    #[test]
    fn extra_flags_are_an_allow_list() {
        for ok in ["--no-tags", "--jobs=8", "--filter=tree:0", "--filter=blob:limit=1m", "--filter=blob:limit=2048", "--reject-shallow"] {
            assert!(extra_flag_error(ok).is_none(), "{ok}");
        }
        for bad in [
            "--upload-pack=touch /tmp/x", "-u", "--config=core.sshCommand=calc", "-c", "--template=/etc", "--origin=x", "--jobs", "--jobs=0",
            "--jobs=65", "--filter=blob:none;x", "--filter=blob:limit=", "--filter=blob:limit=1mm", "--no-tags --depth=1", "--no-tags
--bare", "--bare", "",
        ] {
            assert!(extra_flag_error(bad).is_some(), "{bad:?}");
        }
        let both = CloneOptions { blobless: true, extra_flags: vec!["--filter=tree:0".into()], ..Default::default() };
        assert!(both.validate().is_err());
        assert!(CloneOptions { extra_flags: vec!["--no-tags".into()], ..Default::default() }.needs_cli());
        assert!(CloneOptions { blobless: true, ..Default::default() }.needs_cli());
    }

    #[test]
    fn local_urls() {
        for local in ["file:///C:/r.git", "FILE:///srv/r.git", "C:\\repos\\r","/srv/r.git", "../r.git"] {
            assert!(is_local_url(local), "{local}");
        }
        for remote in ["https://h/r.git", "ssh://git@h/r.git", "git@github.com:o/r.git"] {
            assert!(!is_local_url(remote), "{remote}");
        }
    }

    #[test]
    fn cli_arguments() {
        let o = CloneOptions {
            since: Some("2026-01-01".into()),
            branch: Some("dev".into()),
            single_branch: true,
            sparse: vec!["src".into()],
            recurse_submodules: true,
            ..Default::default()
        };
        assert_eq!(
            cli_args(&o, "-u", "C:/dest"),
            ["clone", "--progress", "--shallow-since=2026-01-01", "--single-branch", "--branch=dev", "--sparse", "--recurse-submodules", "--", "-u", "C:/dest"]
        );
        let o = CloneOptions { blobless: true, extra_flags: vec!["--no-tags".into()], ..Default::default() };
        assert_eq!(cli_args(&o, "u", "d"), ["clone", "--progress", "--filter=blob:none", "--no-tags", "--", "u", "d"]);
        assert_eq!(cli_args(&CloneOptions { depth: Some(5), ..Default::default() }, "u", "d"), ["clone", "--progress", "--depth=5", "--", "u", "d"]);
    }

    #[test]
    fn throttle_lets_phase_changes_and_completion_through() {
        let t0 = Instant::now();
        let ms = Duration::from_millis;
        let mut t = Throttle::new(ms(100));
        assert!(t.ready(t0, "receiving", false));
        assert!(!t.ready(t0 + ms(50), "receiving", false));
        assert!(t.ready(t0 + ms(60), "receiving", true));
        assert!(t.ready(t0 + ms(70), "resolving", false));
        assert!(!t.ready(t0 + ms(120), "resolving", false));
        assert!(t.ready(t0 + ms(171), "resolving", false));
        assert_eq!(percent(5, 10), Some(50));
        assert_eq!(percent(1, 0), None);
    }

    /// A bare repository with `n` commits and its `file://` URL.
    fn bare_remote(n: usize) -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let work = git2::Repository::init(dir.path().join("work")).unwrap();
        let sig = git2::Signature::now("T", "t@t").unwrap();
        let mut parent: Option<git2::Oid> = None;
        for i in 0..n {
            std::fs::write(dir.path().join("work/f.txt"), format!("{i}")).unwrap();
            let mut index = work.index().unwrap();
            index.add_path(Path::new("f.txt")).unwrap();
            let tree = work.find_tree(index.write_tree().unwrap()).unwrap();
            let parents: Vec<git2::Commit> = parent.iter().map(|p| work.find_commit(*p).unwrap()).collect();
            let refs: Vec<&git2::Commit> = parents.iter().collect();
            parent = Some(work.commit(Some("HEAD"), &sig, &sig, &format!("c{i}"), &tree, &refs).unwrap());
        }
        let bare = dir.path().join("remote.git");
        git2::build::RepoBuilder::new().bare(true).clone(&dir.path().join("work").to_string_lossy(), &bare).unwrap();
        let path = bare.to_string_lossy().replace('\\', "/");
        let url = if path.starts_with('/') { format!("file://{}", path) } else { format!("file:///{}", path) };
        (dir, url)
    }

    #[test]
    fn shallow_clone_from_a_local_bare_repository() {
        let (dir, url) = bare_remote(3);
        let dest = dir.path().join("shallow");
        let session = super::super::auth::AuthSession::new(&url, None);
        let events = std::cell::RefCell::new(Vec::new());
        // libgit2's local transport cannot fetch shallow: depth on a local URL goes to the CLI.
        let opts = CloneOptions { depth: Some(1), ..Default::default() };
        assert!(opts.needs_cli_for(&url) && !opts.needs_cli_for("https://github.com/o/r.git"));
        let parent = dir.path().to_string_lossy().into_owned();
        clone_with_cli(&url, &parent, &dest.to_string_lossy(), &opts, &|| false).unwrap();
        let repo = git2::Repository::open(&dest).unwrap();
        assert!(repo.is_shallow());
        let mut walk = repo.revwalk().unwrap();
        walk.push_head().unwrap();
        assert_eq!(walk.count(), 1);

        let full = dir.path().join("full");
        clone_with_libgit2(&url, &full, &CloneOptions::default(), "t2", &session, &|p| events.borrow_mut().push(p.phase), &|| false).unwrap();
        let repo = git2::Repository::open(&full).unwrap();
        assert!(!repo.is_shallow());
        let mut walk = repo.revwalk().unwrap();
        walk.push_head().unwrap();
        assert_eq!(walk.count(), 3);
        assert!(events.borrow().iter().any(|p| p == "checkout"), "{:?}", events.borrow());
    }

    #[test]
    fn cancelled_clone_stops() {
        let (dir, url) = bare_remote(2);
        let dest = dir.path().join("cancelled");
        let session = super::super::auth::AuthSession::new(&url, None);
        let err = clone_with_libgit2(&url, &dest, &CloneOptions::default(), "t3", &session, &|_| {}, &|| true).unwrap_err();
        assert!(!err.message().is_empty());
        assert!(git2::Repository::open(&dest).map(|r| r.head().is_err()).unwrap_or(true), "no checked-out clone");
    }
    #[test]
    fn destinations_are_claimed_once() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("repo");
        let claim = claim_destination(&dest).unwrap();
        assert!(claim_destination(&dest).unwrap_err().contains("in progress"));
        drop(claim);
        assert!(claim_destination(&dest).is_ok());
    }

    #[test]
    fn cancelled_cli_clone_into_an_existing_empty_folder_leaves_it_empty() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        let repo = git2::Repository::init(&source).unwrap();
        std::fs::write(source.join("a.txt"), "a").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("a.txt")).unwrap();
        index.write().unwrap();
        let sig = git2::Signature::now("T", "t@t").unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[]).unwrap();

        let dest = root.path().join("dest");
        std::fs::create_dir(&dest).unwrap();
        let parent = root.path().to_string_lossy().into_owned();
        let dest_str = dest.to_string_lossy().into_owned();
        // Cancelled as soon as git has created something in the folder.
        let cancelled = || std::fs::read_dir(&dest).map(|mut d| d.next().is_some()).unwrap_or(false);
        let opts = CloneOptions { depth: Some(1), ..Default::default() };
        let result = clone_with_cli(&source.to_string_lossy(), &parent, &dest_str, &opts, &cancelled);
        if result.is_ok() {
            // git finished before the cancellation was seen: clean what a failure would leave.
            assert!(dest.join(".git").exists());
        }
        // A file the user dropped in the folder during the clone.
        std::fs::write(dest.join("notes.txt"), "mine").unwrap();
        clean_destination(&dest, true);
        assert!(dest.is_dir(), "the user's folder is kept");
        let left: Vec<String> = std::fs::read_dir(&dest).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(left, ["notes.txt"], "only the clone's entries are removed");

        let fresh = root.path().join("fresh");
        std::fs::create_dir_all(fresh.join(".git")).unwrap();
        clean_destination(&fresh, false);
        assert!(!fresh.exists());
    }
}
