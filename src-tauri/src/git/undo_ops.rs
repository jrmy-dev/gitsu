//! Undo of destructive actions that leave nothing in the HEAD reflog: discarding changes,
//! deleting a branch, removing a remote.
//!
//! Each action snapshots what it destroys before it runs (backup refs under
//! `refs/gitsu-backup/` for discarded content and deleted tips) and pushes an in-memory record
//! on a per-repository stack, like `redo.rs` keeps its record. Undo takes the newest record
//! when no HEAD operation happened after it (the HEAD reflog length is the marker) and falls
//! back to the HEAD reflog logic of `engine.rs` otherwise.
//!
//! Undo never overwrites anything: a discard is undone only while the files are exactly what
//! the discard left, a branch only while its name is free, a remote only while its name is free.

use git2::{ConfigLevel, ObjectType, Oid, Repository};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use super::engine::{index_entry, list_paths, validate_workdir_path};
use super::types::{GitError, GitResult, UndoPlan};

const MAX_RECORDS: usize = 20;
const MAX_DISCARD_BACKUPS: usize = 30;
/// Backup refs of deleted branches and tags kept per repository (the oldest are pruned).
const MAX_REF_BACKUPS: usize = 100;
/// Total size of the files one discard snapshots. Above it the discard runs, but cannot be undone.
const MAX_SNAPSHOT_BYTES: u64 = 64 * 1024 * 1024;
const BACKUP_ROOT: &str = "refs/gitsu-backup";

fn git_err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

/// One file as the working tree and the index hold it (the blob, and the mode it is written with).
#[derive(Debug, Clone, PartialEq)]
struct FileState {
    work: Option<(Oid, u32)>,
    index: Option<(Oid, u32)>,
}

#[derive(Debug, Clone)]
struct DiscardedFile {
    path: String,
    before: FileState,
    after: FileState,
}

#[derive(Debug, Clone)]
enum TrackingRef {
    Direct(Oid),
    Symbolic(String),
}

#[derive(Debug, Clone)]
enum Op {
    Discard {
        files: Vec<DiscardedFile>,
        /// Backup ref holding the discarded working tree content.
        backup: String,
    },
    DeleteBranch {
        name: String,
        tip: Oid,
        /// `branch.<name>.remote` and `.merge`.
        /// Every `branch.<name>.*` entry (full key, value): upstream, rebase mode, description…
        config: Vec<(String, String)>,
        /// The branch was also deleted on this remote: that copy stays deleted.
        remote_deleted: Option<String>,
    },
    RemoveRemote {
        name: String,
        /// Every `remote.<name>.*` entry of the repository config, in file order (repeated keys keep their order).
        entries: Vec<(String, String)>,
        /// `branch.<b>.remote` / `.merge` of the branches that tracked it.
        branch_config: Vec<(String, String)>,
        tracking: Vec<(String, TrackingRef)>,
    },
}

#[derive(Debug, Clone)]
struct Record {
    op: Op,
    /// HEAD reflog length when the record was made, or when the HEAD operation above it was undone.
    marker: usize,
}

fn stacks() -> &'static Mutex<HashMap<String, Vec<Record>>> {
    static STACKS: OnceLock<Mutex<HashMap<String, Vec<Record>>>> = OnceLock::new();
    STACKS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn key(repo_path: &str) -> String {
    crate::repo_manager::path_key(repo_path)
}

/// What a discard's Undo does not cover, reported to the caller of the discard command.
#[derive(Debug, Default, Clone, PartialEq, serde::Serialize)]
pub struct UndoCoverage {
    /// Paths Undo cannot bring back, each with its reason ("big.bin (too large to back up)").
    pub uncovered: Vec<String>,
    /// The discard ran but its backup could not be written: Undo cannot restore any of it.
    pub warning: Option<String>,
}

fn coverage_store() -> &'static Mutex<HashMap<String, UndoCoverage>> {
    static STORE: OnceLock<Mutex<HashMap<String, UndoCoverage>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The coverage of the discard that just ran in `repo_path` (call it under the same write lock).
pub(crate) fn take_coverage(repo_path: &str) -> UndoCoverage {
    crate::util::lock(coverage_store()).remove(&key(repo_path)).unwrap_or_default()
}

fn reflog_len(repo: &Repository) -> usize {
    repo.reflog("HEAD").map(|r| r.len()).unwrap_or(0)
}

/// Length of the HEAD reflog, to pass to `restamp` after a HEAD undo.
pub(crate) fn head_log_len(repo: &Repository) -> usize {
    reflog_len(repo)
}

fn push(repo_path: &str, repo: &Repository, op: Op) {
    let marker = reflog_len(repo);
    let mut all = crate::util::lock(stacks());
    let stack = all.entry(key(repo_path)).or_default();
    stack.push(Record { op, marker });
    if stack.len() > MAX_RECORDS {
        stack.remove(0);
    }
}

/// A HEAD operation was undone (`log_before`: the reflog length just before). The undone
/// operation and the undo's own entries cancel out, so a record becomes the newest operation
/// again only once every HEAD operation made after it has been undone.
pub(crate) fn restamp(repo_path: &str, log_before: usize) {
    let Ok(repo) = Repository::open(repo_path) else { return };
    let added = reflog_len(&repo).saturating_sub(log_before);
    if let Some(stack) = crate::util::lock(stacks()).get_mut(&key(repo_path)) {
        for r in stack.iter_mut() {
            r.marker += added + 1;
        }
    }
}

// ── Backup refs ──────────────────────────────────────────────────────────────

/// `<prefix>/<timestamp>` (with a counter when taken), neither a ref nor a ref directory yet.
fn unique_base(repo: &Repository, prefix: &str) -> String {
    let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string();
    let taken = |name: &str| {
        repo.find_reference(name).is_ok()
            || repo.references_glob(&format!("{}/*", name)).map(|mut r| r.next().is_some()).unwrap_or(false)
    };
    let mut name = format!("{}/{}", prefix, stamp);
    let mut n = 2;
    while taken(&name) {
        name = format!("{}/{}-{}", prefix, stamp, n);
        n += 1;
    }
    name
}

fn backup_signature() -> git2::Signature<'static> {
    git2::Signature::now("Gitsu", "backup@gitsu.invalid").expect("static signature")
}

/// A parentless commit holding `entries` (path, blob, mode), kept alive by `refname`.
fn backup_tree_ref(repo: &Repository, refname: &str, entries: &[(&str, Oid, u32)], message: &str) -> GitResult<()> {
    let mut idx = git2::Index::new()?;
    for (path, id, mode) in entries {
        let size = repo.find_blob(*id).map(|b| b.size()).unwrap_or(0);
        idx.add(&index_entry(path, *mode, *id, size))?;
    }
    let tree = repo.find_tree(idx.write_tree_to(repo)?)?;
    let sig = backup_signature();
    repo.commit(Some(refname), &sig, &sig, message, &tree, &[])?;
    Ok(())
}

/// Keeps the newest `MAX_REF_BACKUPS` backup refs of deleted branches and tags. The stamp is the
/// last path component of `refs/gitsu-backup/{branches,tags}/<name>/<stamp>`.
pub(crate) fn prune_ref_backups(repo: &Repository) {
    for kind in ["branches", "tags"] {
        let Ok(refs) = repo.references_glob(&format!("{}/{}/*", BACKUP_ROOT, kind)) else { continue };
        let mut all: Vec<(String, String)> = refs
            .flatten()
            .filter_map(|r| r.name().map(|n| (n.rsplit('/').next().unwrap_or("").to_string(), n.to_string())))
            .collect();
        all.sort();
        let excess = all.len().saturating_sub(MAX_REF_BACKUPS);
        for (_, name) in all.into_iter().take(excess) {
            if let Ok(mut r) = repo.find_reference(&name) {
                let _ = r.delete();
            }
        }
    }
}

fn prune_discard_backups(repo: &Repository) {
    let prefix = format!("{}/discards/", BACKUP_ROOT);
    let Ok(refs) = repo.references_glob(&format!("{}*", prefix)) else { return };
    let mut by_stamp: std::collections::BTreeMap<String, Vec<String>> = Default::default();
    for r in refs.flatten() {
        let Some(name) = r.name() else { continue };
        let stamp = name.trim_start_matches(&prefix).split('/').next().unwrap_or("").to_string();
        by_stamp.entry(stamp).or_default().push(name.to_string());
    }
    let excess = by_stamp.len().saturating_sub(MAX_DISCARD_BACKUPS);
    for (_, names) in by_stamp.into_iter().take(excess) {
        for n in names {
            if let Ok(mut r) = repo.find_reference(&n) {
                let _ = r.delete();
            }
        }
    }
}

// ── Discard ──────────────────────────────────────────────────────────────────

#[cfg(unix)]
fn work_mode(meta: &std::fs::Metadata) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    if meta.permissions().mode() & 0o111 != 0 { 0o100755 } else { 0o100644 }
}

#[cfg(not(unix))]
fn work_mode(_: &std::fs::Metadata) -> u32 {
    0o100644
}

/// The state of `rel` now; `write` stores the working file as a blob (needed for the "before"
/// side), otherwise the blob id is only computed. The error says why a snapshot cannot hold it
/// faithfully (symbolic links, folders, files past the budget, unreadable files).
fn capture(repo: &Repository, workdir: &Path, rel: &str, write: bool, budget: &mut u64) -> Result<FileState, &'static str> {
    let abs = workdir.join(rel);
    let work = match abs.symlink_metadata() {
        Ok(m) if m.is_file() => {
            if m.len() > *budget {
                return Err("too large to back up");
            }
            *budget -= m.len();
            let bytes = std::fs::read(&abs).map_err(|_| "unreadable")?;
            let id = if write { repo.blob(&bytes) } else { Oid::hash_object(ObjectType::Blob, &bytes) }.map_err(|_| "could not be backed up")?;
            Some((id, work_mode(&m)))
        }
        Ok(_) => return Err("symbolic link or folder"),
        Err(_) => None,
    };
    let mut index = repo.index().map_err(|_| "index unreadable")?;
    index.read(false).map_err(|_| "index unreadable")?;
    let index = index.get_path(Path::new(rel), 0).map(|e| (e.id, e.mode));
    Ok(FileState { work, index })
}

pub(crate) struct DiscardSnapshot {
    files: Vec<(String, FileState)>,
}

/// Snapshots `paths` before a discard, one by one: a file `capture` cannot hold is listed in the
/// second value (with the reason) and does not stop the others from being covered. With `write`
/// false nothing is stored (the dry run behind `discard_coverage`).
fn snapshot_files(repo_path: &str, paths: &[String], write: bool) -> (Vec<(String, FileState)>, Vec<String>) {
    let unreadable = |why: &str| (Vec::new(), paths.iter().map(|p| format!("{} ({})", p, why)).collect());
    let Ok(repo) = Repository::open(repo_path) else { return unreadable("repository unreadable") };
    let Some(workdir) = repo.workdir().map(Path::to_path_buf) else { return unreadable("no working tree") };
    let mut budget = MAX_SNAPSHOT_BYTES;
    let (mut files, mut uncovered) = (Vec::with_capacity(paths.len()), Vec::new());
    for p in paths {
        match validate_workdir_path(p) {
            Err(_) => uncovered.push(format!("{} (invalid path)", p)),
            Ok(rel) => match capture(&repo, &workdir, &rel, write, &mut budget) {
                Ok(state) => files.push((rel, state)),
                Err(why) => uncovered.push(format!("{} ({})", rel, why)),
            },
        }
    }
    (files, uncovered)
}

pub(crate) fn snapshot_discard(repo_path: &str, paths: &[String]) -> (Option<DiscardSnapshot>, Vec<String>) {
    let (files, uncovered) = snapshot_files(repo_path, paths, true);
    ((!files.is_empty()).then_some(DiscardSnapshot { files }), uncovered)
}

/// The paths of a planned discard that Undo will not be able to bring back (with the reason),
/// so the confirmation can say so before anything is deleted.
pub(crate) fn discard_coverage(repo_path: &str, paths: &[String]) -> Vec<String> {
    snapshot_files(repo_path, paths, false).1
}

/// Records the discard that just ran. Nothing is recorded when it changed nothing. An error
/// means the discard cannot be undone: its backup could not be written.
pub(crate) fn record_discard(repo_path: &str, snap: DiscardSnapshot) -> Result<(), String> {
    const FAILED: &str = "The discard went through, but its backup could not be written: Undo cannot restore these changes";
    let repo = Repository::open(repo_path).map_err(|_| FAILED.to_string())?;
    let workdir = repo.workdir().map(Path::to_path_buf).ok_or_else(|| FAILED.to_string())?;
    let (mut files, mut skipped) = (Vec::new(), 0);
    for (path, before) in snap.files {
        let mut budget = u64::MAX;
        // A path that is no longer a plain file (a folder now sits there) cannot be compared
        // later: it is left out, the others stay undoable.
        let Ok(after) = capture(&repo, &workdir, &path, false, &mut budget) else {
            skipped += 1;
            continue;
        };
        if after != before {
            files.push(DiscardedFile { path, before, after });
        }
    }
    if files.is_empty() {
        return if skipped > 0 { Err(FAILED.to_string()) } else { Ok(()) };
    }
    let base = unique_base(&repo, &format!("{}/discards", BACKUP_ROOT));
    let work: Vec<(&str, Oid, u32)> = files.iter().filter_map(|f| f.before.work.map(|(id, m)| (f.path.as_str(), id, m))).collect();
    let index: Vec<(&str, Oid, u32)> = files.iter().filter_map(|f| f.before.index.map(|(id, m)| (f.path.as_str(), id, m))).collect();
    let message = format!("discarded changes to {}", list_paths(&files.iter().map(|f| f.path.clone()).collect::<Vec<_>>()));
    let work_ref = format!("{}/worktree", base);
    if !work.is_empty() && backup_tree_ref(&repo, &work_ref, &work, &message).is_err() {
        return Err(FAILED.to_string());
    }
    if !index.is_empty() && backup_tree_ref(&repo, &format!("{}/index", base), &index, &message).is_err() {
        return Err(FAILED.to_string());
    }
    prune_discard_backups(&repo);
    push(repo_path, &repo, Op::Discard { files, backup: base });
    Ok(())
}

/// Runs `discard` on `paths` and records it for Undo.
pub(crate) fn track_discard<T>(repo_path: &str, paths: &[String], discard: impl FnOnce() -> GitResult<T>) -> GitResult<T> {
    crate::util::lock(coverage_store()).remove(&key(repo_path));
    let (snap, uncovered) = snapshot_discard(repo_path, paths);
    let out = discard()?;
    let warning = snap.and_then(|snap| record_discard(repo_path, snap).err());
    if warning.is_some() || !uncovered.is_empty() {
        crate::util::lock(coverage_store()).insert(key(repo_path), UndoCoverage { uncovered, warning });
    }
    Ok(out)
}

fn changed_since(repo: &Repository, files: &[DiscardedFile]) -> Vec<String> {
    let Some(workdir) = repo.workdir().map(Path::to_path_buf) else { return files.iter().map(|f| f.path.clone()).collect() };
    files
        .iter()
        .filter(|f| {
            let mut budget = u64::MAX;
            capture(repo, &workdir, &f.path, false, &mut budget).ok().as_ref() != Some(&f.after)
        })
        .map(|f| f.path.clone())
        .collect()
}

fn restore_files(repo: &Repository, files: &[DiscardedFile]) -> GitResult<()> {
    let workdir = repo.workdir().ok_or_else(|| git_err("Bare repositories have no working tree"))?.to_path_buf();
    let mut index = repo.index()?;
    index.read(false)?;
    for f in files {
        let abs = workdir.join(&f.path);
        match f.before.work {
            Some((id, mode)) => {
                if let Some(dir) = abs.parent() {
                    std::fs::create_dir_all(dir).map_err(|e| git_err(format!("Cannot restore '{}': {}", f.path, e)))?;
                }
                let blob = repo.find_blob(id)?;
                std::fs::write(&abs, blob.content()).map_err(|e| git_err(format!("Cannot restore '{}': {}", f.path, e)))?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let bits = if mode == 0o100755 { 0o755 } else { 0o644 };
                    let _ = std::fs::set_permissions(&abs, std::fs::Permissions::from_mode(bits));
                }
                #[cfg(not(unix))]
                let _ = mode;
            }
            None => {
                if abs.symlink_metadata().is_ok_and(|m| m.is_file()) {
                    std::fs::remove_file(&abs).map_err(|e| git_err(format!("Cannot remove '{}': {}", f.path, e)))?;
                }
            }
        }
        match f.before.index {
            Some((id, mode)) => {
                let size = repo.find_blob(id).map(|b| b.size()).unwrap_or(0);
                index.add(&index_entry(&f.path, mode, id, size))?;
            }
            None => {
                if index.get_path(Path::new(&f.path), 0).is_some() {
                    index.remove_path(Path::new(&f.path))?;
                }
            }
        }
    }
    index.write()?;
    Ok(())
}

// ── Delete branch ────────────────────────────────────────────────────────────

/// What `delete_branch` must keep: the tip under a backup ref, and the upstream settings.
pub(crate) struct BranchSnapshot {
    name: String,
    tip: Oid,
    config: Vec<(String, String)>,
}

/// `section.<name>.<var>`: the variable of subsection `name`. A longer subsection that merely
/// starts with `name` (`remote.a.b.url` for `a`) does not match.
fn var_of<'k>(key: &'k str, section: &str, name: &str) -> Option<&'k str> {
    let rest = key.strip_prefix(section)?.strip_prefix('.')?.strip_prefix(name)?.strip_prefix('.')?;
    (!rest.contains('.')).then_some(rest)
}

/// Every `section.<name>.*` entry of the local config, in file order.
fn subsection_entries(repo: &Repository, section: &str, name: &str) -> GitResult<Vec<(String, String)>> {
    let cfg = repo.config()?.open_level(ConfigLevel::Local)?;
    let mut out = Vec::new();
    let mut all = cfg.entries(None)?;
    while let Some(entry) = all.next() {
        let entry = entry?;
        let (Some(k), Some(v)) = (entry.name(), entry.value()) else { continue };
        if var_of(k, section, name).is_some() {
            out.push((k.to_string(), v.to_string()));
        }
    }
    Ok(out)
}

/// Writes the backup ref of local branch `name` before it is deleted. An error means the tip
/// could not be saved: the deletion must not go ahead.
pub(crate) fn snapshot_branch(repo: &Repository, name: &str) -> GitResult<BranchSnapshot> {
    let tip = repo.find_branch(name, git2::BranchType::Local)?.get().peel_to_commit()?.id();
    let backup = unique_base(repo, &format!("{}/branches/{}", BACKUP_ROOT, name));
    repo.reference(&backup, tip, false, &format!("backup of {} before delete", name))?;
    prune_ref_backups(repo);
    let config = subsection_entries(repo, "branch", name)?;
    Ok(BranchSnapshot { name: name.to_string(), tip, config })
}

pub(crate) fn record_branch_delete(repo_path: &str, snap: BranchSnapshot) {
    let Ok(repo) = Repository::open(repo_path) else { return };
    push(
        repo_path,
        &repo,
        Op::DeleteBranch { name: snap.name, tip: snap.tip, config: snap.config, remote_deleted: None },
    );
}

/// The branch `name` of `remote` (its tip as last fetched) was deleted on the server. Undo can only
/// bring it back locally: when the local branch is gone too, the record of that deletion is
/// extended, otherwise a new record restores it as a local branch.
pub(crate) fn record_remote_branch_delete(repo_path: &str, remote: &str, name: &str, tip: Oid) {
    let Ok(repo) = Repository::open(repo_path) else { return };
    {
        let mut all = crate::util::lock(stacks());
        if let Some(Record { op: Op::DeleteBranch { name: n, tip: t, remote_deleted, .. }, .. }) =
            all.get_mut(&key(repo_path)).and_then(|s| s.last_mut())
        {
            if n == name && *t == tip {
                *remote_deleted = Some(remote.to_string());
                return;
            }
        }
    }
    if repo.find_branch(name, git2::BranchType::Local).is_ok() {
        return;
    }
    let backup = unique_base(&repo, &format!("{}/branches/{}/{}", BACKUP_ROOT, remote, name));
    if repo.reference(&backup, tip, false, &format!("backup of {}/{} before delete", remote, name)).is_err() {
        return;
    }
    prune_ref_backups(&repo);
    push(
        repo_path,
        &repo,
        Op::DeleteBranch { name: name.to_string(), tip, config: Vec::new(), remote_deleted: Some(remote.to_string()) },
    );
}

fn restore_branch(repo: &Repository, name: &str, tip: Oid, config: &[(String, String)]) -> GitResult<()> {
    let commit = repo.find_commit(tip)?;
    repo.branch(name, &commit, false)?;
    let mut cfg = repo.config()?.open_level(ConfigLevel::Local)?;
    let remote_key = format!("branch.{}.remote", name);
    // An upstream on a remote that no longer exists would only point nowhere.
    let upstream_ok = config
        .iter()
        .find(|(k, _)| *k == remote_key)
        .map(|(_, remote)| remote == "." || repo.find_remote(remote).is_ok())
        .unwrap_or(true);
    for (k, v) in config {
        if !upstream_ok && var_of(k, "branch", name).is_some_and(|var| var == "remote" || var == "merge") {
            continue;
        }
        // A push remote that was removed meanwhile would only make pushes fail.
        if var_of(k, "branch", name) == Some("pushremote") && repo.find_remote(v).is_err() {
            continue;
        }
        // "$^" matches nothing: the value is appended, repeated keys keep their order.
        cfg.set_multivar(k, "$^", v)?;
    }
    Ok(())
}

// ── Remove remote ────────────────────────────────────────────────────────────

pub(crate) struct RemoteSnapshot {
    name: String,
    entries: Vec<(String, String)>,
    branch_config: Vec<(String, String)>,
    tracking: Vec<(String, TrackingRef)>,
}

pub(crate) fn snapshot_remote(repo: &Repository, name: &str) -> GitResult<RemoteSnapshot> {
    let cfg = repo.config()?.open_level(ConfigLevel::Local)?;
    let entries = subsection_entries(repo, "remote", name)?;
    let mut tracking_branches = Vec::new();
    let mut all = cfg.entries(None)?;
    while let Some(entry) = all.next() {
        let entry = entry?;
        let (Some(k), Some(v)) = (entry.name(), entry.value()) else { continue };
        if let Some(branch) = k.strip_prefix("branch.").and_then(|r| r.strip_suffix(".remote")) {
            if v == name {
                tracking_branches.push(branch.to_string());
            }
        }
    }
    let mut branch_config = Vec::new();
    for b in tracking_branches {
        for suffix in ["remote", "merge"] {
            let k = format!("branch.{}.{}", b, suffix);
            if let Ok(v) = cfg.get_string(&k) {
                branch_config.push((k, v));
            }
        }
    }
    let mut tracking = Vec::new();
    for r in repo.references_glob(&format!("refs/remotes/{}/*", name))?.flatten() {
        let Some(rn) = r.name() else { continue };
        if let Some(target) = r.symbolic_target() {
            tracking.push((rn.to_string(), TrackingRef::Symbolic(target.to_string())));
        } else if let Some(oid) = r.target() {
            tracking.push((rn.to_string(), TrackingRef::Direct(oid)));
        }
    }
    Ok(RemoteSnapshot { name: name.to_string(), entries, branch_config, tracking })
}

/// Config entries of remotes whose names merely start with `<name>.` (`a.b` for `a`): libgit2
/// deletes them together with `a`, so `remove_remote` puts them back.
pub(crate) fn dotted_neighbour_entries(repo: &Repository, name: &str) -> GitResult<Vec<(String, String)>> {
    let cfg = repo.config()?.open_level(ConfigLevel::Local)?;
    let prefix = format!("remote.{}.", name);
    let mut out = Vec::new();
    let mut all = cfg.entries(None)?;
    while let Some(entry) = all.next() {
        let entry = entry?;
        let (Some(k), Some(v)) = (entry.name(), entry.value()) else { continue };
        if k.starts_with(&prefix) && var_of(k, "remote", name).is_none() {
            out.push((k.to_string(), v.to_string()));
        }
    }
    Ok(out)
}

/// Adds back the entries whose key is gone (a key libgit2 left alone is not duplicated).
pub(crate) fn restore_missing_entries(repo: &Repository, entries: &[(String, String)]) -> GitResult<()> {
    let mut cfg = repo.config()?.open_level(ConfigLevel::Local)?;
    let mut seen: Vec<&str> = Vec::new();
    for (k, _) in entries {
        if seen.contains(&k.as_str()) {
            continue;
        }
        seen.push(k);
        if cfg.get_entry(k).is_err() {
            for (_, v) in entries.iter().filter(|(key, _)| key == k) {
                cfg.set_multivar(k, "$^", v)?;
            }
        }
    }
    Ok(())
}

pub(crate) fn record_remote_remove(repo_path: &str, snap: RemoteSnapshot) {
    let Ok(repo) = Repository::open(repo_path) else { return };
    push(
        repo_path,
        &repo,
        Op::RemoveRemote { name: snap.name, entries: snap.entries, branch_config: snap.branch_config, tracking: snap.tracking },
    );
}

fn restore_remote(
    repo: &Repository,
    entries: &[(String, String)],
    branch_config: &[(String, String)],
    tracking: &[(String, TrackingRef)],
) -> GitResult<()> {
    let mut cfg = repo.config()?.open_level(ConfigLevel::Local)?;
    let mut keys: Vec<(&str, Vec<&str>)> = Vec::new();
    for (k, v) in entries {
        match keys.iter_mut().find(|(key, _)| key == k) {
            Some((_, values)) => values.push(v),
            None => keys.push((k, vec![v])),
        }
    }
    for (k, values) in keys {
        for v in values {
            // "$^" matches nothing: the value is appended, repeated keys (fetch refspecs) keep their order.
            cfg.set_multivar(k, "$^", v)?;
        }
    }
    for (k, v) in branch_config {
        let branch = k.strip_prefix("branch.").and_then(|r| r.rsplit_once('.')).map(|(b, _)| b);
        if branch.is_some_and(|b| repo.find_branch(b, git2::BranchType::Local).is_ok()) {
            cfg.set_str(k, v)?;
        }
    }
    for (name, target) in tracking {
        if let TrackingRef::Direct(oid) = target {
            if repo.find_commit(*oid).is_ok() {
                repo.reference(name, *oid, true, "restored by undo")?;
            }
        }
    }
    for (name, target) in tracking {
        if let TrackingRef::Symbolic(t) = target {
            if repo.find_reference(t).is_ok() {
                repo.reference_symbolic(name, t, true, "restored by undo")?;
            }
        }
    }
    Ok(())
}

// ── Plan and execution ───────────────────────────────────────────────────────

fn plural(n: usize, word: &str) -> String {
    format!("{} {}{}", n, word, if n == 1 { "" } else { "s" })
}

enum Validity {
    /// The record can no longer apply (the branch exists again, …): dropped.
    Stale,
    Plan(UndoPlan),
}

fn plan_of(repo: &Repository, op: &Op) -> Validity {
    let plan = |kind: &str, operation: String, description: String, target: Option<Oid>| {
        Validity::Plan(UndoPlan {
            can_undo: true,
            action: kind.to_string(),
            kind: kind.to_string(),
            description,
            operation,
            target_sha: target.map(|o| o.to_string()),
            requires_stash: false,
        })
    };
    match op {
        Op::Discard { files, .. } => {
            let names: Vec<String> = files.iter().map(|f| f.path.clone()).collect();
            let what = if files.len() == 1 { files[0].path.clone() } else { plural(files.len(), "file") };
            plan(
                "discard",
                format!("Discard changes to {}", what),
                format!("Restore the discarded changes to {}; refused if the files have changed since the discard", list_paths(&names)),
                None,
            )
        }
        Op::DeleteBranch { name, tip, remote_deleted, .. } => {
            if repo.find_branch(name, git2::BranchType::Local).is_ok() || repo.find_commit(*tip).is_err() {
                return Validity::Stale;
            }
            // The period only separates the sentence from a following note.
            let note = remote_deleted
                .as_ref()
                .map(|r| format!(". The copy on “{}” stays deleted: push the branch to publish it again.", r))
                .unwrap_or_default();
            plan(
                "delete-branch",
                format!("Delete branch “{}”", name),
                format!("Recreate branch “{}” at {}{}", name, &tip.to_string()[..7], note),
                Some(*tip),
            )
        }
        Op::RemoveRemote { name, entries, .. } => {
            if repo.find_remote(name).is_ok() {
                return Validity::Stale;
            }
            let url = entries.iter().find(|(k, _)| k.ends_with(".url")).map(|(_, v)| v.as_str()).unwrap_or("");
            plan(
                "remove-remote",
                format!("Remove remote “{}”", name),
                format!("Add remote “{}” ({}) back with its URLs, refspecs and remote-tracking branches", name, url),
                None,
            )
        }
    }
}

/// The plan of the newest operation when it is a recorded destructive action, or `None` when the
/// HEAD reflog has a newer one (or nothing is recorded). Stale records are dropped on the way.
pub(crate) fn newest_plan(repo_path: &str) -> Option<UndoPlan> {
    let repo = Repository::open(repo_path).ok()?;
    let len = reflog_len(&repo);
    let mut all = crate::util::lock(stacks());
    let stack = all.get_mut(&key(repo_path))?;
    while let Some(top) = stack.last() {
        if top.marker != len {
            return None;
        }
        match plan_of(&repo, &top.op) {
            Validity::Stale => {
                stack.pop();
            }
            Validity::Plan(p) => return Some(p),
        }
    }
    None
}

/// Undoes the newest recorded action when it is the newest operation. `Ok(false)`: nothing
/// applies, the HEAD operation logic takes over.
pub(crate) fn undo_newest(repo_path: &str) -> GitResult<bool> {
    let repo = Repository::open(repo_path)?;
    if newest_plan(repo_path).is_none() {
        return Ok(false);
    }
    let record = {
        let mut all = crate::util::lock(stacks());
        all.get_mut(&key(repo_path)).and_then(|s| s.pop())
    };
    let Some(record) = record else { return Ok(false) };
    let result = match &record.op {
        Op::Discard { files, backup } => {
            let changed = changed_since(&repo, files);
            if changed.is_empty() {
                restore_files(&repo, files)
            } else {
                Err(git_err(format!(
                    "Cannot undo the discard: {} changed since. Nothing was overwritten; the discarded content is still saved in {}/ (git checkout <ref> -- <path> restores it). Put the files back as the discard left them to retry.",
                    list_paths(&changed),
                    backup
                )))
            }
        }
        Op::DeleteBranch { name, tip, config, .. } => restore_branch(&repo, name, *tip, config),
        Op::RemoveRemote { entries, branch_config, tracking, .. } => restore_remote(&repo, entries, branch_config, tracking),
    };
    // A refused or failed undo keeps its record, so it can be retried once the cause is gone.
    match result {
        Ok(()) => Ok(true),
        Err(e) => {
            crate::util::lock(stacks()).entry(key(repo_path)).or_default().push(record);
            Err(e)
        }
    }
}

/// Whether a HEAD checkout of `target` would overwrite local changes: a path the checkout
/// changes is also modified, staged or untracked here, or one of them is a directory holding
/// the other. libgit2 1.9 no longer reports conflicts in a dry-run checkout, so this compares
/// the two sets itself.
pub(crate) fn checkout_would_conflict(repo: &Repository, target: Oid) -> bool {
    let Ok(target_tree) = repo.find_commit(target).and_then(|c| c.tree()) else { return false };
    let head_tree = repo.head().and_then(|h| h.peel_to_tree()).ok();
    let Ok(diff) = repo.diff_tree_to_tree(head_tree.as_ref(), Some(&target_tree), None) else { return false };
    let ignore_case = repo.config().and_then(|c| c.get_bool("core.ignorecase")).unwrap_or(false);
    let norm = |p: &str| {
        let p = p.trim_end_matches('/');
        if ignore_case { p.to_lowercase() } else { p.to_string() }
    };
    let changed: Vec<String> = diff
        .deltas()
        .flat_map(|d| [d.old_file().path(), d.new_file().path()])
        .flatten()
        .filter_map(|p| p.to_str())
        .map(norm)
        .collect();
    if changed.is_empty() {
        return false;
    }
    // Untracked directories are reported once (`dir/`), not walked: a prefix match covers them.
    let mut opts = git2::StatusOptions::new();
    opts.include_untracked(true).recurse_untracked_dirs(false).include_ignored(false);
    let Ok(statuses) = repo.statuses(Some(&mut opts)) else { return true };
    let nested = |outer: &str, inner: &str| inner.len() > outer.len() && inner.starts_with(outer) && inner.as_bytes()[outer.len()] == b'/';
    statuses.iter().filter_map(|e| e.path().map(norm)).any(|local| {
        changed.iter().any(|c| *c == local || nested(c, &local) || nested(&local, c))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::GitEngine;
    use std::process::Command;

    fn git(dir: &str, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().to_string();
        git(&p, &["init", "-q", "--initial-branch=main"]);
        git(&p, &["config", "user.email", "me@x.com"]);
        git(&p, &["config", "user.name", "Me"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        for (f, c) in [("a.txt", "a1\na2\n"), ("b.txt", "b1\n")] {
            std::fs::write(Path::new(&p).join(f), c).unwrap();
        }
        git(&p, &["add", "-A"]);
        git(&p, &["commit", "-q", "-m", "c1"]);
        (dir, p)
    }

    fn read(p: &str, f: &str) -> Vec<u8> {
        std::fs::read(Path::new(p).join(f)).unwrap()
    }

    fn write(p: &str, f: &str, c: &[u8]) {
        std::fs::write(Path::new(p).join(f), c).unwrap();
    }

    #[test]
    fn checkout_conflict_covers_untracked_directories_and_case() {
        let (_d, p) = repo();
        let repo_at = || Repository::open(&p).unwrap();
        let commit_with = |file: &str| {
            git(&p, &["checkout", "-q", "--detach", "main"]);
            if let Some(dir) = Path::new(file).parent() {
                std::fs::create_dir_all(Path::new(&p).join(dir)).unwrap();
            }
            write(&p, file, b"tracked\n");
            git(&p, &["add", "--", file]);
            git(&p, &["commit", "-q", "-m", file]);
            let sha = git(&p, &["rev-parse", "HEAD"]);
            git(&p, &["checkout", "-q", "main"]);
            Oid::from_str(&sha).unwrap()
        };
        let adds_file = commit_with("build");
        let adds_nested = commit_with("out/log.txt");
        let adds_upper = commit_with("README.md");

        std::fs::create_dir_all(Path::new(&p).join("build")).unwrap();
        write(&p, "build/out.txt", b"local\n");
        assert!(checkout_would_conflict(&repo_at(), adds_file), "untracked dir where a file lands");
        std::fs::remove_dir_all(Path::new(&p).join("build")).unwrap();

        write(&p, "out", b"local\n");
        assert!(checkout_would_conflict(&repo_at(), adds_nested), "untracked file where a dir lands");
        std::fs::remove_file(Path::new(&p).join("out")).unwrap();

        assert!(!checkout_would_conflict(&repo_at(), adds_upper), "clean tree");
        git(&p, &["config", "core.ignorecase", "true"]);
        write(&p, "readme.md", b"local\n");
        assert!(checkout_would_conflict(&repo_at(), adds_upper), "case-only clash under core.ignorecase");
    }

    #[test]
    fn undo_restores_a_discarded_file_and_an_untracked_one() {
        let (_d, p) = repo();
        write(&p, "a.txt", b"edited\n");
        write(&p, "new.txt", b"brand new\n");
        GitEngine::discard_files(&p, &["a.txt".into(), "new.txt".into()], false).unwrap();
        assert_eq!(read(&p, "a.txt"), b"a1\na2\n");
        assert!(!Path::new(&p).join("new.txt").exists());

        let plan = GitEngine::describe_undo(&p).unwrap();
        assert!(plan.can_undo);
        assert_eq!(plan.kind, "discard");
        assert!(plan.operation.contains("2 files"), "{}", plan.operation);
        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(read(&p, "a.txt"), b"edited\n");
        assert_eq!(read(&p, "new.txt"), b"brand new\n");
        assert_eq!(git(&p, &["status", "--porcelain"]), "M a.txt\n?? new.txt");
        assert!(git(&p, &["for-each-ref", "refs/gitsu-backup/discards/"]).contains("/worktree"), "backup ref kept");
    }

    #[test]
    fn undo_of_a_staged_discard_restores_the_index_too() {
        let (_d, p) = repo();
        write(&p, "a.txt", b"staged\n");
        git(&p, &["add", "a.txt"]);
        write(&p, "a.txt", b"staged\nunstaged\n");
        GitEngine::discard_changes(&p, "a.txt", true).unwrap();
        assert_eq!(git(&p, &["status", "--porcelain"]), "");
        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(read(&p, "a.txt"), b"staged\nunstaged\n");
        assert_eq!(git(&p, &["show", ":a.txt"]), "staged");
        assert_eq!(git(&p, &["status", "--porcelain"]), "MM a.txt");
    }

    #[test]
    fn undo_keeps_crlf_bytes_exactly() {
        let (_d, p) = repo();
        write(&p, "a.txt", b"x\r\ny\r\n");
        GitEngine::discard_changes(&p, "a.txt", false).unwrap();
        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(read(&p, "a.txt"), b"x\r\ny\r\n");
    }

    #[test]
    fn undo_of_a_hunk_discard_restores_the_whole_file() {
        let (_d, p) = repo();
        write(&p, "a.txt", b"a1\nchanged\n");
        crate::git::discard::discard_hunk(&p, "a.txt", 0, crate::git::discard::DiscardSide::Unstaged).unwrap();
        assert_eq!(read(&p, "a.txt"), b"a1\na2\n");
        assert_eq!(GitEngine::describe_undo(&p).unwrap().kind, "discard");
        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(read(&p, "a.txt"), b"a1\nchanged\n");
    }

    #[test]
    fn undo_is_refused_when_a_file_changed_after_the_discard() {
        let (_d, p) = repo();
        write(&p, "a.txt", b"edited\n");
        GitEngine::discard_changes(&p, "a.txt", false).unwrap();
        write(&p, "a.txt", b"typed after the discard\n");
        let err = GitEngine::undo_last_operation(&p).unwrap_err().to_string();
        assert!(err.contains("a.txt") && err.contains("changed since"), "{}", err);
        assert_eq!(read(&p, "a.txt"), b"typed after the discard\n", "nothing overwritten");
        // The record stays: Undo is not silently redirected to an older operation, and works
        // again once the file is back as the discard left it.
        assert_eq!(GitEngine::describe_undo(&p).unwrap().kind, "discard");
        assert!(GitEngine::undo_last_operation(&p).is_err(), "still refused");
        write(&p, "a.txt", b"a1\na2\n");
        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(read(&p, "a.txt"), b"edited\n");
    }

    #[test]
    fn a_discard_that_changed_nothing_leaves_no_record() {
        let (_d, p) = repo();
        let _ = GitEngine::discard_changes(&p, "a.txt", false);
        assert_ne!(GitEngine::describe_undo(&p).unwrap().kind, "discard");
    }

    #[test]
    fn a_commit_after_the_discard_takes_precedence_and_undoing_it_revives_the_discard() {
        let (_d, p) = repo();
        write(&p, "a.txt", b"edited\n");
        GitEngine::discard_changes(&p, "a.txt", false).unwrap();
        write(&p, "c.txt", b"c\n");
        git(&p, &["add", "c.txt"]);
        git(&p, &["commit", "-q", "-m", "c2"]);
        let plan = GitEngine::describe_undo(&p).unwrap();
        assert_eq!(plan.kind, "head");
        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(git(&p, &["log", "-1", "--format=%s"]), "c1");
        assert_eq!(GitEngine::describe_undo(&p).unwrap().kind, "discard");
        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(read(&p, "a.txt"), b"edited\n");
    }

    #[test]
    fn undoing_one_of_two_later_commits_does_not_revive_an_older_record() {
        let (_d, p) = repo();
        write(&p, "a.txt", b"edited\n");
        GitEngine::discard_changes(&p, "a.txt", false).unwrap();
        for (file, subject) in [("c.txt", "c2"), ("d.txt", "c3")] {
            write(&p, file, b"x\n");
            git(&p, &["add", file]);
            git(&p, &["commit", "-q", "-m", subject]);
        }

        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(git(&p, &["log", "-1", "--format=%s"]), "c2");
        let plan = GitEngine::describe_undo(&p).unwrap();
        assert_eq!(plan.kind, "head", "one commit still sits after the discard: {}", plan.description);
    }

    #[test]
    fn undo_recreates_a_deleted_branch_with_its_upstream() {
        let (_d, p) = repo();
        git(&p, &["branch", "feature"]);
        git(&p, &["checkout", "-q", "feature"]);
        write(&p, "f.txt", b"f\n");
        git(&p, &["add", "f.txt"]);
        git(&p, &["commit", "-q", "-m", "on feature"]);
        let tip = git(&p, &["rev-parse", "feature"]);
        git(&p, &["checkout", "-q", "main"]);
        git(&p, &["remote", "add", "origin", "https://example.com/r.git"]);
        git(&p, &["config", "branch.feature.remote", "origin"]);
        git(&p, &["config", "branch.feature.merge", "refs/heads/feature"]);

        GitEngine::delete_branch(&p, "feature", true).unwrap();
        assert!(git(&p, &["branch", "--list", "feature"]).is_empty());
        let backups = git(&p, &["for-each-ref", "--format=%(objectname)", "refs/gitsu-backup/branches/feature/"]);
        assert_eq!(backups, tip, "the tip stays reachable");

        let plan = GitEngine::describe_undo(&p).unwrap();
        assert_eq!(plan.kind, "delete-branch");
        assert!(plan.description.contains(&tip[..7]), "{}", plan.description);
        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(git(&p, &["rev-parse", "feature"]), tip);
        assert_eq!(git(&p, &["config", "branch.feature.remote"]), "origin");
        assert_eq!(git(&p, &["config", "branch.feature.merge"]), "refs/heads/feature");
    }

    #[test]
    fn a_record_whose_branch_name_is_taken_again_is_dropped() {
        let (_d, p) = repo();
        git(&p, &["branch", "topic"]);
        GitEngine::delete_branch(&p, "topic", true).unwrap();
        git(&p, &["branch", "topic"]);
        assert_ne!(GitEngine::describe_undo(&p).unwrap().kind, "delete-branch");
    }

    #[test]
    fn deleting_a_branch_remotely_too_restores_it_locally_once() {
        let (_d, p) = repo();
        let bare = tempfile::tempdir().unwrap();
        let b = bare.path().to_string_lossy().to_string();
        git(&b, &["init", "-q", "--bare", "--initial-branch=main"]);
        git(&p, &["remote", "add", "origin", &b]);
        git(&p, &["branch", "feature"]);
        git(&p, &["push", "-q", "origin", "main", "feature"]);
        git(&p, &["fetch", "-q", "origin"]);
        let tip = git(&p, &["rev-parse", "feature"]);

        GitEngine::delete_branch(&p, "feature", true).unwrap();
        GitEngine::delete_remote_branch(&p, "origin", "feature").unwrap();
        let plan = GitEngine::describe_undo(&p).unwrap();
        assert_eq!(plan.kind, "delete-branch");
        assert!(plan.description.contains("“origin” stays deleted"), "{}", plan.description);
        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(git(&p, &["rev-parse", "feature"]), tip);
        assert_ne!(GitEngine::describe_undo(&p).unwrap().kind, "delete-branch", "one record for both deletions");
    }

    #[test]
    fn a_remote_branch_deleted_alone_comes_back_as_a_local_branch() {
        let (_d, p) = repo();
        let bare = tempfile::tempdir().unwrap();
        let b = bare.path().to_string_lossy().to_string();
        git(&b, &["init", "-q", "--bare", "--initial-branch=main"]);
        git(&p, &["remote", "add", "origin", &b]);
        git(&p, &["branch", "feature"]);
        git(&p, &["push", "-q", "origin", "main", "feature"]);
        git(&p, &["fetch", "-q", "origin"]);
        let tip = git(&p, &["rev-parse", "origin/feature"]);
        git(&p, &["branch", "-D", "feature"]);

        GitEngine::delete_remote_branch(&p, "origin", "feature").unwrap();
        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(git(&p, &["rev-parse", "feature"]), tip);
    }

    #[test]
    fn undo_adds_a_removed_remote_back_with_everything() {
        let (_d, p) = repo();
        git(&p, &["remote", "add", "origin", "https://example.com/a.git"]);
        git(&p, &["config", "remote.origin.pushurl", "git@example.com:a.git"]);
        git(&p, &["config", "--add", "remote.origin.fetch", "+refs/pull/*/head:refs/remotes/origin/pr/*"]);
        git(&p, &["config", "remote.origin.prune", "true"]);
        git(&p, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
        git(&p, &["branch", "--set-upstream-to=origin/main", "main"]);
        let before = git(&p, &["config", "--local", "--get-regexp", "^(remote\\.origin\\.|branch\\.main\\.)"]);

        crate::git::remotes::remove_remote(&p, "origin").unwrap();
        assert!(git(&p, &["remote"]).is_empty());
        let stripped = Command::new("git").args(["config", "--local", "--get-regexp", "^branch\\.main\\."]).current_dir(&p).output().unwrap();
        assert!(stripped.stdout.is_empty(), "upstream stripped");

        let plan = GitEngine::describe_undo(&p).unwrap();
        assert_eq!(plan.kind, "remove-remote");
        assert!(plan.description.contains("https://example.com/a.git"), "{}", plan.description);
        GitEngine::undo_last_operation(&p).unwrap();
        let after = git(&p, &["config", "--local", "--get-regexp", "^(remote\\.origin\\.|branch\\.main\\.)"]);
        let sorted = |s: &str| {
            let mut v: Vec<&str> = s.lines().collect();
            v.sort();
            v.join("\n")
        };
        assert_eq!(sorted(&after), sorted(&before));
        assert_eq!(git(&p, &["config", "--get-all", "remote.origin.fetch"]).lines().count(), 2, "both refspecs");
        assert_eq!(git(&p, &["rev-parse", "origin/main"]), git(&p, &["rev-parse", "HEAD"]));
    }

    #[test]
    fn a_remote_name_taken_again_drops_the_record() {
        let (_d, p) = repo();
        git(&p, &["remote", "add", "origin", "https://example.com/a.git"]);
        crate::git::remotes::remove_remote(&p, "origin").unwrap();
        git(&p, &["remote", "add", "origin", "https://example.com/other.git"]);
        assert_ne!(GitEngine::describe_undo(&p).unwrap().kind, "remove-remote");
    }

    #[test]
    fn describe_flags_a_checkout_undo_that_would_hit_local_changes() {
        let (_d, p) = repo();
        git(&p, &["checkout", "-q", "-b", "topic"]);
        write(&p, "a.txt", b"topic version\n");
        git(&p, &["commit", "-q", "-am", "topic"]);
        git(&p, &["checkout", "-q", "main"]);
        git(&p, &["checkout", "-q", "topic"]);
        // Undo goes back to main, whose a.txt differs: local edits to it would be overwritten.
        write(&p, "a.txt", b"local edit\n");
        let plan = GitEngine::describe_undo(&p).unwrap();
        assert!(plan.can_undo && plan.requires_stash, "{:?}", plan);
        let err = GitEngine::undo_last_operation(&p).unwrap_err().to_string();
        assert!(err.contains("would be overwritten"), "{}", err);

        GitEngine::undo_last_operation_with(&p, true).unwrap();
        assert_eq!(git(&p, &["rev-parse", "--abbrev-ref", "HEAD"]), "main");
        assert!(git(&p, &["stash", "list"]).contains("stash@{0}"), "local edits kept in a stash");
        assert_eq!(git(&p, &["status", "--porcelain"]), "");
    }

    #[cfg(any(unix, windows))]
    fn try_symlink(target: &str, link: &Path) -> bool {
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(target, link);
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_file(target, link);
        made.is_ok()
    }

    #[test]
    fn links_and_folders_are_reported_as_not_covered() {
        let (_d, p) = repo();
        std::fs::create_dir(Path::new(&p).join("sub")).unwrap();
        let uncovered = discard_coverage(&p, &["sub".to_string(), "a.txt".to_string(), "../escape".to_string()]);
        assert_eq!(uncovered, vec!["sub (symbolic link or folder)".to_string(), "../escape (invalid path)".to_string()]);

        let link = Path::new(&p).join("link.txt");
        if try_symlink("a.txt", &link) {
            assert_eq!(discard_coverage(&p, &["link.txt".to_string()]), vec!["link.txt (symbolic link or folder)".to_string()]);
        }
    }

    #[test]
    fn a_batch_with_an_oversized_file_still_covers_the_others() {
        let (_d, p) = repo();
        write(&p, "a.txt", b"edited\n");
        let big = Path::new(&p).join("big.bin");
        std::fs::File::create(&big).unwrap().set_len(MAX_SNAPSHOT_BYTES + 1).unwrap();
        let paths = vec!["a.txt".to_string(), "big.bin".to_string()];
        let planned = discard_coverage(&p, &paths);
        assert_eq!(planned, vec!["big.bin (too large to back up)".to_string()]);

        GitEngine::discard_files(&p, &paths, false).unwrap();
        let cov = take_coverage(&p);
        assert_eq!(cov.uncovered, planned);
        assert!(cov.warning.is_none(), "{cov:?}");
        assert!(!big.exists());
        assert_eq!(take_coverage(&p), UndoCoverage::default(), "reported once");

        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(read(&p, "a.txt"), b"edited\n", "the covered file comes back");
        assert!(!big.exists(), "the oversized one is gone for good, as announced");
    }

    #[test]
    fn a_discard_nothing_can_cover_leaves_no_record_and_says_so() {
        let (_d, p) = repo();
        let big = Path::new(&p).join("big.bin");
        std::fs::File::create(&big).unwrap().set_len(MAX_SNAPSHOT_BYTES + 1).unwrap();
        GitEngine::discard_files(&p, &["big.bin".to_string()], false).unwrap();
        let cov = take_coverage(&p);
        assert_eq!(cov.uncovered, vec!["big.bin (too large to back up)".to_string()]);
        assert_ne!(GitEngine::describe_undo(&p).unwrap().kind, "discard");
    }

    #[test]
    fn a_backup_that_cannot_be_written_is_reported() {
        let (_d, p) = repo();
        // A ref named like the backup folder makes every `discards/<stamp>/…` ref impossible.
        let repo_obj = Repository::open(&p).unwrap();
        let head = repo_obj.head().unwrap().target().unwrap();
        repo_obj.reference("refs/gitsu-backup/discards", head, true, "blocker").unwrap();
        write(&p, "a.txt", b"edited\n");

        GitEngine::discard_changes(&p, "a.txt", false).unwrap();
        let cov = take_coverage(&p);
        assert!(cov.warning.as_deref().is_some_and(|w| w.contains("backup could not be written")), "{cov:?}");
        assert_ne!(GitEngine::describe_undo(&p).unwrap().kind, "discard", "nothing was recorded");
    }

    #[test]
    fn a_remote_whose_name_prefixes_another_is_snapshotted_alone() {
        let (_d, p) = repo();
        git(&p, &["remote", "add", "a", "https://example.com/a.git"]);
        git(&p, &["remote", "add", "a.b", "https://example.com/a-b.git"]);
        let repo_obj = Repository::open(&p).unwrap();
        let snap = snapshot_remote(&repo_obj, "a").unwrap();
        assert!(!snap.entries.is_empty());
        assert!(snap.entries.iter().all(|(k, _)| var_of(k, "remote", "a").is_some()), "{:?}", snap.entries);
        assert!(snap.entries.iter().all(|(k, _)| !k.starts_with("remote.a.b.")), "{:?}", snap.entries);

        crate::git::remotes::remove_remote(&p, "a").unwrap();
        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(git(&p, &["config", "remote.a.url"]), "https://example.com/a.git");
        assert_eq!(git(&p, &["config", "remote.a.b.url"]), "https://example.com/a-b.git", "the other remote is untouched");
    }

    #[test]
    fn a_deleted_branch_keeps_every_one_of_its_config_keys() {
        let (_d, p) = repo();
        git(&p, &["branch", "feature"]);
        git(&p, &["remote", "add", "origin", "https://example.com/r.git"]);
        git(&p, &["config", "branch.feature.rebase", "true"]);
        git(&p, &["config", "branch.feature.description", "Work in progress"]);
        git(&p, &["config", "branch.feature.pushRemote", "origin"]);
        git(&p, &["config", "branch.feature.x.merge", "refs/heads/other"]);

        GitEngine::delete_branch(&p, "feature", true).unwrap();
        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(git(&p, &["config", "branch.feature.rebase"]), "true");
        assert_eq!(git(&p, &["config", "branch.feature.description"]), "Work in progress");
        assert_eq!(git(&p, &["config", "branch.feature.pushRemote"]), "origin");
        let other = Command::new("git").args(["config", "branch.feature.x.merge"]).current_dir(&p).output().unwrap();
        assert!(String::from_utf8_lossy(&other.stdout).trim().is_empty(), "a longer branch name's keys are not ours");
    }

    #[test]
    fn a_push_remote_that_no_longer_exists_is_not_restored() {
        let (_d, p) = repo();
        git(&p, &["branch", "feature"]);
        git(&p, &["remote", "add", "gone", "https://example.com/g.git"]);
        git(&p, &["config", "branch.feature.pushRemote", "gone"]);
        GitEngine::delete_branch(&p, "feature", true).unwrap();
        git(&p, &["remote", "remove", "gone"]);
        // The remote removal is newer than the branch deletion: undo it first, then drop it again.
        let removed = Command::new("git").args(["config", "branch.feature.pushRemote"]).current_dir(&p).output().unwrap();
        assert!(removed.stdout.is_empty());
        let repo_obj = Repository::open(&p).unwrap();
        let record = crate::util::lock(stacks()).get(&key(&p)).and_then(|s| s.last().cloned()).unwrap();
        let Op::DeleteBranch { name, tip, config, .. } = record.op else { panic!("a branch record") };
        restore_branch(&repo_obj, &name, tip, &config).unwrap();
        let after = Command::new("git").args(["config", "branch.feature.pushRemote"]).current_dir(&p).output().unwrap();
        assert!(after.stdout.is_empty(), "no dangling push remote");
    }

    #[test]
    fn old_backup_refs_of_deleted_branches_and_tags_are_pruned() {
        let (_d, p) = repo();
        let repo_obj = Repository::open(&p).unwrap();
        let head = repo_obj.head().unwrap().target().unwrap();
        for i in 0..(MAX_REF_BACKUPS + 5) {
            repo_obj.reference(&format!("refs/gitsu-backup/branches/old/20200101-{:06}", i), head, true, "t").unwrap();
        }
        repo_obj.reference("refs/gitsu-backup/tags/v1/20990101-000000", head, true, "t").unwrap();
        prune_ref_backups(&repo_obj);
        let branches = git(&p, &["for-each-ref", "--format=%(refname)", "refs/gitsu-backup/branches/"]);
        assert_eq!(branches.lines().count(), MAX_REF_BACKUPS);
        assert!(!branches.contains("20200101-000000") && branches.contains(&format!("20200101-{:06}", MAX_REF_BACKUPS + 4)), "the oldest go first");
        assert!(git(&p, &["for-each-ref", "refs/gitsu-backup/tags/"]).contains("v1"), "a small set is left alone");
    }
}

