//! Conflict prediction: would merging `target` into HEAD conflict? Computed with an in-memory
//! merge (`merge_commits`) whose new objects go to a mempack backend, so neither the working
//! tree, the index nor the object database is touched. Results are cached by (HEAD, target)
//! object ids; a merge taking longer than the budget finishes in the background and fills the
//! cache for the next request.

use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;

use git2::{BranchType, DiffOptions, IndexEntry, MergeOptions, Oid, Patch, Repository};
use serde::Serialize;

use super::types::{GitError, GitResult};

/// Lines of the current branch's version (1-based, inclusive) that the other side also changed.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct LineSpan {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct PredictedConflict {
    /// Path on the current branch (the target's path when the file is absent there).
    pub path: String,
    /// Path on the target when it differs (renames).
    pub their_path: Option<String>,
    /// "content", "add/add", "modify/delete", "delete/modify", "binary" or "rename".
    pub kind: String,
    /// Overlapping changes in the current branch's file (content conflicts of text files).
    pub ranges: Vec<LineSpan>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConflictPrediction {
    /// The target as asked for ("main", "origin/main").
    pub target: String,
    /// "upstream" or "target".
    pub role: String,
    pub head_oid: String,
    pub target_oid: String,
    /// "clean", "conflicts", "up_to_date" (nothing to merge), "fast_forward", "error" (the
    /// merge failed; not retried for this pair) or "timeout" (still computing in the background).
    pub status: String,
    pub conflicts: Vec<PredictedConflict>,
    /// Served from the cache.
    pub cached: bool,
}

/// Default time an interactive request waits for the merge.
pub const DEFAULT_BUDGET: Duration = Duration::from_millis(2500);
const MAX_CACHED: usize = 128;
/// Line ranges are only computed for files up to this size (bytes, each side).
const MAX_RANGE_BYTES: usize = 2 * 1024 * 1024;

/// (repository, HEAD, target, merge inputs other than the commits: `merge_inputs`).
type Key = (String, Oid, Oid, String);

/// A pair to compute: the path to open and its key.
type Job = (String, Key);

struct Cache {
    entries: HashMap<Key, Outcome>,
    order: VecDeque<Key>,
    /// One merge at a time per repository: the pair being computed...
    running: HashMap<String, Key>,
    /// ...and the latest pair asked for meanwhile, computed next by the same thread.
    wanted: HashMap<String, Job>,
}

#[derive(Clone)]
pub(crate) struct Outcome {
    status: &'static str,
    conflicts: Vec<PredictedConflict>,
}

type MergeFn = fn(&str, Oid, Oid) -> GitResult<Outcome>;

fn cache() -> &'static Mutex<Cache> {
    static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    CACHE.get_or_init(|| {
        Mutex::new(Cache { entries: HashMap::new(), order: VecDeque::new(), running: HashMap::new(), wanted: HashMap::new() })
    })
}

fn remember(key: Key, outcome: Outcome) {
    let mut c = crate::util::lock(cache());
    if c.entries.insert(key.clone(), outcome).is_none() {
        c.order.push_back(key);
        while c.order.len() > MAX_CACHED {
            if let Some(old) = c.order.pop_front() {
                c.entries.remove(&old);
            }
        }
    }
}

fn cached(key: &Key) -> Option<Outcome> {
    crate::util::lock(cache()).entries.get(key).cloned()
}

fn resolve(repo: &Repository, spec: &str) -> GitResult<Oid> {
    let obj = repo
        .revparse_single(spec)
        .map_err(|_| GitError::Git(format!("'{}' was not found", spec)))?;
    Ok(obj.peel_to_commit()?.id())
}

/// What else decides the merge result: `.gitattributes` at both tips (merge drivers, text /
/// binary) and the rename settings libgit2 reads.
fn merge_inputs(repo: &Repository, head: Oid, theirs: Oid) -> String {
    let attrs = |oid: Oid| {
        repo.find_commit(oid)
            .ok()
            .and_then(|c| c.tree().ok())
            .and_then(|t| t.get_path(Path::new(".gitattributes")).ok().map(|e| e.id().to_string()))
            .unwrap_or_default()
    };
    let info = std::fs::read(repo.path().join("info").join("attributes"))
        .ok()
        .and_then(|b| Oid::hash_object(git2::ObjectType::Blob, &b).ok())
        .map(|o| o.to_string())
        .unwrap_or_default();
    let config = repo.config().ok();
    let value = |name: &str| config.as_ref().and_then(|c| c.get_string(name).ok()).unwrap_or_default();
    let settings = ["merge.renames", "merge.renameLimit", "diff.renames", "diff.renameLimit"].map(value).join(",");
    format!("{}|{}|{}|{}", attrs(head), attrs(theirs), info, settings)
}

/// Predicts merging `target` into HEAD, waiting at most `budget`.
pub fn predict(repo_path: &str, target: &str, role: &str, budget: Duration) -> GitResult<ConflictPrediction> {
    predict_with(repo_path, target, role, budget, merge_in_memory)
}

fn predict_with(repo_path: &str, target: &str, role: &str, budget: Duration, merge: MergeFn) -> GitResult<ConflictPrediction> {
    let repo = Repository::open(repo_path)?;
    let head = repo.head()?.peel_to_commit()?.id();
    let theirs = resolve(&repo, target)?;
    let result = |status: &str, conflicts: Vec<PredictedConflict>, from_cache: bool| ConflictPrediction {
        target: target.to_string(),
        role: role.to_string(),
        head_oid: head.to_string(),
        target_oid: theirs.to_string(),
        status: status.to_string(),
        conflicts,
        cached: from_cache,
    };
    if head == theirs || repo.graph_descendant_of(head, theirs)? {
        return Ok(result("up_to_date", vec![], false));
    }
    if repo.graph_descendant_of(theirs, head)? {
        return Ok(result("fast_forward", vec![], false));
    }
    let repo_key = crate::repo_manager::path_key(repo_path);
    let key: Key = (repo_key.clone(), head, theirs, merge_inputs(&repo, head, theirs));
    if let Some(hit) = cached(&key) {
        return Ok(result(hit.status, hit.conflicts, true));
    }
    let (tx, rx) = mpsc::channel::<Outcome>();
    {
        let mut c = crate::util::lock(cache());
        if c.running.contains_key(&repo_key) {
            // Another pair of this repository is being merged: this one runs after it.
            if c.running.get(&repo_key) != Some(&key) {
                c.wanted.insert(repo_key, (repo_path.to_string(), key));
            }
            return Ok(result("timeout", vec![], false));
        }
        c.running.insert(repo_key.clone(), key.clone());
    }
    let path = repo_path.to_string();
    std::thread::spawn(move || {
        let mut job: Option<Job> = Some((path, key));
        let mut reply = Some(tx);
        while let Some((path, key)) = job.take() {
            let outcome = run_merge(merge, &path, &key);
            remember(key.clone(), outcome.clone());
            if let Some(tx) = reply.take() {
                let _ = tx.send(outcome);
            }
            let mut c = crate::util::lock(cache());
            match c.wanted.remove(&repo_key) {
                Some(next) if !c.entries.contains_key(&next.1) => {
                    c.running.insert(repo_key.clone(), next.1.clone());
                    job = Some(next);
                }
                _ => {
                    c.running.remove(&repo_key);
                }
            }
        }
    });
    match rx.recv_timeout(budget) {
        Ok(o) => Ok(result(o.status, o.conflicts, false)),
        Err(_) => Ok(result("timeout", vec![], false)),
    }
}

/// A failed merge is remembered too ("error"), so it is not retried for the same pair.
fn run_merge(merge: MergeFn, path: &str, key: &Key) -> Outcome {
    merge(path, key.1, key.2).unwrap_or_else(|e| {
        tracing::warn!("conflict prediction failed: {}", e);
        Outcome { status: "error", conflicts: vec![] }
    })
}

fn merge_in_memory(repo_path: &str, ours: Oid, theirs: Oid) -> GitResult<Outcome> {
    let repo = Repository::open(repo_path)?;
    let odb = repo.odb()?;
    // Merged blobs and trees land in memory, never in .git/objects.
    let _mempack = odb.add_new_mempack_backend(1000)?;
    let ours_c = repo.find_commit(ours)?;
    let theirs_c = repo.find_commit(theirs)?;
    let mut opts = MergeOptions::new();
    opts.find_renames(true);
    let index = repo.merge_commits(&ours_c, &theirs_c, Some(&opts))?;
    if !index.has_conflicts() {
        return Ok(Outcome { status: "clean", conflicts: vec![] });
    }
    let mut conflicts = Vec::new();
    for c in index.conflicts()? {
        let c = c?;
        conflicts.push(describe(&repo, c.ancestor.as_ref(), c.our.as_ref(), c.their.as_ref()));
    }
    conflicts.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(Outcome { status: "conflicts", conflicts })
}

fn entry_path(e: &IndexEntry) -> String {
    String::from_utf8_lossy(&e.path).into_owned()
}

fn describe(repo: &Repository, base: Option<&IndexEntry>, ours: Option<&IndexEntry>, theirs: Option<&IndexEntry>) -> PredictedConflict {
    let path = ours.or(theirs).or(base).map(entry_path).unwrap_or_default();
    let their_path = theirs.map(entry_path).filter(|p| *p != path);
    let blob = |e: Option<&IndexEntry>| e.and_then(|e| repo.find_blob(e.id).ok());
    let (b, o, t) = (blob(base), blob(ours), blob(theirs));
    let binary = [&b, &o, &t].iter().any(|x| x.as_ref().is_some_and(|x| x.is_binary()));
    let kind = match (base.is_some(), ours.is_some(), theirs.is_some()) {
        _ if binary => "binary",
        (_, true, false) => "modify/delete",
        (_, false, true) => "delete/modify",
        (false, true, true) => "add/add",
        _ if their_path.is_some() => "rename",
        _ => "content",
    };
    let ranges = match (kind, &b, &o, &t) {
        ("content" | "rename", Some(b), Some(o), Some(t))
            if b.size() <= MAX_RANGE_BYTES && o.size() <= MAX_RANGE_BYTES && t.size() <= MAX_RANGE_BYTES =>
        {
            overlapping_ranges(&hunks(b, o), &hunks(b, t))
        }
        _ => vec![],
    };
    PredictedConflict { path, their_path, kind: kind.to_string(), ranges }
}

/// A change as half-open line ranges (0-based) in the base and in the changed version.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hunk {
    pub base: (u32, u32),
    pub side: (u32, u32),
}

fn hunks(base: &git2::Blob<'_>, side: &git2::Blob<'_>) -> Vec<Hunk> {
    let mut opts = DiffOptions::new();
    opts.context_lines(0);
    let Ok(patch) = Patch::from_blobs(base, None, side, None, Some(&mut opts)) else { return vec![] };
    (0..patch.num_hunks())
        .filter_map(|i| patch.hunk(i).ok())
        .map(|(h, _)| {
            // An empty side's start is the line after which the change sits (Git's convention).
            let range = |start: u32, lines: u32| if lines == 0 { (start, start) } else { (start - 1, start - 1 + lines) };
            Hunk { base: range(h.old_start(), h.old_lines()), side: range(h.new_start(), h.new_lines()) }
        })
        .collect()
}

/// Ranges of `ours` changes that overlap or touch a `theirs` change in the base, as 1-based
/// inclusive lines of the current branch's file (a deletion points at the line after it).
pub fn overlapping_ranges(ours: &[Hunk], theirs: &[Hunk]) -> Vec<LineSpan> {
    let mut out: Vec<LineSpan> = Vec::new();
    for o in ours {
        let hit = theirs.iter().any(|t| o.base.0 <= t.base.1 && t.base.0 <= o.base.1);
        if !hit {
            continue;
        }
        let start = o.side.0 + 1;
        let end = o.side.1.max(start);
        match out.last_mut() {
            Some(last) if start <= last.end + 1 => last.end = last.end.max(end),
            _ => out.push(LineSpan { start, end }),
        }
    }
    out
}

/// What the status bar compares the current branch with: its upstream, then each configured
/// target (or, without any, the remote's default branch, else main / master / develop).
/// Remote-tracking branches are preferred (what a pull request is based on).
pub fn targets(repo_path: &str, configured: &[String]) -> GitResult<Vec<(String, &'static str)>> {
    let repo = Repository::open(repo_path)?;
    let head = repo.head()?;
    let Some(branch_name) = head.shorthand().filter(|_| head.is_branch()).map(str::to_string) else {
        return Ok(vec![]);
    };
    let mut out: Vec<(String, &'static str)> = Vec::new();
    let local = repo.find_branch(&branch_name, BranchType::Local)?;
    let upstream = local.upstream().ok().and_then(|u| u.name().ok().flatten().map(str::to_string));
    let remote = upstream
        .as_deref()
        .and_then(|u| u.split_once('/').map(|(r, _)| r.to_string()))
        .unwrap_or_else(|| "origin".to_string());
    if let Some(u) = &upstream {
        out.push((u.clone(), "upstream"));
    }
    let candidates: Vec<String> = if configured.iter().any(|t| !t.trim().is_empty()) {
        configured.iter().map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect()
    } else {
        let default = repo
            .find_reference(&format!("refs/remotes/{}/HEAD", remote))
            .ok()
            .and_then(|r| r.symbolic_target().map(|t| t.trim_start_matches(&format!("refs/remotes/{}/", remote)).to_string()));
        let fallback = ["main", "master", "develop"]
            .into_iter()
            .find(|n| ref_for(&repo, &remote, n).is_some())
            .map(str::to_string);
        default.or(fallback).into_iter().collect()
    };
    for name in candidates {
        let Some(r) = ref_for(&repo, &remote, &name) else { continue };
        let same_branch = r == branch_name || upstream.as_deref() == Some(r.as_str());
        if !same_branch && !out.iter().any(|(t, _)| *t == r) {
            out.push((r, "target"));
        }
    }
    Ok(out)
}

/// Full names of the refs "smart branch visibility" keeps in the graph: the checked-out
/// branch, its upstream and the prediction targets (with their local counterparts). Empty on
/// a detached HEAD.
pub fn smart_visible_refs(repo_path: &str, configured: &[String]) -> GitResult<Vec<String>> {
    let repo = Repository::open(repo_path)?;
    let head = repo.head()?;
    let Some(branch) = head.shorthand().filter(|_| head.is_branch()).map(str::to_string) else {
        return Ok(vec![]);
    };
    let mut out = vec![format!("refs/heads/{}", branch)];
    let mut add = |full: String| {
        if repo.find_reference(&full).is_ok() && !out.contains(&full) {
            out.push(full);
        }
    };
    let remotes: Vec<String> = repo.remotes()?.iter().flatten().map(str::to_string).collect();
    for (name, _) in targets(repo_path, configured)? {
        if repo.find_reference(&format!("refs/remotes/{}", name)).is_ok() {
            // A remote-tracking target also shows the local branch of the same name.
            let local = remotes.iter().find_map(|r| name.strip_prefix(&format!("{}/", r)));
            add(format!("refs/remotes/{}", name));
            if let Some(short) = local {
                add(format!("refs/heads/{}", short));
            }
        } else {
            add(format!("refs/heads/{}", name));
        }
    }
    Ok(out)
}

/// `<remote>/<name>` when that remote-tracking branch exists, else the local branch `name`, or
/// `name` itself when it already names a remote-tracking branch.
fn ref_for(repo: &Repository, remote: &str, name: &str) -> Option<String> {
    let remote_name = format!("{}/{}", remote, name);
    if repo.find_branch(&remote_name, BranchType::Remote).is_ok() {
        return Some(remote_name);
    }
    if repo.find_branch(name, BranchType::Local).is_ok() || repo.find_branch(name, BranchType::Remote).is_ok() {
        return Some(name.to_string());
    }
    None
}

/// Predictions for the current branch against `targets(…)`.
pub fn predict_branch(repo_path: &str, configured: &[String], budget: Duration) -> GitResult<Vec<ConflictPrediction>> {
    let mut out = Vec::new();
    for (target, role) in targets(repo_path, configured)? {
        if let Ok(p) = predict(repo_path, &target, role, budget) {
            out.push(p);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn git(dir: &str, args: &[&str]) -> String {
        let out = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn write(dir: &str, file: &str, content: &str) {
        std::fs::write(Path::new(dir).join(file), content).unwrap();
    }

    const BASE: &str = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n";

    fn repo() -> (TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().into_owned();
        git(&p, &["init", "-q", "-b", "main"]);
        git(&p, &["config", "user.name", "T"]);
        git(&p, &["config", "user.email", "t@example.com"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        write(&p, "f.txt", BASE);
        write(&p, "other.txt", "other\n");
        git(&p, &["add", "."]);
        git(&p, &["commit", "-qm", "base"]);
        (dir, p)
    }

    fn objects(p: &str) -> usize {
        let count = git(p, &["count-objects", "-v"]);
        count
            .lines()
            .filter_map(|l| l.strip_prefix("count: "))
            .map(|n| n.parse::<usize>().unwrap())
            .sum()
    }

    #[test]
    fn clean_merge_and_fast_forward() {
        let (_d, p) = repo();
        git(&p, &["checkout", "-qb", "topic"]);
        write(&p, "f.txt", &BASE.replace("2\n", "two\n"));
        git(&p, &["commit", "-qam", "topic"]);
        let ff = predict(&p, "main", "target", DEFAULT_BUDGET).unwrap();
        assert_eq!(ff.status, "up_to_date", "main is already in topic");
        git(&p, &["checkout", "-q", "main"]);
        assert_eq!(predict(&p, "topic", "target", DEFAULT_BUDGET).unwrap().status, "fast_forward");
        write(&p, "f.txt", &BASE.replace("9\n", "nine\n"));
        git(&p, &["commit", "-qam", "main"]);
        let before = objects(&p);
        let clean = predict(&p, "topic", "target", DEFAULT_BUDGET).unwrap();
        assert_eq!(clean.status, "clean");
        assert!(clean.conflicts.is_empty());
        assert_eq!(objects(&p), before, "the merged blob is not written to .git/objects");
        assert_eq!(git(&p, &["status", "--porcelain"]), "", "work tree and index untouched");
    }

    #[test]
    fn conflicting_merge_lists_files_and_overlapping_lines() {
        let (_d, p) = repo();
        git(&p, &["checkout", "-qb", "topic"]);
        write(&p, "f.txt", &BASE.replace("3\n4\n", "three\nfour\n"));
        std::fs::remove_file(Path::new(&p).join("other.txt")).unwrap();
        git(&p, &["commit", "-qam", "topic"]);
        git(&p, &["checkout", "-q", "main"]);
        write(&p, "f.txt", &BASE.replace("4\n", "FOUR\nextra\n"));
        write(&p, "other.txt", "changed\n");
        git(&p, &["commit", "-qam", "main"]);

        let r = predict(&p, "topic", "target", DEFAULT_BUDGET).unwrap();
        assert_eq!(r.status, "conflicts");
        assert!(!r.cached);
        let kinds: Vec<(&str, &str)> = r.conflicts.iter().map(|c| (c.path.as_str(), c.kind.as_str())).collect();
        assert_eq!(kinds, vec![("f.txt", "content"), ("other.txt", "modify/delete")]);
        assert_eq!(r.conflicts[0].ranges, vec![LineSpan { start: 4, end: 5 }]);
        assert!(git(&p, &["status", "--porcelain"]).is_empty());
        assert!(!Path::new(&p).join(".git/MERGE_HEAD").exists());

        // Same pair again: served from the cache; a new commit on HEAD is a new pair.
        assert!(predict(&p, "topic", "target", DEFAULT_BUDGET).unwrap().cached);
        write(&p, "f.txt", &BASE.replace("4\n", "4\n"));
        git(&p, &["commit", "-qam", "back to base for line 4"]);
        let again = predict(&p, "topic", "target", DEFAULT_BUDGET).unwrap();
        assert!(!again.cached);
        assert_ne!(again.head_oid, r.head_oid);
        assert!(again.conflicts.iter().all(|c| c.path != "f.txt"), "{:?}", again.conflicts);
    }

    #[test]
    fn a_rename_merges_with_an_edit_of_the_old_path() {
        let (_d, p) = repo();
        git(&p, &["checkout", "-qb", "topic"]);
        git(&p, &["mv", "f.txt", "renamed.txt"]);
        git(&p, &["commit", "-qm", "rename"]);
        git(&p, &["checkout", "-q", "main"]);
        write(&p, "f.txt", &BASE.replace("5\n", "five\n"));
        git(&p, &["commit", "-qam", "edit"]);
        assert_eq!(predict(&p, "topic", "target", DEFAULT_BUDGET).unwrap().status, "clean");

        // Both sides rename the file differently.
        git(&p, &["mv", "f.txt", "mine.txt"]);
        git(&p, &["commit", "-qm", "rename mine"]);
        let r = predict(&p, "topic", "target", DEFAULT_BUDGET).unwrap();
        assert_eq!(r.status, "conflicts");
        assert!(!r.conflicts.is_empty());
    }

    /// main and two branches each conflicting with it on f.txt.
    fn diverged() -> (TempDir, String) {
        let (d, p) = repo();
        for (branch, line) in [("topic", "two"), ("topic2", "deux")] {
            git(&p, &["checkout", "-q", "-b", branch, "main"]);
            write(&p, "f.txt", &BASE.replace("2\n", &format!("{}\n", line)));
            git(&p, &["commit", "-qam", branch]);
        }
        git(&p, &["checkout", "-q", "main"]);
        write(&p, "f.txt", &BASE.replace("2\n", "zwei\n"));
        git(&p, &["commit", "-qam", "main"]);
        (d, p)
    }

    fn wait_for(p: &str, target: &str, merge: MergeFn) -> ConflictPrediction {
        for _ in 0..200 {
            let r = predict_with(p, target, "target", Duration::from_millis(10), merge).unwrap();
            if r.status != "timeout" {
                return r;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("prediction for {} never finished", target);
    }

    static SLOW_CALLS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    fn slow_merge(path: &str, a: Oid, b: Oid) -> GitResult<Outcome> {
        SLOW_CALLS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(400));
        merge_in_memory(path, a, b)
    }

    #[test]
    fn a_slow_merge_times_out_then_fills_the_cache_one_pair_at_a_time() {
        let (_d, p) = diverged();
        let quick = Duration::from_millis(10);
        assert_eq!(predict_with(&p, "topic", "target", quick, slow_merge).unwrap().status, "timeout");
        assert_eq!(predict_with(&p, "topic", "target", quick, slow_merge).unwrap().status, "timeout", "same pair: not started twice");
        assert_eq!(predict_with(&p, "topic2", "target", quick, slow_merge).unwrap().status, "timeout", "queued behind the first");
        let first = wait_for(&p, "topic", slow_merge);
        assert_eq!((first.status.as_str(), first.cached), ("conflicts", true));
        let second = wait_for(&p, "topic2", slow_merge);
        assert_eq!((second.status.as_str(), second.cached), ("conflicts", true));
        assert_eq!(SLOW_CALLS.load(std::sync::atomic::Ordering::SeqCst), 2, "one merge per pair, one thread at a time");
    }

    static FAIL_CALLS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    fn failing_merge(_: &str, _: Oid, _: Oid) -> GitResult<Outcome> {
        FAIL_CALLS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Err(GitError::Git("boom".into()))
    }

    #[test]
    fn a_failed_merge_is_cached_and_not_retried() {
        let (_d, p) = diverged();
        let r = predict_with(&p, "topic", "target", DEFAULT_BUDGET, failing_merge).unwrap();
        assert_eq!(r.status, "error");
        let again = predict_with(&p, "topic", "target", DEFAULT_BUDGET, failing_merge).unwrap();
        assert_eq!((again.status.as_str(), again.cached), ("error", true));
        assert_eq!(FAIL_CALLS.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[test]
    fn merge_attributes_are_part_of_the_cache_key() {
        let (_d, p) = diverged();
        assert_eq!(predict(&p, "topic", "target", DEFAULT_BUDGET).unwrap().status, "conflicts");
        // A union merge driver for the file: same commits, different result.
        let info = Path::new(&p).join(".git").join("info");
        std::fs::create_dir_all(&info).unwrap();
        std::fs::write(info.join("attributes"), "f.txt merge=union\n").unwrap();
        let r = predict(&p, "topic", "target", DEFAULT_BUDGET).unwrap();
        assert!(!r.cached);
        assert_eq!(r.status, "clean");
    }

    #[test]
    fn overlap_rules() {
        let h = |b: (u32, u32), s: (u32, u32)| Hunk { base: b, side: s };
        // Touching changes overlap (as in Git); distant ones do not.
        assert_eq!(overlapping_ranges(&[h((2, 3), (2, 4))], &[h((3, 4), (3, 4))]), vec![LineSpan { start: 3, end: 4 }]);
        assert!(overlapping_ranges(&[h((0, 1), (0, 1))], &[h((5, 6), (5, 6))]).is_empty());
        // A deletion on our side points at the following line.
        assert_eq!(overlapping_ranges(&[h((4, 6), (4, 4))], &[h((5, 6), (5, 6))]), vec![LineSpan { start: 5, end: 5 }]);
        // Adjacent reported ranges are merged.
        assert_eq!(
            overlapping_ranges(&[h((1, 2), (1, 2)), h((2, 3), (2, 3))], &[h((1, 3), (1, 3))]),
            vec![LineSpan { start: 2, end: 3 }]
        );
    }

    #[test]
    fn targets_prefer_upstream_then_the_default_branch() {
        let (_d, p) = repo();
        git(&p, &["checkout", "-qb", "feature"]);
        let t = targets(&p, &[]).unwrap();
        assert_eq!(t, vec![("main".to_string(), "target")], "no remote: the local main");
        let t = targets(&p, &["develop".into(), "main".into()]).unwrap();
        assert_eq!(t, vec![("main".to_string(), "target")], "missing targets are skipped");
        git(&p, &["checkout", "-q", "main"]);
        assert!(targets(&p, &[]).unwrap().is_empty(), "main against itself");
        git(&p, &["checkout", "-q", "--detach"]);
        assert!(targets(&p, &[]).unwrap().is_empty(), "detached HEAD");
    }

    #[test]
    fn smart_visible_refs_cover_branch_and_targets() {
        let (_d, p) = repo();
        git(&p, &["checkout", "-qb", "feature"]);
        let refs = smart_visible_refs(&p, &[]).unwrap();
        assert_eq!(refs, vec!["refs/heads/feature".to_string(), "refs/heads/main".to_string()]);
        let refs = smart_visible_refs(&p, &["nope".into()]).unwrap();
        assert_eq!(refs, vec!["refs/heads/feature".to_string()], "missing targets are skipped");
        git(&p, &["checkout", "-q", "--detach"]);
        assert!(smart_visible_refs(&p, &[]).unwrap().is_empty(), "detached HEAD");
    }

    #[test]
    fn smart_visible_refs_keep_slashed_local_targets_whole() {
        let (_d, p) = repo();
        git(&p, &["branch", "release/1.0"]);
        git(&p, &["branch", "1.0"]);
        git(&p, &["checkout", "-qb", "feature"]);
        let refs = smart_visible_refs(&p, &["release/1.0".into()]).unwrap();
        assert_eq!(refs, vec!["refs/heads/feature".to_string(), "refs/heads/release/1.0".to_string()]);
    }
}
