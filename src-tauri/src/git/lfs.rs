//! Git LFS. libgit2 does not run the LFS filter: a checkout writes pointer files, staging
//! stores raw content instead of a pointer, and status compares raw content with pointer
//! blobs. So Gitsu stages filtered paths through `git add`, confirms the status of LFS files
//! with `git status`, materializes pointer files with `git lfs checkout` after the operations
//! libgit2 performs, and drives the `git lfs` commands.

use git2::Repository;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::engine::{resolve_commit, WIP_SHA};
use super::network;
use super::types::{GitError, GitResult, HunkJson};

fn git_err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

/// A pattern from `git lfs track` and the attributes file declaring it.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LfsPattern {
    pub pattern: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LfsInfo {
    /// `git lfs version`, None when git-lfs is not installed.
    pub version: Option<String>,
    /// The LFS filter is configured for this repository (`git lfs install`, local or global).
    pub initialized: bool,
    /// Some attributes file assigns `filter=lfs`.
    pub used: bool,
    pub patterns: Vec<LfsPattern>,
    /// LFS files whose working copy is still a pointer: their object was not downloaded.
    pub missing: Vec<String>,
}

/// Both sides of an LFS file change: oid and size for a pointer, only the size for real
/// content (a working copy); None for a missing side.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct LfsChange {
    pub old_oid: Option<String>,
    pub old_size: Option<u64>,
    pub new_oid: Option<String>,
    pub new_size: Option<u64>,
}

fn workdir(repo: &Repository) -> GitResult<String> {
    repo.workdir()
        .map(|w| w.to_string_lossy().into_owned())
        .ok_or_else(|| git_err("Bare repositories have no working tree"))
}

/// `git lfs version`. Only success is cached: installing git-lfs while the app runs must
/// take effect.
pub fn lfs_version() -> Option<String> {
    static VERSION: Mutex<Option<String>> = Mutex::new(None);
    if let Some(v) = crate::util::lock(&VERSION).clone() {
        return Some(v);
    }
    let cwd = std::env::temp_dir().to_string_lossy().into_owned();
    let v = crate::util::run_git(&cwd, &["lfs", "version"]).ok()?.trim().to_string();
    *crate::util::lock(&VERSION) = Some(v.clone());
    Some(v)
}

/// The filter driver the attributes assign to `path` (working tree then index, nested
/// `.gitattributes` included).
pub(crate) fn filter_driver(repo: &Repository, path: &str) -> Option<String> {
    let value = repo
        .get_attr(Path::new(path), "filter", git2::AttrCheckFlags::FILE_THEN_INDEX)
        .ok()
        .flatten();
    match git2::AttrValue::from_string(value) {
        git2::AttrValue::String(s) => Some(s.to_string()),
        _ => None,
    }
}

pub(crate) fn is_lfs_path(repo: &Repository, path: &str) -> bool {
    filter_driver(repo, path).as_deref() == Some("lfs")
}

/// True when `info/attributes` or a `.gitattributes` (working tree root, or any directory
/// of the index) assigns `filter=lfs`.
pub fn repo_uses_lfs(repo: &Repository) -> bool {
    let mentions = |text: &str| text.lines().any(|l| !l.trim_start().starts_with('#') && l.contains("filter=lfs"));
    let read = |p: &Path| std::fs::read_to_string(p).ok();
    if read(&repo.path().join("info").join("attributes")).is_some_and(|t| mentions(&t)) {
        return true;
    }
    let Some(wd) = repo.workdir() else { return false };
    if read(&wd.join(".gitattributes")).is_some_and(|t| mentions(&t)) {
        return true;
    }
    let Ok(index) = repo.index() else { return false };
    index.iter().any(|e| {
        let path = String::from_utf8_lossy(&e.path).into_owned();
        (path == ".gitattributes" || path.ends_with("/.gitattributes"))
            && (read(&wd.join(&path)).is_some_and(|t| mentions(&t))
                || repo.find_blob(e.id).is_ok_and(|b| mentions(&String::from_utf8_lossy(b.content()))))
    })
}

fn run(repo: &Repository, args: &[&str]) -> GitResult<String> {
    crate::util::run_git(&workdir(repo)?, args).map_err(git_err)
}

/// Stages `paths` with `git add`, which runs their clean filter (libgit2 would store the
/// raw content of an LFS file instead of its pointer). Paths go through stdin, NUL-separated:
/// no command line length limit.
pub(crate) fn git_add(repo: &Repository, paths: &[String]) -> GitResult<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let mut input = Vec::new();
    for p in paths {
        input.extend_from_slice(p.as_bytes());
        input.push(0);
    }
    let args = ["--literal-pathspecs", "add", "--pathspec-from-file=-", "--pathspec-file-nul"];
    let out = crate::util::git_output_with_stdin(&workdir(repo)?, &args, &[], Some(input)).map_err(git_err)?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(git_err(crate::util::redact_url_credentials(&stderr)));
    }
    Ok(())
}

/// The paths among `candidates` that `git status` reports as changed in the working tree,
/// in one `git status` call (pathspecs only while they fit on a command line). libgit2
/// compares the content of a materialized LFS file with its pointer blob, so it reports every
/// such file as modified. No optional locks: status must never write the index (its stat
/// data is refreshed by `materialize`, under the write lock).
pub(crate) fn worktree_changed(repo: &Repository, candidates: &[String]) -> GitResult<HashSet<String>> {
    if candidates.is_empty() {
        return Ok(HashSet::new());
    }
    let mut args = vec!["--no-optional-locks", "--literal-pathspecs", "status", "--porcelain=v1", "-z", "--untracked-files=no"];
    if candidates.iter().map(|c| c.len() + 1).sum::<usize>() < MAX_ARGS_CHARS {
        args.push("--");
        args.extend(candidates.iter().map(String::as_str));
    }
    let wanted: HashSet<&str> = candidates.iter().map(String::as_str).collect();
    Ok(parse_porcelain_worktree_changes(&run(repo, &args)?).into_iter().filter(|p| wanted.contains(p.as_str())).collect())
}

/// Paths with a working-tree change (`Y` column) in `git status --porcelain=v1 -z` output.
fn parse_porcelain_worktree_changes(out: &str) -> Vec<String> {
    let mut paths = Vec::new();
    let mut entries = out.split('\0');
    while let Some(entry) = entries.next() {
        if entry.len() < 4 {
            continue;
        }
        let (x, y) = (entry.as_bytes()[0], entry.as_bytes()[1]);
        if x == b'R' || x == b'C' {
            entries.next();
        }
        if y != b' ' {
            paths.push(entry[3..].to_string());
        }
    }
    paths
}

/// Tracked LFS files whose working copy is a pointer (what libgit2 writes). Deleted files are
/// not listed: a plain `git lfs checkout` would bring back files the user deleted.
fn pointer_files(repo: &Repository) -> GitResult<Vec<String>> {
    let Some(wd) = repo.workdir() else { return Ok(Vec::new()) };
    let mut paths = Vec::new();
    for entry in repo.index()?.iter() {
        // Stage bits: conflicted entries are left to the conflict resolver.
        if entry.flags & 0x3000 != 0 {
            continue;
        }
        let path = String::from_utf8_lossy(&entry.path).into_owned();
        let full = wd.join(&path);
        let small_file = full.symlink_metadata().is_ok_and(|m| m.is_file() && m.len() <= MAX_POINTER_BYTES as u64);
        if small_file && std::fs::read(&full).is_ok_and(|d| parse_pointer(&d).is_some()) && is_lfs_path(repo, &path) {
            paths.push(path);
        }
    }
    Ok(paths)
}

/// `git lfs checkout` arguments are glob patterns: match the path literally.
fn escape_glob(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for c in path.chars() {
        if matches!(c, '*' | '?' | '[' | ']' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// Keeps each command line well under Windows' 32K limit.
const MAX_ARGS_CHARS: usize = 8000;

/// Groups `items` into runs whose total length stays under `MAX_ARGS_CHARS`.
fn arg_batches(items: &[String]) -> Vec<&[String]> {
    let mut batches = Vec::new();
    let mut start = 0;
    while start < items.len() {
        let mut end = start + 1;
        let mut len = items[start].len();
        while end < items.len() && len + items[end].len() + 1 < MAX_ARGS_CHARS {
            len += items[end].len() + 1;
            end += 1;
        }
        batches.push(&items[start..end]);
        start = end;
    }
    batches
}

/// Replaces the LFS pointer files libgit2 wrote with their content (`git lfs checkout` of
/// those paths only, offline: files whose object is not downloaded stay pointers), then
/// refreshes the index stat data so status does not rehash them on every refresh. Nothing
/// happens without git-lfs or when the repository does not use LFS. Callers hold the
/// repository's write lock.
pub fn materialize(repo_path: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    if repo.workdir().is_none() || !repo_uses_lfs(&repo) || lfs_version().is_none() {
        return Ok(());
    }
    let paths = pointer_files(&repo)?;
    if paths.is_empty() {
        return Ok(());
    }
    let escaped: Vec<String> = paths.iter().map(|p| escape_glob(p)).collect();
    for batch in arg_batches(&escaped) {
        let mut args = vec!["lfs", "checkout", "--"];
        args.extend(batch.iter().map(String::as_str));
        run(&repo, &args)?;
    }
    refresh_index(&repo)
}

/// `git update-index --refresh`: records the stat data of files whose content matches the
/// index (a materialized LFS file only does through the clean filter).
fn refresh_index(repo: &Repository) -> GitResult<()> {
    let out = crate::util::git_output(&workdir(repo)?, &["update-index", "-q", "--refresh"]).map_err(git_err)?;
    // Exit code 1 only means that some files are modified.
    if out.status.code().is_some_and(|c| c > 1) {
        return Err(git_err(String::from_utf8_lossy(&out.stderr).trim().to_string()));
    }
    Ok(())
}

/// LFS files of HEAD whose working copy is still a pointer (`-` in `git lfs ls-files`).
fn missing_objects(repo: &Repository) -> GitResult<Vec<String>> {
    if repo.head().is_err() {
        return Ok(Vec::new());
    }
    Ok(parse_ls_files_missing(&run(repo, &["lfs", "ls-files"])?))
}

fn parse_ls_files_missing(out: &str) -> Vec<String> {
    out.lines()
        .filter_map(|l| {
            let (_oid, rest) = l.split_once(' ')?;
            rest.strip_prefix("- ").map(str::to_string)
        })
        .collect()
}

/// Tracked patterns from the output of `git lfs track` without arguments.
pub(crate) fn parse_track_output(out: &str) -> Vec<LfsPattern> {
    let mut patterns = Vec::new();
    let mut in_tracked = false;
    for line in out.lines() {
        if line.starts_with("Listing tracked patterns") {
            in_tracked = true;
            continue;
        }
        if line.starts_with("Listing ") {
            in_tracked = false;
            continue;
        }
        let entry = line.trim();
        if !in_tracked || entry.is_empty() {
            continue;
        }
        let (pattern, source) = match entry.rfind(" (") {
            Some(i) if entry.ends_with(')') => (&entry[..i], &entry[i + 2..entry.len() - 1]),
            _ => (entry, ""),
        };
        patterns.push(LfsPattern { pattern: pattern.to_string(), source: source.replace('\\', "/") });
    }
    patterns
}

/// `details`: also list the tracked patterns and the missing objects (two `git lfs`
/// commands), only needed while the sidebar section is open.
pub fn lfs_info(repo_path: &str, details: bool) -> GitResult<LfsInfo> {
    let repo = Repository::open(repo_path)?;
    let version = lfs_version();
    let used = repo_uses_lfs(&repo);
    let initialized = repo
        .config()
        .ok()
        .is_some_and(|c| c.get_string("filter.lfs.process").is_ok() || c.get_string("filter.lfs.clean").is_ok());
    let (patterns, missing) = if details && version.is_some() && used && repo.workdir().is_some() {
        (parse_track_output(&run(&repo, &["lfs", "track"])?), missing_objects(&repo)?)
    } else {
        (Vec::new(), Vec::new())
    };
    Ok(LfsInfo { version, initialized, used, patterns, missing })
}

fn require_lfs() -> GitResult<()> {
    match lfs_version() {
        Some(_) => Ok(()),
        None => Err(git_err("Git LFS is not installed. Install it (https://git-lfs.com) and restart Gitsu.")),
    }
}

/// `git lfs install --local`: the LFS filter and hooks for this repository only.
pub fn install(repo_path: &str) -> GitResult<()> {
    require_lfs()?;
    run(&Repository::open(repo_path)?, &["lfs", "install", "--local"]).map(|_| ())
}

/// `git lfs track`; `literal` tracks one file by name (special characters escaped).
pub fn track(repo_path: &str, pattern: &str, literal: bool) -> GitResult<()> {
    require_lfs()?;
    let pattern = pattern.trim();
    if pattern.is_empty() {
        return Err(git_err("No pattern to track"));
    }
    let mut args = vec!["lfs", "track"];
    if literal {
        args.push("--filename");
    }
    // `--`: a name starting with '-' is not an option.
    args.extend(["--", pattern]);
    run(&Repository::open(repo_path)?, &args).map(|_| ())
}

fn tracked_patterns(repo: &Repository) -> GitResult<Vec<LfsPattern>> {
    Ok(parse_track_output(&run(repo, &["lfs", "track"])?))
}

/// `git lfs untrack`. `pattern` is a pattern as listed by `git lfs track`; git-lfs escapes its
/// argument again, so an already escaped one (`my[[:space:]]file.bin`) is not found and it
/// still exits 0. The attributes line is then removed here, and a failure is reported.
pub fn untrack(repo_path: &str, pattern: &str) -> GitResult<()> {
    require_lfs()?;
    let repo = Repository::open(repo_path)?;
    let pattern = pattern.trim();
    run(&repo, &["lfs", "untrack", "--", pattern])?;
    let remaining: Vec<LfsPattern> = tracked_patterns(&repo)?.into_iter().filter(|p| p.pattern == pattern).collect();
    if remaining.is_empty() {
        return Ok(());
    }
    let wd = PathBuf::from(workdir(&repo)?);
    for p in &remaining {
        let file = wd.join(if p.source.is_empty() { ".gitattributes" } else { &p.source });
        let Ok(text) = std::fs::read_to_string(&file) else { continue };
        let kept: Vec<&str> = text
            .lines()
            .filter(|l| !(l.split_whitespace().next() == Some(pattern) && l.contains("filter=lfs")))
            .collect();
        let mut out = kept.join("\n");
        if text.ends_with('\n') && !out.is_empty() {
            out.push('\n');
        }
        if out != text {
            std::fs::write(&file, out).map_err(|e| git_err(format!("Cannot update {}: {}", file.display(), e)))?;
        }
    }
    if tracked_patterns(&repo)?.iter().any(|p| p.pattern == pattern) {
        return Err(git_err(format!("'{}' is still tracked by Git LFS: remove it from the attributes file that declares it.", pattern)));
    }
    Ok(())
}

// ── Stash ───────────────────────────────────────────────────────────────────

/// libgit2's stash stores working files unfiltered (real content instead of a pointer) and
/// restores pointers: repositories using LFS stash through the Git CLI.
pub(crate) fn stash_through_cli(repo: &Repository) -> bool {
    repo.workdir().is_some() && repo_uses_lfs(repo) && lfs_version().is_some()
}

pub(crate) fn stash_push(repo: &Repository, message: &str, include_untracked: bool, keep_index: bool) -> GitResult<()> {
    let mut args = vec!["stash", "push", "-m", message];
    if include_untracked {
        args.push("--include-untracked");
    }
    if keep_index {
        args.push("--keep-index");
    }
    let out = run(repo, &args)?;
    if out.contains("No local changes to save") {
        return Err(git_err("No local changes to stash"));
    }
    Ok(())
}

/// `git stash apply stash@{index}`. Conflicts are left in place for the caller to report.
pub(crate) fn stash_apply(repo: &Repository, index: usize) -> GitResult<()> {
    let stash = format!("stash@{{{}}}", index);
    let out = crate::util::git_output(&workdir(repo)?, &["stash", "apply", &stash]).map_err(git_err)?;
    if out.status.success() || repo.index().is_ok_and(|mut i| i.read(true).is_ok() && i.has_conflicts()) {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    Err(git_err(format!("Cannot apply stash: {}", crate::util::redact_url_credentials(&stderr))))
}

/// The LFS commands offered in the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LfsAction {
    Pull,
    Push,
    Fetch,
    Prune,
    Checkout,
}

impl LfsAction {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "pull" => Some(Self::Pull),
            "push" => Some(Self::Push),
            "fetch" => Some(Self::Fetch),
            "prune" => Some(Self::Prune),
            "checkout" => Some(Self::Checkout),
            _ => None,
        }
    }

    /// The remote URL whose stored token the action may use: none for local actions, the
    /// push URL for a push, the fetch URL otherwise.
    fn credential_url<'a>(self, url: Option<&'a str>, push_url: Option<&'a str>) -> Option<&'a str> {
        match self {
            Self::Prune | Self::Checkout => None,
            Self::Push => push_url.or(url),
            Self::Pull | Self::Fetch => url,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Pull => "LFS pull",
            Self::Push => "LFS push",
            Self::Fetch => "LFS fetch",
            Self::Prune => "LFS prune",
            Self::Checkout => "LFS checkout",
        }
    }
}

/// Runs an `git lfs` command that may use the network, stopped by the repository's cancel
/// request (`cmd_cancel_operation`) like fetch and push.
pub fn run_action(repo_path: &str, action: LfsAction) -> GitResult<()> {
    require_lfs()?;
    let repo = Repository::open(repo_path)?;
    let cwd = workdir(&repo)?;
    let head = repo.head().ok();
    // The remote git-lfs talks to: the branch's upstream remote, else origin.
    let remote = head
        .as_ref()
        .and_then(|h| repo.branch_upstream_remote(h.name()?).ok())
        .and_then(|b| b.as_str().map(str::to_string))
        .unwrap_or_else(|| "origin".to_string());
    let branch;
    let args: Vec<&str> = match action {
        LfsAction::Pull => vec!["lfs", "pull"],
        LfsAction::Fetch => vec!["lfs", "fetch"],
        LfsAction::Prune => vec!["lfs", "prune"],
        LfsAction::Checkout => vec!["lfs", "checkout"],
        LfsAction::Push => {
            let head = head.as_ref().ok_or_else(|| git_err("Cannot push LFS objects: the repository has no commits yet"))?;
            branch = head
                .shorthand()
                .filter(|_| head.is_branch())
                .ok_or_else(|| git_err("Cannot push LFS objects: HEAD is detached. Check out a branch first."))?
                .to_string();
            vec!["lfs", "push", remote.as_str(), branch.as_str()]
        }
    };
    let credentials = repo
        .find_remote(&remote)
        .ok()
        .and_then(|r| action.credential_url(r.url(), r.pushurl()).and_then(super::auth::cli_credentials_for));
    network::begin_operation(&repo);
    let key = network::cancel_key(&repo);
    let mut full_args: Vec<String> = credentials.as_ref().map(|c| c.config_args()).unwrap_or_default();
    full_args.extend(args.iter().map(|a| a.to_string()));
    let full_args: Vec<&str> = full_args.iter().map(String::as_str).collect();
    // Progress output keeps the inactivity limit from stopping a long transfer.
    let mut envs: Vec<(&str, &str)> = vec![("GIT_LFS_FORCE_PROGRESS", "1")];
    if let Some(c) = &credentials {
        envs.extend(c.envs());
    }
    let cancelled = || network::is_cancelled(&key);
    // `git_output_limited` runs the distribution's git for a WSL repository and forwards these
    // variables to it.
    let out = crate::util::git_output_limited(&cwd, &full_args, &envs, None, &crate::util::RunLimits::transfer(&cancelled)).map_err(|e| {
        if e == crate::util::CANCELLED {
            git_err(format!("{} was cancelled", action.label()))
        } else {
            git_err(e)
        }
    })?;
    if !out.status.success() {
        let stderr = crate::util::without_progress(&String::from_utf8_lossy(&out.stderr));
        let detail = if stderr.is_empty() { String::from_utf8_lossy(&out.stdout).trim().to_string() } else { stderr };
        return Err(git_err(format!("{} failed: {}", action.label(), crate::util::redact_url_credentials(&detail))));
    }
    Ok(())
}

// ── Diffs ───────────────────────────────────────────────────────────────────

/// Pointers are small text files; anything larger is content.
const MAX_POINTER_BYTES: usize = 1024;

/// `(oid, size)` of an LFS pointer, None when `data` is not one.
pub(crate) fn parse_pointer(data: &[u8]) -> Option<(String, u64)> {
    if data.len() > MAX_POINTER_BYTES {
        return None;
    }
    let text = std::str::from_utf8(data).ok()?;
    if !text.starts_with("version https://git-lfs.github.com/spec/") {
        return None;
    }
    let mut oid = None;
    let mut size = None;
    for line in text.lines() {
        if let Some(v) = line.strip_prefix("oid ") {
            oid = Some(v.trim().trim_start_matches("sha256:").to_string());
        } else if let Some(v) = line.strip_prefix("size ") {
            size = v.trim().parse().ok();
        }
    }
    Some((oid?, size?))
}

/// One side of a change: oid and size for a pointer, the size for real content.
fn describe(data: Option<&[u8]>, len: Option<u64>) -> (Option<String>, Option<u64>) {
    match data {
        None => (None, None),
        Some(d) => match parse_pointer(d) {
            Some((oid, size)) => (Some(oid), Some(size)),
            None => (None, len.or(Some(d.len() as u64))),
        },
    }
}

fn lfs_hunk(old: (Option<String>, Option<u64>), new: (Option<String>, Option<u64>), staged: bool) -> HunkJson {
    HunkJson {
        header: "Git LFS object".to_string(),
        lines: Vec::new(),
        staged,
        binary: true,
        truncated: false,
        lfs: Some(LfsChange { old_oid: old.0, old_size: old.1, new_oid: new.0, new_size: new.1 }),
    }
}

/// The head of a working-tree file (enough to recognize a pointer) and its size.
fn read_worktree(repo: &Repository, path: &str) -> Option<(Vec<u8>, u64)> {
    let full = repo.workdir()?.join(path);
    let len = std::fs::metadata(&full).ok().filter(|m| m.is_file())?.len();
    let mut head = Vec::new();
    std::fs::File::open(&full).ok()?.take(MAX_POINTER_BYTES as u64 + 1).read_to_end(&mut head).ok()?;
    Some((head, len))
}

/// Hunks of an LFS file for `get_commit_hunks`: pointer details instead of a text or binary
/// diff. For `WIP`, the unstaged change (index → working copy, confirmed with `git status`)
/// comes first, then the staged one (HEAD → index).
pub(crate) fn lfs_hunks(repo: &Repository, sha: &str, path: &str) -> GitResult<Vec<HunkJson>> {
    let p = Path::new(path);
    let blob_in = |tree: Option<&git2::Tree<'_>>| -> Option<Vec<u8>> {
        let entry = tree?.get_path(p).ok()?;
        repo.find_blob(entry.id()).ok().map(|b| b.content().to_vec())
    };
    if sha != WIP_SHA {
        let commit = resolve_commit(repo, sha)?;
        let parent_tree = commit.parent(0).ok().and_then(|c| c.tree().ok());
        let (old, new) = (blob_in(parent_tree.as_ref()), blob_in(Some(&commit.tree()?)));
        if old == new {
            return Ok(Vec::new());
        }
        return Ok(vec![lfs_hunk(describe(old.as_deref(), None), describe(new.as_deref(), None), false)]);
    }

    let index = repo.index()?;
    let indexed = index.get_path(p, 0).and_then(|e| repo.find_blob(e.id).ok()).map(|b| b.content().to_vec());
    let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
    let committed = blob_in(head_tree.as_ref());
    let work = read_worktree(repo, path);

    let mut hunks = Vec::new();
    let unstaged = match (&indexed, &work) {
        (None, None) => false,
        (None, Some(_)) | (Some(_), None) => true,
        (Some(_), Some(_)) => worktree_changed(repo, &[path.to_string()])?.contains(path),
    };
    if unstaged {
        let new = match &work {
            Some((head, len)) => describe(Some(head), Some(*len)),
            None => (None, None),
        };
        hunks.push(lfs_hunk(describe(indexed.as_deref(), None), new, false));
    }
    if committed != indexed {
        hunks.push(lfs_hunk(describe(committed.as_deref(), None), describe(indexed.as_deref(), None), true));
    }
    Ok(hunks)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn tokens_only_for_network_actions_in_their_direction() {
        let (url, push) = (Some("https://a.example/r.git"), Some("https://b.example/r.git"));
        assert_eq!(LfsAction::Checkout.credential_url(url, push), None);
        assert_eq!(LfsAction::Prune.credential_url(url, push), None);
        assert_eq!(LfsAction::Pull.credential_url(url, push), url);
        assert_eq!(LfsAction::Fetch.credential_url(url, push), url);
        assert_eq!(LfsAction::Push.credential_url(url, push), push);
        assert_eq!(LfsAction::Push.credential_url(url, None), url);
    }

    #[test]
    fn parses_track_output() {
        let out = "Listing tracked patterns\n    sub/*.dat (sub\\.gitattributes)\n    *.bin (.gitattributes)\n    name with (paren).psd (.gitattributes)\nListing excluded patterns\n    *.txt (.gitattributes)\n";
        assert_eq!(
            parse_track_output(out),
            vec![
                LfsPattern { pattern: "sub/*.dat".into(), source: "sub/.gitattributes".into() },
                LfsPattern { pattern: "*.bin".into(), source: ".gitattributes".into() },
                LfsPattern { pattern: "name with (paren).psd".into(), source: ".gitattributes".into() },
            ]
        );
        assert!(parse_track_output("Listing tracked patterns\nListing excluded patterns\n").is_empty());
    }

    #[test]
    fn parses_ls_files_and_porcelain() {
        assert_eq!(parse_ls_files_missing("a948904f2f - a.bin\n370a8c04b8 * sub/x.dat\nabc - dir/b c.bin\n"), vec!["a.bin", "dir/b c.bin"]);
        assert_eq!(
            parse_porcelain_worktree_changes(" M a.bin\0M  b.bin\0R  new.bin\0old.bin\0MM c.bin\0"),
            vec!["a.bin", "c.bin"]
        );
    }

    #[test]
    fn parses_pointers() {
        let p = b"version https://git-lfs.github.com/spec/v1\noid sha256:abc123\nsize 12\n";
        assert_eq!(parse_pointer(p), Some(("abc123".to_string(), 12)));
        assert_eq!(parse_pointer(b"hello world\n"), None);
        assert_eq!(describe(Some(b"hello"), Some(5)), (None, Some(5)));
        assert_eq!(describe(None, None), (None, None));
    }

    use crate::git::engine::GitEngine;
    use crate::git::types::{ConflictStrategy, LineSelection};

    fn git(dir: &str, args: &[&str]) -> String {
        let out = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn write(dir: &str, file: &str, content: &str) {
        let path = Path::new(dir).join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }

    fn read(dir: &str, file: &str) -> String {
        std::fs::read_to_string(Path::new(dir).join(file)).unwrap()
    }

    fn is_pointer(text: &str) -> bool {
        text.starts_with("version https://git-lfs.github.com/spec/v1")
    }

    /// A repository with LFS installed locally and `*.bin` tracked, or None without git-lfs.
    fn lfs_repo() -> Option<(tempfile::TempDir, String)> {
        if lfs_version().is_none() {
            eprintln!("git-lfs not installed: LFS test skipped");
            return None;
        }
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().to_string();
        git(&p, &["init", "-q", "--initial-branch=main"]);
        git(&p, &["config", "user.email", "t@t.com"]);
        git(&p, &["config", "user.name", "T"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        install(&p).unwrap();
        track(&p, "*.bin", false).unwrap();
        git(&p, &["add", ".gitattributes"]);
        git(&p, &["commit", "-qm", "track bin"]);
        Some((dir, p))
    }

    #[test]
    fn staging_stores_pointers_and_refuses_partial_staging() {
        let Some((_dir, p)) = lfs_repo() else { return };
        write(&p, "a.bin", "big content\n");
        write(&p, "sub/b.bin", "nested content\n");
        write(&p, "plain.txt", "text\n");
        GitEngine::stage_file(&p, "a.bin").unwrap();
        assert!(is_pointer(&git(&p, &["cat-file", "-p", ":a.bin"])), "stage_file stores a pointer");

        GitEngine::stage_all(&p).unwrap();
        assert!(is_pointer(&git(&p, &["cat-file", "-p", ":sub/b.bin"])), "stage_all stores a pointer");
        assert_eq!(git(&p, &["cat-file", "-p", ":plain.txt"]), "text");

        GitEngine::create_commit(&p, "add files", false, false, true).unwrap();
        write(&p, "a.bin", "big content\nmore\n");
        let err = GitEngine::stage_hunk(&p, "a.bin", 0).unwrap_err().to_string();
        assert!(err.contains("Git LFS file"), "{err}");
        let sel = LineSelection { added: vec![(2, 2)], removed: vec![] };
        assert!(GitEngine::stage_lines(&p, "a.bin", &sel).is_err());
    }

    #[test]
    fn status_is_clean_after_commit_and_checkout_materializes_content() {
        let Some((_dir, p)) = lfs_repo() else { return };
        write(&p, "a.bin", "version one\n");
        GitEngine::stage_file(&p, "a.bin").unwrap();
        GitEngine::create_commit(&p, "one", false, false, true).unwrap();
        let status = GitEngine::get_status(&p).unwrap();
        assert!(status.unstaged.is_empty() && status.staged.is_empty(), "{:?}", status);

        git(&p, &["checkout", "-q", "-b", "other"]);
        write(&p, "a.bin", "version two\n");
        GitEngine::stage_file(&p, "a.bin").unwrap();
        GitEngine::create_commit(&p, "two", false, false, true).unwrap();

        // libgit2 writes the pointer; git lfs checkout puts the content back.
        GitEngine::checkout(&p, "main").unwrap();
        assert!(is_pointer(&read(&p, "a.bin")));
        materialize(&p).unwrap();
        assert_eq!(read(&p, "a.bin"), "version one\n");
        let status = GitEngine::get_status(&p).unwrap();
        assert!(status.unstaged.is_empty(), "materialized file is not modified: {:?}", status);
        // libgit2's safe checkout must not mistake the materialized file for a local edit.
        GitEngine::checkout(&p, "other").unwrap();
        materialize(&p).unwrap();
        assert_eq!(read(&p, "a.bin"), "version two\n");
        GitEngine::checkout(&p, "main").unwrap();
        materialize(&p).unwrap();

        write(&p, "a.bin", "edited\n");
        let status = GitEngine::get_status(&p).unwrap();
        assert_eq!(status.unstaged.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), vec!["a.bin"]);
        assert_eq!(status.lfs, vec!["a.bin".to_string()]);

        let engine = GitEngine::open_repo(&p).unwrap();
        let hunks = engine.get_commit_hunks(WIP_SHA, "a.bin").unwrap();
        assert_eq!(hunks.len(), 1, "{:?}", hunks);
        let change = hunks[0].lfs.clone().unwrap();
        assert_eq!((change.old_size, change.new_oid, change.new_size), (Some(12), None, Some(7)));
        assert!(change.old_oid.is_some());
        let committed = engine.get_commit_hunks("other", "a.bin").unwrap();
        let change = committed[0].lfs.clone().unwrap();
        assert_eq!((change.old_size, change.new_size), (Some(12), Some(12)));
        assert_ne!(change.old_oid, change.new_oid);
    }

    #[test]
    fn missing_objects_are_reported() {
        let Some((_dir, p)) = lfs_repo() else { return };
        write(&p, "a.bin", "content\n");
        GitEngine::stage_file(&p, "a.bin").unwrap();
        GitEngine::create_commit(&p, "a", false, false, true).unwrap();
        std::fs::remove_dir_all(Path::new(&p).join(".git").join("lfs").join("objects")).unwrap();
        write(&p, "a.bin", &git(&p, &["cat-file", "-p", "HEAD:a.bin"]));
        materialize(&p).unwrap();
        let info = lfs_info(&p, true).unwrap();
        assert!(info.used && info.initialized && info.version.is_some());
        assert_eq!(info.missing, vec!["a.bin".to_string()]);
    }

    #[test]
    fn track_and_untrack_patterns() {
        let Some((_dir, p)) = lfs_repo() else { return };
        track(&p, "assets/**", false).unwrap();
        track(&p, "weird [x].psd", true).unwrap();
        write(&p, "sub/.gitattributes", "*.dat filter=lfs diff=lfs merge=lfs -text\n");
        let patterns = lfs_info(&p, true).unwrap().patterns;
        let names: Vec<&str> = patterns.iter().map(|p| p.pattern.as_str()).collect();
        assert!(names.contains(&"*.bin") && names.contains(&"assets/**") && names.contains(&"sub/*.dat"), "{names:?}");
        let repo = Repository::open(&p).unwrap();
        assert!(is_lfs_path(&repo, "sub/deep/x.dat"), "nested .gitattributes");
        assert!(is_lfs_path(&repo, "weird [x].psd"));
        assert!(!is_lfs_path(&repo, "readme.md"));

        untrack(&p, "assets/**").unwrap();
        let names: Vec<String> = lfs_info(&p, true).unwrap().patterns.into_iter().map(|p| p.pattern).collect();
        assert!(!names.iter().any(|n| n == "assets/**"), "{names:?}");
    }

    #[test]
    fn lfs_conflicts_take_a_side_only() {
        let Some((_dir, p)) = lfs_repo() else { return };
        write(&p, "a.bin", "base\n");
        GitEngine::stage_file(&p, "a.bin").unwrap();
        GitEngine::create_commit(&p, "base", false, false, true).unwrap();
        git(&p, &["checkout", "-q", "-b", "feature"]);
        write(&p, "a.bin", "theirs\n");
        GitEngine::stage_file(&p, "a.bin").unwrap();
        GitEngine::create_commit(&p, "feature", false, false, true).unwrap();
        git(&p, &["checkout", "-q", "main"]);
        write(&p, "a.bin", "ours\n");
        GitEngine::stage_file(&p, "a.bin").unwrap();
        GitEngine::create_commit(&p, "main", false, false, true).unwrap();

        assert!(!GitEngine::merge(&p, "feature", None, true).unwrap().success);
        assert!(GitEngine::get_conflict_details(&p, "a.bin").unwrap().lfs);
        let err = GitEngine::resolve_conflict(&p, "a.bin", ConflictStrategy::Both).unwrap_err().to_string();
        assert!(err.contains("Ours or Theirs"), "{err}");
        GitEngine::resolve_conflict(&p, "a.bin", ConflictStrategy::Theirs).unwrap();
        materialize(&p).unwrap();
        assert_eq!(read(&p, "a.bin"), "theirs\n");
        GitEngine::complete_merge(&p, None, true).unwrap();
        assert!(GitEngine::get_status(&p).unwrap().unstaged.is_empty());
    }

    #[test]
    fn materialize_fills_pointers_but_never_restores_deleted_files() {
        let Some((_dir, p)) = lfs_repo() else { return };
        write(&p, "a.bin", "content a\n");
        write(&p, "b.bin", "content b\n");
        write(&p, "w [x].bin", "content w\n");
        GitEngine::stage_all(&p).unwrap();
        GitEngine::create_commit(&p, "files", false, false, true).unwrap();
        // libgit2-style working copies: pointers, plus a file deleted by the user (unstaged).
        for f in ["b.bin", "w [x].bin"] {
            write(&p, f, &git(&p, &["cat-file", "-p", &format!(":{}", f)]));
        }
        std::fs::remove_file(Path::new(&p).join("a.bin")).unwrap();

        materialize(&p).unwrap();
        assert!(!Path::new(&p).join("a.bin").exists(), "a deleted file must stay deleted");
        assert_eq!(read(&p, "b.bin"), "content b\n");
        assert_eq!(read(&p, "w [x].bin"), "content w\n", "glob characters are matched literally");
        let status = GitEngine::get_status(&p).unwrap();
        assert_eq!(status.unstaged.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), vec!["a.bin"]);
    }

    #[test]
    fn stash_keeps_lfs_pointers_and_content() {
        let Some((_dir, p)) = lfs_repo() else { return };
        write(&p, "a.bin", "v1\n");
        GitEngine::stage_file(&p, "a.bin").unwrap();
        GitEngine::create_commit(&p, "v1", false, false, true).unwrap();
        write(&p, "a.bin", "v2\n");
        write(&p, "new.bin", "untracked\n");

        GitEngine::stash_create(&p, Some("work"), true, false).unwrap();
        assert_eq!(read(&p, "a.bin"), "v1\n", "working copy is content, not a pointer");
        assert!(!Path::new(&p).join("new.bin").exists());
        assert!(is_pointer(&git(&p, &["cat-file", "-p", "stash@{0}:a.bin"])), "the stash stores a pointer");
        assert!(GitEngine::stash_create(&p, None, false, false).unwrap_err().to_string().contains("No local changes"));

        GitEngine::stash_pop(&p, 0).unwrap();
        assert_eq!(read(&p, "a.bin"), "v2\n");
        assert_eq!(read(&p, "new.bin"), "untracked\n");
        assert!(git(&p, &["stash", "list"]).is_empty());
    }

    #[test]
    fn mark_resolved_stages_lfs_pointers() {
        let Some((_dir, p)) = lfs_repo() else { return };
        write(&p, "a.bin", "base\n");
        GitEngine::stage_file(&p, "a.bin").unwrap();
        GitEngine::create_commit(&p, "base", false, false, true).unwrap();
        git(&p, &["checkout", "-q", "-b", "feature"]);
        write(&p, "a.bin", "theirs\n");
        GitEngine::stage_file(&p, "a.bin").unwrap();
        GitEngine::create_commit(&p, "feature", false, false, true).unwrap();
        git(&p, &["checkout", "-q", "main"]);
        write(&p, "a.bin", "ours\n");
        GitEngine::stage_file(&p, "a.bin").unwrap();
        GitEngine::create_commit(&p, "main", false, false, true).unwrap();
        assert!(!GitEngine::merge(&p, "feature", None, true).unwrap().success);

        if read(&p, "a.bin").contains("<<<<<<<") {
            let err = GitEngine::mark_resolved(&p, "a.bin").unwrap_err().to_string();
            assert!(err.contains("Ours or Theirs"), "{err}");
        }
        write(&p, "a.bin", "merged by hand\n");
        GitEngine::mark_resolved(&p, "a.bin").unwrap();
        assert!(is_pointer(&git(&p, &["cat-file", "-p", ":a.bin"])), "stored as a pointer");
        assert!(!Repository::open(&p).unwrap().index().unwrap().has_conflicts());
    }

    #[test]
    fn track_and_untrack_special_names() {
        let Some((_dir, p)) = lfs_repo() else { return };
        track(&p, "-v.bin", true).unwrap();
        track(&p, "my file [1].psd", true).unwrap();
        let listed: Vec<String> = lfs_info(&p, true).unwrap().patterns.into_iter().map(|p| p.pattern).collect();
        let repo = Repository::open(&p).unwrap();
        assert!(is_lfs_path(&repo, "-v.bin") && is_lfs_path(&repo, "my file [1].psd"), "{listed:?}");
        let special = listed.iter().find(|n| n.contains("psd")).unwrap().clone();
        untrack(&p, &special).unwrap();
        let after: Vec<String> = lfs_info(&p, true).unwrap().patterns.into_iter().map(|p| p.pattern).collect();
        assert!(!after.contains(&special), "{after:?}");
        assert!(!is_lfs_path(&Repository::open(&p).unwrap(), "my file [1].psd"));
        assert!(untrack(&p, "-v.bin").is_ok() || !is_lfs_path(&Repository::open(&p).unwrap(), "-v.bin"));
    }

    #[test]
    fn status_of_many_lfs_candidates_in_one_call() {
        let Some((_dir, p)) = lfs_repo() else { return };
        write(&p, "a.bin", "v1\n");
        write(&p, "b.bin", "b\n");
        GitEngine::stage_all(&p).unwrap();
        GitEngine::create_commit(&p, "files", false, false, true).unwrap();
        write(&p, "a.bin", "v2\n");
        let repo = Repository::open(&p).unwrap();
        let mut candidates: Vec<String> = (0..400).map(|i| format!("deep/{}/missing-{:04}.bin", "x".repeat(40), i)).collect();
        candidates.extend(["a.bin".to_string(), "b.bin".to_string()]);
        let changed = worktree_changed(&repo, &candidates).unwrap();
        assert_eq!(changed, HashSet::from(["a.bin".to_string()]));
        assert_eq!(worktree_changed(&repo, &["a.bin".to_string()]).unwrap().len(), 1);
        assert!(worktree_changed(&repo, &[]).unwrap().is_empty());
        let info = lfs_info(&p, false).unwrap();
        assert!(info.used && info.patterns.is_empty(), "no git lfs commands without details");
    }

    #[test]
    fn escapes_globs_and_batches_arguments() {
        assert_eq!(escape_glob("w [x]*?.bin"), "w \\[x\\]\\*\\?.bin");
        let items: Vec<String> = (0..3000).map(|i| format!("dir/file-{:05}.bin", i)).collect();
        let batches = arg_batches(&items);
        assert!(batches.len() > 1);
        assert_eq!(batches.iter().map(|b| b.len()).sum::<usize>(), items.len());
        assert!(batches.iter().all(|b| b.iter().map(|s| s.len() + 1).sum::<usize>() <= MAX_ARGS_CHARS));
    }

    #[test]
    fn pre_push_hook_uploads_lfs_objects() {
        let Some((dir, p)) = lfs_repo() else { return };
        let remote = dir.path().join("remote.git");
        let remote_str = remote.to_string_lossy().to_string();
        git(&p, &["init", "-q", "--bare", &remote_str]);
        git(&p, &["remote", "add", "origin", &remote_str]);
        // The working tree lives in the temp dir root: keep the bare remote out of it.
        write(&p, ".git/info/exclude", "remote.git/\n");
        write(&p, "a.bin", "uploaded through pre-push\n");
        GitEngine::stage_file(&p, "a.bin").unwrap();
        GitEngine::create_commit(&p, "a", false, false, true).unwrap();
        GitEngine::push(&p, None, None, false).unwrap();
        let oid = parse_pointer(git(&p, &["cat-file", "-p", "HEAD:a.bin"]).as_bytes()).unwrap().0;
        let stored = remote.join("lfs").join("objects").join(&oid[0..2]).join(&oid[2..4]).join(&oid);
        assert!(stored.is_file(), "LFS object not uploaded to {}", stored.display());
    }
}
