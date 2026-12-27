use git2::{BranchType, DiffOptions, ErrorCode, Oid, Repository, RepositoryState, Sort, Status, StatusOptions};
use std::cell::RefCell;
use std::collections::{BTreeSet, HashSet};
use std::path::Path;
use super::hooks;
use super::lfs;
use super::network::{self, ResolvedRemote};
use super::signing::{commit_on_head, create_signed_commit, create_signed_tag, sign_enabled, tag_sign_configured, update_head};
use super::types::*;

/// Force-with-lease condition of a force push.
struct Lease {
    remote_ref: String,
    /// Where the remote-tracking ref says the remote branch is.
    expected: Option<Oid>,
    local: Option<Oid>,
    refused: String,
}

impl Lease {
    /// Refuses when the server's current value of the branch is neither what we last
    /// fetched nor what we push.
    fn check(&self, updates: &[git2::PushUpdate<'_>]) -> GitResult<()> {
        for u in updates.iter().filter(|u| u.dst_refname() == Some(self.remote_ref.as_str())) {
            let actual = Some(u.src()).filter(|o| !o.is_zero());
            if actual.is_some() && actual != self.expected && actual != self.local {
                return Err(git_err(self.refused.clone()));
            }
        }
        Ok(())
    }
}

/// Pseudo-SHA used by the graph for the working-directory row.
pub const WIP_SHA: &str = "WIP";

/// The dotted number run starting at the first digit of a tag name (`v1.10.2-rc.1` →
/// `[1, 10, 2]`, `"-rc.1"`), or None for a name without digits.
fn tag_version(name: &str) -> Option<(Vec<u128>, &str)> {
    let start = name.find(|c: char| c.is_ascii_digit())?;
    let mut parts = Vec::new();
    let mut rest = &name[start..];
    loop {
        let end = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
        // Absurdly long runs saturate instead of failing: they only need to sort high.
        parts.push(rest[..end].parse::<u128>().unwrap_or(u128::MAX));
        rest = &rest[end..];
        match rest.strip_prefix('.') {
            Some(next) if next.starts_with(|c: char| c.is_ascii_digit()) => rest = next,
            _ => return Some((parts, rest)),
        }
    }
}

/// Newest version first, like `git tag --sort=-v:refname`, so prefixes (`v`, `release-`)
/// do not decide the order and `v1.10.0` comes before `v1.9.2`. A release comes before its
/// pre-releases (`v1.0.0` before `v1.0.0-rc.1`); names without digits go last, by name.
pub(crate) fn compare_tag_names(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    match (tag_version(a), tag_version(b)) {
        (Some((va, ra)), Some((vb, rb))) => vb
            .cmp(&va)
            .then_with(|| match (ra.is_empty(), rb.is_empty()) {
                (true, false) => Ordering::Less,
                (false, true) => Ordering::Greater,
                // One key for every suffix keeps the order total (sort_by may panic otherwise):
                // the label before its number (rc before beta), then rc.10 before rc.9.
                _ => {
                    fn key(s: &str) -> (&str, Option<Vec<u128>>) {
                        (&s[..s.find(|c: char| c.is_ascii_digit()).unwrap_or(s.len())], tag_version(s).map(|(v, _)| v))
                    }
                    let ((la, na), (lb, nb)) = (key(ra), key(rb));
                    lb.cmp(la).then_with(|| nb.cmp(&na)).then_with(|| rb.cmp(ra))
                }
            })
            .then_with(|| a.cmp(b)),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => a.cmp(b),
    }
}

/// How a pull integrates the upstream when it is not a fast-forward.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PullMode {
    FastForwardOnly,
    #[default]
    Merge,
    Rebase,
}

impl PullMode {
    /// The setting's value: "ff-only", "merge" (default) or "rebase".
    pub fn parse(value: &str) -> PullMode {
        match value.trim() {
            "ff-only" => PullMode::FastForwardOnly,
            "rebase" => PullMode::Rebase,
            _ => PullMode::Merge,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct PullOptions {
    pub mode: PullMode,
    /// Stash tracked changes before integrating, restore them after.
    pub autostash: bool,
    /// Fetch every remote, not only the upstream's.
    pub fetch_all: bool,
    /// `None` follows `remote.<name>.prune` / `fetch.prune`.
    pub prune: Option<bool>,
    /// `--no-verify` for the merge commit.
    pub skip_hooks: bool,
}

/// Message of the stash a pull with autostash creates.
pub const AUTOSTASH_MESSAGE: &str = "gitsu autostash before pull";

pub struct GitEngine {
    repo: Repository,
}

// ── Shared helpers (also used by conflicts.rs, rebase.rs, bisect.rs) ─────────

fn git_err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

pub(crate) fn short_sha(oid: Oid) -> String {
    oid.to_string()[..7].to_string()
}

fn normalize_path(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

/// Formats a list of paths for an error message, truncating long lists.
pub(crate) fn list_paths(paths: &[String]) -> String {
    const MAX: usize = 10;
    let mut out = paths.iter().take(MAX).cloned().collect::<Vec<_>>().join(", ");
    if paths.len() > MAX {
        out.push_str(&format!(" and {} more", paths.len() - MAX));
    }
    out
}

pub(crate) fn overwrite_error(op: &str, paths: &[String]) -> GitError {
    git_err(format!(
        "Your local changes to the following files would be overwritten by {}: {}. Commit or stash them first.",
        op,
        list_paths(paths)
    ))
}

/// "Merge conflict in 2 files: a.txt, b.txt"
pub(crate) fn conflict_summary(label: &str, paths: &[String]) -> String {
    format!(
        "{} conflict in {} file{}: {}",
        label,
        paths.len(),
        if paths.len() == 1 { "" } else { "s" },
        list_paths(paths)
    )
}

/// Resolves any user-provided revision (full/short SHA, branch, tag, `HEAD`, `HEAD~2`…) to a commit.
pub(crate) fn resolve_commit<'r>(repo: &'r Repository, rev: &str) -> GitResult<git2::Commit<'r>> {
    let rev = rev.trim();
    if rev.is_empty() {
        return Err(git_err("No revision specified"));
    }
    let obj = repo
        .revparse_single(rev)
        .map_err(|_| git_err(format!("Unknown revision '{}'", rev)))?;
    obj.peel_to_commit()
        .map_err(|_| git_err(format!("'{}' does not point to a commit", rev)))
}

pub(crate) fn signature(repo: &Repository) -> GitResult<git2::Signature<'static>> {
    // Falls back to the author configured in Gitsu settings when Git has no identity.
    crate::settings::repo_signature(repo).map_err(|_| {
        git_err(
            "Git identity is not configured. Set your name and email in Settings (Author) \
             or run git config --global user.name \"Your Name\" / user.email \"you@example.com\".",
        )
    })
}

/// Checks out `target` without ever overwriting uncommitted work.
/// HEAD is not moved; callers update refs afterwards.
pub(crate) fn safe_checkout(repo: &Repository, target: &git2::Object<'_>, op: &str) -> GitResult<()> {
    let blocked: RefCell<Vec<String>> = RefCell::new(Vec::new());
    let result = {
        let mut cb = git2::build::CheckoutBuilder::new();
        cb.safe();
        cb.notify_on(git2::CheckoutNotificationType::CONFLICT);
        cb.notify(|_, path, _, _, _| {
            if let Some(p) = path {
                blocked.borrow_mut().push(normalize_path(p));
            }
            true
        });
        repo.checkout_tree(target, Some(&mut cb))
    };
    match result {
        Ok(()) => Ok(()),
        Err(e) => {
            let paths = blocked.into_inner();
            if !paths.is_empty() {
                Err(overwrite_error(op, &paths))
            } else if e.code() == ErrorCode::Conflict {
                Err(git_err(format!(
                    "Your local changes would be overwritten by {}. Commit or stash them first.",
                    op
                )))
            } else {
                Err(e.into())
            }
        }
    }
}

pub(crate) fn conflicted_paths(repo: &Repository) -> GitResult<Vec<String>> {
    let index = repo.index()?;
    let mut paths = BTreeSet::new();
    for c in index.conflicts()? {
        let c = c?;
        if let Some(e) = c.our.as_ref().or(c.their.as_ref()).or(c.ancestor.as_ref()) {
            paths.insert(String::from_utf8_lossy(&e.path).into_owned());
        }
    }
    Ok(paths.into_iter().collect())
}

/// True while a bisect runs, started by Gitsu (its state file) or by the git CLI (BISECT_LOG).
pub(crate) fn bisect_in_progress(repo: &Repository) -> bool {
    repo.path().join(crate::git::bisect::STATE_FILE).exists()
        || repo.state() == RepositoryState::Bisect
}

/// Refuses to start an operation while another one (merge, rebase, bisect…) is unfinished.
pub(crate) fn ensure_clean_state(repo: &Repository, op: &str) -> GitResult<()> {
    let what = match repo.state() {
        RepositoryState::Clean if bisect_in_progress(repo) => "a bisect",
        RepositoryState::Clean => return Ok(()),
        RepositoryState::Bisect => "a bisect",
        RepositoryState::Merge => "a merge",
        RepositoryState::Revert | RepositoryState::RevertSequence => "a revert",
        RepositoryState::CherryPick | RepositoryState::CherryPickSequence => "a cherry-pick",
        RepositoryState::Rebase
        | RepositoryState::RebaseInteractive
        | RepositoryState::RebaseMerge => "a rebase",
        RepositoryState::ApplyMailbox | RepositoryState::ApplyMailboxOrRebase => "a patch application (git am)",
    };
    Err(git_err(format!(
        "Cannot {}: {} is in progress. Complete or abort it first.",
        op, what
    )))
}

#[derive(Default)]
pub(crate) struct LocalChanges {
    pub staged: Vec<String>,
    pub modified: Vec<String>,
    pub untracked: Vec<String>,
    pub conflicted: Vec<String>,
}

impl LocalChanges {
    pub fn has_tracked_changes(&self) -> bool {
        !self.staged.is_empty() || !self.modified.is_empty() || !self.conflicted.is_empty()
    }
}

pub(crate) fn local_changes(repo: &Repository) -> GitResult<LocalChanges> {
    let mut opts = StatusOptions::new();
    opts.include_untracked(true)
        .recurse_untracked_dirs(true)
        .include_ignored(false);
    let statuses = repo.statuses(Some(&mut opts))?;
    let mut out = LocalChanges::default();
    for entry in statuses.iter() {
        let path = entry.path().unwrap_or("").to_string();
        let s = entry.status();
        if s.is_conflicted() {
            out.conflicted.push(path);
            continue;
        }
        if s.intersects(
            Status::INDEX_NEW
                | Status::INDEX_MODIFIED
                | Status::INDEX_DELETED
                | Status::INDEX_RENAMED
                | Status::INDEX_TYPECHANGE,
        ) {
            out.staged.push(path.clone());
        }
        if s.intersects(Status::WT_MODIFIED | Status::WT_DELETED | Status::WT_RENAMED | Status::WT_TYPECHANGE) {
            out.modified.push(path.clone());
        }
        if s.is_wt_new() {
            out.untracked.push(path);
        }
    }
    Ok(out)
}

pub(crate) fn ensure_no_tracked_changes(repo: &Repository, op: &str) -> GitResult<()> {
    let changes = local_changes(repo)?;
    if changes.has_tracked_changes() {
        let mut all: Vec<String> = changes
            .conflicted
            .iter()
            .chain(changes.staged.iter())
            .chain(changes.modified.iter())
            .cloned()
            .collect();
        all.sort();
        all.dedup();
        return Err(git_err(format!(
            "Cannot {}: you have uncommitted changes ({}). Commit or stash them first.",
            op,
            list_paths(&all)
        )));
    }
    Ok(())
}

fn changed_paths(repo: &Repository, from: Option<&git2::Tree<'_>>, to: &git2::Tree<'_>) -> GitResult<HashSet<String>> {
    let diff = repo.diff_tree_to_tree(from, Some(to), None)?;
    let mut set = HashSet::new();
    for d in diff.deltas() {
        for p in [d.old_file().path(), d.new_file().path()].into_iter().flatten() {
            set.insert(normalize_path(p));
        }
    }
    Ok(set)
}

/// Pre-flight check for merge / cherry-pick / revert: never let the operation
/// touch files that carry uncommitted work.
fn ensure_safe_to_integrate(
    repo: &Repository,
    base: Option<&git2::Tree<'_>>,
    theirs: &git2::Tree<'_>,
    op: &str,
) -> GitResult<()> {
    let changes = local_changes(repo)?;
    if !changes.conflicted.is_empty() {
        return Err(git_err(format!(
            "Cannot {}: unresolved conflicts in {}",
            op,
            list_paths(&changes.conflicted)
        )));
    }
    if !changes.staged.is_empty() {
        return Err(git_err(format!(
            "Cannot {}: you have staged changes ({}). Commit or stash them first.",
            op,
            list_paths(&changes.staged)
        )));
    }
    let touched = changed_paths(repo, base, theirs)?;
    let blocked: Vec<String> = changes
        .modified
        .iter()
        .chain(changes.untracked.iter())
        .filter(|p| touched.contains(*p))
        .cloned()
        .collect();
    if !blocked.is_empty() {
        return Err(overwrite_error(op, &blocked));
    }
    Ok(())
}

/// Whether deleting `branch` loses no commit, like `git branch -d`: its tip is reachable from
/// HEAD or from its upstream.
pub(crate) fn branch_merged(repo: &Repository, branch: &git2::Branch<'_>) -> bool {
    let Some(tip) = branch.get().target() else { return true };
    let merged_into = |target: Option<Oid>| target.is_some_and(|t| t == tip || repo.graph_descendant_of(t, tip).unwrap_or(false));
    merged_into(repo.head().ok().and_then(|h| h.target())) || merged_into(branch.upstream().ok().and_then(|u| u.get().target()))
}

/// Returns (full ref name, short name) of the checked-out branch; works on an unborn branch.
pub(crate) fn current_branch(repo: &Repository) -> GitResult<(String, String)> {
    let head = repo.find_reference("HEAD")?;
    match head.symbolic_target() {
        Some(t) if t.starts_with("refs/heads/") => {
            Ok((t.to_string(), t["refs/heads/".len()..].to_string()))
        }
        _ => Err(git_err("HEAD is detached. Check out a branch first.")),
    }
}

/// Finds a branch-like reference by user-facing name: local branch, remote branch, full ref or tag.
fn find_branch_ref<'r>(repo: &'r Repository, name: &str) -> GitResult<git2::Reference<'r>> {
    let candidates = [
        format!("refs/heads/{}", name),
        format!("refs/remotes/{}", name),
        name.to_string(),
        format!("refs/tags/{}", name),
    ];
    for c in candidates.iter() {
        if let Ok(r) = repo.find_reference(c) {
            return Ok(r);
        }
    }
    Err(git_err(format!("Branch '{}' not found", name)))
}

fn read_git_file(repo: &Repository, name: &str) -> Option<String> {
    std::fs::read_to_string(repo.path().join(name)).ok()
}

/// MERGE_MSG without git's comment lines.
fn stored_merge_msg(repo: &Repository) -> Option<String> {
    let raw = read_git_file(repo, "MERGE_MSG")?;
    let msg = raw
        .lines()
        .filter(|l| !l.starts_with('#'))
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string();
    if msg.is_empty() { None } else { Some(msg) }
}

pub(crate) fn merge_heads(repo: &Repository) -> GitResult<Vec<Oid>> {
    let raw = read_git_file(repo, "MERGE_HEAD").unwrap_or_default();
    raw.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|l| Oid::from_str(l).map_err(GitError::from))
        .collect()
}

/// Moves `refname` (or a detached HEAD when None) to `target` after a safe checkout.
pub(crate) fn fast_forward(repo: &Repository, refname: Option<&str>, target: Oid, op: &str, reflog: &str) -> GitResult<()> {
    let commit = repo.find_commit(target)?;
    safe_checkout(repo, commit.as_object(), op)?;
    match refname {
        Some(name) => {
            match repo.find_reference(name) {
                Ok(mut r) => {
                    r.set_target(target, reflog)?;
                }
                Err(_) => {
                    repo.reference(name, target, true, reflog)?;
                }
            }
            repo.set_head(name)?;
        }
        None => repo.set_head_detached(target)?,
    }
    Ok(())
}

/// Marker written when a rebase step could not even be applied (its checkout was refused,
/// e.g. an untracked file in the way). libgit2 has already advanced to that step, so
/// "continue" must apply it instead of committing an empty step.
const REBASE_BLOCKED_FILE: &str = "gitsu-rebase-blocked";

fn read_blocked_step(repo: &Repository) -> Option<usize> {
    read_git_file(repo, REBASE_BLOCKED_FILE)?.trim().parse().ok()
}

pub(crate) fn clear_rebase_marker(repo: &Repository) {
    let _ = std::fs::remove_file(repo.path().join(REBASE_BLOCKED_FILE));
}

/// "<short sha> <summary>" of a commit, for messages.
pub(crate) fn commit_label(repo: &Repository, id: Oid) -> String {
    let summary = repo
        .find_commit(id)
        .ok()
        .and_then(|c| c.summary().map(str::to_string))
        .unwrap_or_default();
    format!("{} {}", short_sha(id), summary).trim_end().to_string()
}

fn rebase_step_label(repo: &Repository, rebase: &mut git2::Rebase<'_>, idx: usize) -> String {
    rebase
        .nth(idx)
        .map(|op| commit_label(repo, op.id()))
        .unwrap_or_else(|| format!("step {}", idx + 1))
}

/// Commits the current rebase step; Ok(false) when the step has nothing to commit.
/// libgit2's rebase cannot sign, so with `commit.gpgsign` the commit it made is replaced
/// by a signed copy before the next step starts from HEAD.
fn commit_rebase_step(repo: &Repository, rebase: &mut git2::Rebase<'_>, sig: &git2::Signature<'_>) -> GitResult<bool> {
    let oid = match rebase.commit(None, sig, None) {
        Ok(oid) => oid,
        Err(e) if e.code() == ErrorCode::Applied => return Ok(false),
        Err(e) => return Err(e.into()),
    };
    let original = rebase.operation_current().and_then(|i| rebase.nth(i)).map(|op| op.id());
    let mut new_oid = oid;
    if sign_enabled(repo, false) {
        let commit = repo.find_commit(oid)?;
        let parents: Vec<git2::Commit<'_>> = commit.parents().collect();
        let parent_refs: Vec<&git2::Commit<'_>> = parents.iter().collect();
        let message = String::from_utf8_lossy(commit.message_bytes()).into_owned();
        let signed = create_signed_commit(repo, &commit.author(), &commit.committer(), &message, &commit.tree()?, &parent_refs)
            .map_err(|e| git_err(format!("{}. The rebase is paused on an unsigned commit: abort it, fix signing, and retry.", e)))?;
        repo.set_head_detached(signed)?;
        new_oid = signed;
    }
    if let Some(old) = original {
        record_rewritten(repo, old, new_oid);
    }
    Ok(true)
}

/// `old new` pairs of the running libgit2 rebase, for post-rewrite. Kept in the rebase
/// state directory, which finishing or aborting the rebase removes.
const REWRITTEN_FILE: &str = "gitsu-rewritten";

fn record_rewritten(repo: &Repository, old: Oid, new: Oid) {
    use std::io::Write;
    let dir = repo.path().join("rebase-merge");
    if !dir.is_dir() {
        return;
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join(REWRITTEN_FILE)) {
        let _ = writeln!(f, "{} {}", old, new);
    }
}

/// post-rewrite `rebase` with one `old new` line per rewritten commit, like `git rebase`.
pub(crate) fn run_post_rewrite_rebase(repo: &Repository, pairs: &str) {
    if !pairs.is_empty() {
        hooks::run_post(repo, "post-rewrite", &["rebase"], Some(pairs));
    }
}

/// Applies rebase step `idx` that libgit2 advanced to but could not check out.
/// Refuses (changing nothing) while local files would still be overwritten.
fn replay_rebase_step(repo: &Repository, rebase: &mut git2::Rebase<'_>, idx: usize) -> GitResult<()> {
    let op_id = rebase
        .nth(idx)
        .map(|op| op.id())
        .ok_or_else(|| git_err("The current rebase step no longer exists"))?;
    let commit = repo.find_commit(op_id)?;
    let head = repo.head()?.peel_to_commit()?;
    let base_tree = match commit.parent(0) {
        Ok(p) => p.tree()?,
        Err(_) => repo.find_tree(repo.treebuilder(None)?.write()?)?,
    };
    let theirs = commit.tree()?;

    let changes = local_changes(repo)?;
    let touched = changed_paths(repo, Some(&base_tree), &theirs)?;
    let blocked: Vec<String> = changes
        .staged
        .iter()
        .chain(changes.modified.iter())
        .chain(changes.untracked.iter())
        .chain(changes.conflicted.iter())
        .filter(|p| touched.contains(*p))
        .cloned()
        .collect();
    if !blocked.is_empty() {
        return Err(git_err(format!(
            "Cannot apply {} yet: it would overwrite {}. Move or remove these files, then continue, or abort the rebase.",
            commit_label(repo, op_id),
            list_paths(&blocked)
        )));
    }

    let merged = repo.merge_trees(&base_tree, &head.tree()?, &theirs, None)?;
    let mut index = repo.index()?;
    index.clear()?;
    for entry in merged.iter() {
        index.add(&entry)?;
    }
    index.write()?;
    let mut cb = git2::build::CheckoutBuilder::new();
    cb.safe().allow_conflicts(true).conflict_style_merge(true);
    repo.checkout_index(Some(&mut index), Some(&mut cb))?;
    Ok(())
}

/// Drives a libgit2 rebase until it finishes or stops on conflicts.
/// When `commit_current` is true the current (resolved) step is committed first.
pub(crate) fn drive_rebase(
    repo: &Repository,
    rebase: &mut git2::Rebase<'_>,
    commit_current: bool,
) -> GitResult<RebaseResult> {
    let sig = signature(repo)?;
    let total = rebase.len();
    let stopped = |rebase: &mut git2::Rebase<'_>| -> GitResult<RebaseResult> {
        let paths = conflicted_paths(repo)?;
        Ok(RebaseResult {
            success: false,
            conflicts: GitEngine::collect_conflicts(repo)?,
            current_commit: rebase.operation_current().map(|i| i + 1),
            total_commits: Some(total),
            message: format!(
                "{}. Resolve the conflicts, then continue, skip this commit or abort the rebase.",
                conflict_summary("Rebase", &paths)
            ),
        })
    };

    if commit_current {
        if let Some(cur) = rebase.operation_current() {
            if read_blocked_step(repo) == Some(cur) {
                replay_rebase_step(repo, rebase, cur)?;
                clear_rebase_marker(repo);
                if repo.index()?.has_conflicts() {
                    return stopped(rebase);
                }
                // Nothing to commit here means the change is already upstream: drop it like git.
                commit_rebase_step(repo, rebase, &sig)?;
            } else {
                if repo.index()?.has_conflicts() {
                    return stopped(rebase);
                }
                if !commit_rebase_step(repo, rebase, &sig)? {
                    // Never drop a commit silently: git asks for an explicit skip here too.
                    return Err(git_err(format!(
                        "Nothing to commit for {}: the resolved step has no changes. Skip this commit to drop it, or abort the rebase.",
                        rebase_step_label(repo, rebase, cur)
                    )));
                }
            }
        }
    }

    loop {
        match rebase.next() {
            None => break,
            Some(Err(e)) => {
                let cur = rebase.operation_current();
                let label = match cur {
                    Some(i) => {
                        let _ = std::fs::write(repo.path().join(REBASE_BLOCKED_FILE), i.to_string());
                        rebase_step_label(repo, rebase, i)
                    }
                    None => "the next commit".to_string(),
                };
                let reason = if e.code() == ErrorCode::Conflict || e.message().contains("conflict") {
                    "local changes or untracked files would be overwritten".to_string()
                } else {
                    e.message().to_string()
                };
                return Err(git_err(format!(
                    "Rebase paused before applying {}: {}. Move or commit the blocking files and continue (the commit is applied again), skip it, or abort the rebase.",
                    label, reason
                )));
            }
            Some(Ok(_)) => {
                if repo.index()?.has_conflicts() {
                    return stopped(rebase);
                }
                // A step with nothing to commit is already upstream: dropped, like git does.
                commit_rebase_step(repo, rebase, &sig)?;
            }
        }
    }
    let rewritten = read_git_file(repo, &format!("rebase-merge/{}", REWRITTEN_FILE)).unwrap_or_default();
    rebase.finish(Some(&sig))?;
    clear_rebase_marker(repo);
    run_post_rewrite_rebase(repo, &rewritten);
    Ok(RebaseResult {
        success: true,
        conflicts: vec![],
        current_commit: None,
        total_commits: Some(total),
        message: String::new(),
    })
}

fn start_rebase<'r>(
    repo: &'r Repository,
    upstream: &git2::AnnotatedCommit<'r>,
) -> GitResult<git2::Rebase<'r>> {
    ensure_no_tracked_changes(repo, "rebase")?;
    clear_rebase_marker(repo);
    repo.rebase(None, Some(upstream), None, None).map_err(|e| {
        if e.message().contains("uncommitted") {
            git_err("Cannot rebase: you have uncommitted changes. Commit or stash them first.")
        } else {
            e.into()
        }
    })
}

/// pre-rebase `<upstream>` before a rebase libgit2 drives, like `git rebase` (`--no-verify` skips it).
fn run_pre_rebase(repo: &Repository, upstream: &str, skip_hooks: bool) -> GitResult<()> {
    if skip_hooks {
        return Ok(());
    }
    hooks::run_pre(repo, "pre-rebase", &[upstream], None)
}

/// Runs the git CLI for operations libgit2 cannot drive (multi-commit sequencer states),
/// never waiting for an editor.
pub(crate) fn git_cli(repo: &Repository, args: &[&str]) -> GitResult<()> {
    let cwd = repo
        .workdir()
        .ok_or_else(|| git_err("Bare repositories have no working tree"))?;
    let mut cmd = crate::util::git_command_in(&cwd.to_string_lossy(), &["GIT_EDITOR"]);
    cmd.args(args).env("GIT_EDITOR", "true");
    let out = crate::util::command_output(cmd, None).map_err(git_err)?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let msg = if stderr.is_empty() { stdout } else { stderr };
        return Err(git_err(if msg.is_empty() { format!("git {} failed", args.join(" ")) } else { msg }));
    }
    Ok(())
}

fn sequencer_command(state: RepositoryState) -> Option<&'static str> {
    match state {
        RepositoryState::CherryPickSequence => Some("cherry-pick"),
        RepositoryState::RevertSequence => Some("revert"),
        _ => None,
    }
}

/// Writes `message` to COMMIT_EDITMSG, then runs prepare-commit-msg (`<file> <source…>`)
/// and, with `verify` (no `--no-verify`), commit-msg (`<file>`). A message the hooks left
/// alone is returned byte for byte; a rewritten one gets the `commit.cleanup` mode.
fn run_message_hooks(repo: &Repository, message: &str, source: &[&str], verify: bool) -> GitResult<String> {
    let path = repo.path().join("COMMIT_EDITMSG");
    std::fs::write(&path, message)?;
    let file = path.to_string_lossy().into_owned();
    let mut args = vec![file.as_str()];
    args.extend_from_slice(source);
    hooks::run_pre(repo, "prepare-commit-msg", &args, None)?;
    if verify {
        hooks::run_pre(repo, "commit-msg", &[&file], None)?;
    }
    let after = std::fs::read_to_string(&path)?;
    if after == message {
        return Ok(message.to_string());
    }
    let cleaned = cleanup_message(repo, &after)?;
    if cleaned.trim().is_empty() {
        return Err(git_err("Aborting commit: the commit message is empty after the commit hooks ran"));
    }
    Ok(cleaned)
}

/// prepare-commit-msg for the commit a cherry-pick or revert is about to create, like Git (which
/// runs neither pre-commit nor commit-msg there, so `--no-verify` changes nothing). A failing
/// hook leaves the operation in progress, as Git does.
fn run_pick_message_hooks(repo: &Repository, message: &str, what: &str) -> GitResult<String> {
    run_message_hooks(repo, message, &["message"], false)
        .map_err(|e| git_err(format!("{}\n\nThe {} is left in progress: commit it once fixed, or abort it.", e, what)))
}

/// `core.commentChar` as a byte (`#` by default, for `auto` and for multi-byte values).
fn comment_char(repo: &Repository) -> u8 {
    repo.config()
        .ok()
        .and_then(|c| c.get_string("core.commentChar").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() == 1)
        .map(|s| s.as_bytes()[0])
        .unwrap_or(b'#')
}

/// Applies `commit.cleanup` to a message that is not edited in an editor (like `git commit
/// -m`): `verbatim` keeps it, `strip` also drops comment lines, `scissors` cuts it at the
/// scissors line, anything else (`default`, `whitespace`) is the whitespace cleanup.
fn cleanup_message(repo: &Repository, message: &str) -> GitResult<String> {
    let mode = repo
        .config()
        .ok()
        .and_then(|c| c.get_string("commit.cleanup").ok())
        .unwrap_or_default();
    let comment = comment_char(repo);
    Ok(match mode.trim() {
        "verbatim" => message.to_string(),
        "strip" => git2::message_prettify(message, Some(comment))?,
        "scissors" => {
            let scissors = format!("{} ------------------------ >8 ------------------------", comment as char);
            let mut kept = String::new();
            for line in message.split_inclusive('\n') {
                if line.trim_end_matches(['\r', '\n']) == scissors {
                    break;
                }
                kept.push_str(line);
            }
            git2::message_prettify(&kept, None)?
        }
        _ => git2::message_prettify(message, None)?,
    })
}

fn head_oid_hex(repo: &Repository) -> String {
    repo.head()
        .ok()
        .and_then(|h| h.target())
        .map(|o| o.to_string())
        .unwrap_or_else(|| hooks::zero_oid().to_string())
}

/// post-merge after a merge or pull that updated the working tree (`0`: not a squash).
pub(crate) fn run_post_merge(repo: &Repository) {
    hooks::run_post(repo, "post-merge", &["0"], None);
}

/// Commits the result of a merge / cherry-pick / revert that stopped on conflicts.
/// The commit is signed when `sign` is true or `commit.gpgsign` is set. The commit hooks run
/// as for `git commit`; without `verify` (`--no-verify`) pre-commit and commit-msg are skipped.
pub(crate) fn finish_in_progress(repo: &Repository, message: Option<&str>, sign: bool, verify: bool) -> GitResult<String> {
    let mut index = repo.index()?;
    index.read(true)?;
    if index.has_conflicts() {
        let paths = conflicted_paths(repo)?;
        return Err(git_err(format!(
            "Cannot commit: unresolved conflicts remain in {}",
            list_paths(&paths)
        )));
    }
    let message = message.map(str::trim).filter(|m| !m.is_empty()).map(str::to_string);
    let source: &[&str] = if message.is_some() { &["message"] } else { &["merge"] };

    // A multi-commit cherry-pick / revert started by the git CLI: cleaning the state
    // ourselves would delete its todo list, so let git conclude this step and go on.
    // `git commit` runs the commit hooks itself.
    if let Some(cmd) = sequencer_command(repo.state()) {
        if let Some(msg) = &message {
            let mut args = vec!["commit", "-m", msg.as_str()];
            if sign {
                args.push("-S");
            }
            if !verify {
                args.push("--no-verify");
            }
            git_cli(repo, &args)?;
        }
        // An interactive cherry-pick started with Gitsu's signing setting keeps signing.
        let mut args = Vec::new();
        if sign || super::rebase::sign_requested(repo) {
            args.extend(["-c", "commit.gpgsign=true"]);
        }
        args.extend([cmd, "--continue"]);
        git_cli(repo, &args)?;
        super::rebase::clear_state_dir_if_done(repo);
        return Ok(repo.head()?.peel_to_commit()?.id().to_string());
    }

    if verify {
        hooks::run_pre(repo, "pre-commit", &[], None)?;
        // Hooks such as lint-staged restage files.
        index.read(true)?;
    }
    let finalize = |msg: String| run_message_hooks(repo, &msg, source, verify);

    let tree = repo.find_tree(index.write_tree()?)?;
    let sig = signature(repo)?;
    let head = repo.head()?.peel_to_commit()?;
    let stored = stored_merge_msg(repo);
    let ensure_not_empty = |what: &str, original: Option<Oid>| -> GitResult<()> {
        if tree.id() == head.tree_id() {
            let label = original.map(|o| format!(" of {}", commit_label(repo, o))).unwrap_or_default();
            return Err(git_err(format!(
                "Nothing to commit: after resolution the {}{} makes no changes. Skip it to finish without a commit.",
                what, label
            )));
        }
        Ok(())
    };

    let oid = match repo.state() {
        RepositoryState::Merge => {
            let mut parents = vec![head.clone()];
            for oid in merge_heads(repo)? {
                parents.push(repo.find_commit(oid)?);
            }
            let msg = finalize(message.or(stored).unwrap_or_else(|| "Merge commit".to_string()))?;
            let refs: Vec<&git2::Commit<'_>> = parents.iter().collect();
            commit_on_head(repo, &sig, &sig, &msg, &tree, &refs, sign)?
        }
        RepositoryState::CherryPick => {
            let original = read_git_file(repo, "CHERRY_PICK_HEAD")
                .and_then(|s| Oid::from_str(s.trim()).ok())
                .and_then(|oid| repo.find_commit(oid).ok());
            ensure_not_empty("cherry-pick", original.as_ref().map(|c| c.id()))?;
            let author = original.as_ref().map(|c| c.author().to_owned()).unwrap_or_else(|| sig.clone());
            let msg = finalize(
                message
                    .or(stored)
                    .or_else(|| original.as_ref().and_then(|c| c.message().map(str::to_string)))
                    .unwrap_or_else(|| "Cherry-pick".to_string()),
            )?;
            commit_on_head(repo, &author, &sig, &msg, &tree, &[&head], sign)?
        }
        RepositoryState::Revert => {
            let original = read_git_file(repo, "REVERT_HEAD").and_then(|s| Oid::from_str(s.trim()).ok());
            ensure_not_empty("revert", original)?;
            let msg = finalize(message.or(stored).unwrap_or_else(|| "Revert".to_string()))?;
            commit_on_head(repo, &sig, &sig, &msg, &tree, &[&head], sign)?
        }
        _ => return Err(git_err("No merge, cherry-pick or revert is in progress")),
    };
    repo.cleanup_state()?;
    hooks::run_post(repo, "post-commit", &[], None);
    Ok(oid.to_string())
}

/// Commits a merge that applied without conflicts like `git merge`: pre-merge-commit (unless
/// `verify` is false, i.e. `--no-verify`), then the message hooks with source `merge`. A
/// failing hook leaves the merge in progress, as Git does.
fn commit_clean_merge(repo: &Repository, parents: &[&git2::Commit<'_>], message: &str, verify: bool) -> GitResult<()> {
    let left_in_progress =
        |e: GitError| git_err(format!("{}\n\nThe merge is left in progress: commit it once fixed, or abort it.", e));
    if verify {
        hooks::run_pre(repo, "pre-merge-commit", &[], None).map_err(left_in_progress)?;
    }
    let msg = run_message_hooks(repo, message, &["merge"], verify).map_err(left_in_progress)?;
    let mut index = repo.index()?;
    // Hooks such as lint-staged restage files.
    index.read(true)?;
    let tree = repo.find_tree(index.write_tree()?)?;
    let sig = signature(repo)?;
    commit_on_head(repo, &sig, &sig, &msg, &tree, parents, false)?;
    repo.cleanup_state()?;
    Ok(())
}

/// Puts every path touched by the unfinished operation back to its HEAD version
/// (conflicted paths and paths whose index differs from HEAD); unrelated local edits
/// and untracked files are kept.
pub(crate) fn restore_touched_paths(repo: &Repository) -> GitResult<()> {
    let head_tree = repo.head()?.peel_to_tree()?;
    let mut index = repo.index()?;
    let mut paths: BTreeSet<String> = conflicted_paths(repo)?.into_iter().collect();
    let diff = repo.diff_tree_to_index(Some(&head_tree), Some(&index), None)?;
    for d in diff.deltas() {
        for p in [d.old_file().path(), d.new_file().path()].into_iter().flatten() {
            paths.insert(normalize_path(p));
        }
    }
    if paths.is_empty() {
        return Ok(());
    }
    for p in &paths {
        index.remove_path(Path::new(p))?;
    }
    index.write()?;

    let in_head: Vec<&String> = paths
        .iter()
        .filter(|p| head_tree.get_path(Path::new(p.as_str())).is_ok())
        .collect();
    if !in_head.is_empty() {
        let mut co = git2::build::CheckoutBuilder::new();
        co.force();
        for p in &in_head {
            co.path(literal_pathspec(p));
        }
        repo.checkout_tree(head_tree.as_object(), Some(&mut co))?;
    }
    if let Some(workdir) = repo.workdir() {
        for p in paths.iter().filter(|p| !in_head.contains(p)) {
            let _ = std::fs::remove_file(workdir.join(p));
        }
    }
    Ok(())
}

/// Undoes an unfinished merge / cherry-pick / revert like `git merge --abort`:
/// paths touched by the operation go back to HEAD, unrelated local edits are kept.
pub(crate) fn abort_in_progress(repo: &Repository) -> GitResult<()> {
    if let Some(cmd) = sequencer_command(repo.state()) {
        return git_cli(repo, &[cmd, "--abort"]);
    }
    restore_touched_paths(repo)?;
    repo.cleanup_state()?;
    Ok(())
}

/// Conflicts outside any operation (a stash applied with conflicts): the conflict
/// markers in the files hold the user's work, so only the index is reset to HEAD;
/// the working files are left untouched for the user to edit or discard.
pub(crate) fn unconflict_index_keep_workdir(repo: &Repository) -> GitResult<()> {
    let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
    let mut index = repo.index()?;
    for p in conflicted_paths(repo)? {
        index.remove_path(Path::new(&p))?;
        if let Some(entry) = head_tree.as_ref().and_then(|t| t.get_path(Path::new(&p)).ok()) {
            let blob = repo.find_blob(entry.id())?;
            index.add(&index_entry(&p, entry.filemode() as u32, entry.id(), blob.size()))?;
        }
    }
    index.write()?;
    Ok(())
}

/// Index entry without stat data: git and libgit2 re-hash the file on the next status.
pub(crate) fn index_entry(path: &str, mode: u32, id: Oid, size: usize) -> git2::IndexEntry {
    git2::IndexEntry {
        ctime: git2::IndexTime::new(0, 0),
        mtime: git2::IndexTime::new(0, 0),
        dev: 0,
        ino: 0,
        mode,
        uid: 0,
        gid: 0,
        file_size: size as u32,
        id,
        flags: 0,
        flags_extended: 0,
        path: path.as_bytes().to_vec(),
    }
}

/// Makes glob characters literal: libgit2 treats checkout paths as patterns, so a file
/// named `[id].tsx` would otherwise also match `i.tsx` and `d.tsx`. Bracket classes are
/// used instead of backslash escapes, which do not work on Windows.
pub(crate) fn literal_pathspec(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for c in path.chars() {
        match c {
            '*' | '?' | '[' => {
                out.push('[');
                out.push(c);
                out.push(']');
            }
            _ => out.push(c),
        }
    }
    out
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum IndexEdit {
    /// Selected unstaged changes (index → workdir) are added to the index.
    Stage,
    /// Selected staged changes (HEAD → index) are removed from the index.
    Unstage,
}

/// Rewrites the index entry of `path` from a diff, keeping only the selected changes
/// (Stage) or dropping only the selected ones (Unstage). Never touches the workdir.
/// `select(hunk_idx, line)` picks lines; hunk indices match `get_commit_hunks("WIP", path)`.
pub(crate) fn partial_index_update<F>(repo: &Repository, path: &str, edit: IndexEdit, select: F) -> GitResult<()>
where
    F: Fn(usize, &git2::DiffLine<'_>) -> bool,
{
    let path = path.replace('\\', "/");
    if let Some(driver) = lfs::filter_driver(repo, &path) {
        let what = if driver == "lfs" { "a Git LFS file".to_string() } else { format!("stored through the '{}' filter", driver) };
        return Err(git_err(format!("'{}' is {}: stage or unstage the whole file", path, what)));
    }
    let mut index = repo.index()?;
    if index.conflicts()?.flatten().any(|c| {
        c.our.as_ref().or(c.their.as_ref()).or(c.ancestor.as_ref()).map(|e| e.path == path.as_bytes()).unwrap_or(false)
    }) {
        return Err(git_err(format!("'{}' has unresolved conflicts: resolve them first", path)));
    }
    let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
    let mut opts = DiffOptions::new();
    opts.pathspec(&path).disable_pathspec_match(true);
    let diff = match edit {
        IndexEdit::Stage => {
            opts.include_untracked(true).recurse_untracked_dirs(true).show_untracked_content(true);
            repo.diff_index_to_workdir(Some(&index), Some(&mut opts))?
        }
        IndexEdit::Unstage => repo.diff_tree_to_index(head_tree.as_ref(), Some(&index), Some(&mut opts))?,
    };
    if diff.deltas().len() == 0 {
        let kind = if edit == IndexEdit::Stage { "unstaged" } else { "staged" };
        return Err(git_err(format!("No {} changes in '{}'", kind, path)));
    }
    let binary_err = || git_err(format!("Cannot select part of binary file '{}'; use the whole file", path));
    let patch = git2::Patch::from_diff(&diff, 0)?.ok_or_else(binary_err)?;
    if patch.delta().flags().is_binary() {
        return Err(binary_err());
    }

    // The old side of the diff: index entry when staging, HEAD entry when unstaging.
    let (base_id, base_mode) = match edit {
        IndexEdit::Stage => match index.get_path(Path::new(&path), 0) {
            Some(e) => (Some(e.id), Some(e.mode)),
            None => (None, None),
        },
        IndexEdit::Unstage => match head_tree.as_ref().and_then(|t| t.get_path(Path::new(&path)).ok()) {
            Some(e) => (Some(e.id()), Some(e.filemode() as u32)),
            None => (None, None),
        },
    };
    let old_blob = match base_id {
        Some(id) => repo.find_blob(id)?.content().to_vec(),
        None => Vec::new(),
    };
    let old_lines: Vec<&[u8]> = old_blob.split_inclusive(|b| *b == b'\n').collect();

    let mut out: Vec<u8> = Vec::with_capacity(old_blob.len());
    let push = |out: &mut Vec<u8>, bytes: &[u8]| {
        // A line without trailing newline followed by more content must not be glued to it.
        if !out.is_empty() && !out.ends_with(b"\n") {
            out.push(b'\n');
        }
        out.extend_from_slice(bytes);
    };

    let mut old_pos = 0usize;
    let mut selected_any = false;
    let mut applied_any = false;
    let mut all_deletions_applied = true;
    for h in 0..patch.num_hunks() {
        let (hunk, line_count) = patch.hunk(h)?;
        let start = hunk.old_start() as usize;
        let copy_until = if hunk.old_lines() == 0 { start } else { start.saturating_sub(1) };
        while old_pos < copy_until && old_pos < old_lines.len() {
            push(&mut out, old_lines[old_pos]);
            old_pos += 1;
        }
        for l in 0..line_count {
            let line = patch.line_in_hunk(h, l)?;
            let origin = line.origin();
            if origin != '+' && origin != '-' {
                if origin == ' ' {
                    push(&mut out, line.content());
                    old_pos += 1;
                }
                continue;
            }
            let selected = select(h, &line);
            selected_any |= selected;
            // Unstaging keeps (re-applies) every staged change except the selected ones.
            let apply = selected == (edit == IndexEdit::Stage);
            applied_any |= apply;
            if origin == '-' {
                if !apply {
                    all_deletions_applied = false;
                    push(&mut out, line.content());
                }
                old_pos += 1;
            } else if apply {
                push(&mut out, line.content());
            }
        }
    }
    while old_pos < old_lines.len() {
        push(&mut out, old_lines[old_pos]);
        old_pos += 1;
    }

    if !selected_any {
        return Err(git_err("The selection contains no changed lines"));
    }

    let deleted = patch.delta().status() == git2::Delta::Deleted && all_deletions_applied;
    let back_to_absent = edit == IndexEdit::Unstage && base_id.is_none() && !applied_any;
    if deleted || back_to_absent {
        index.remove_path(Path::new(&path))?;
        index.write()?;
        return Ok(());
    }

    let new_file_mode = u32::from(patch.delta().new_file().mode());
    let mode = index
        .get_path(Path::new(&path), 0)
        .map(|e| e.mode)
        .or(base_mode)
        .or_else(|| (new_file_mode != 0).then_some(new_file_mode))
        .unwrap_or(0o100644);
    let entry = index_entry(&path, mode, Oid::zero(), out.len());
    index.add_frombuffer(&entry, &out)?;
    index.write()?;
    Ok(())
}

/// Display options of a diff. Only the default view lines up with hunk staging: with
/// whitespace ignored or the whole file as context, hunk indices differ from the real diff.
#[derive(Debug, Clone, Copy, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DiffView {
    /// Like `git diff -w`.
    pub ignore_whitespace: bool,
    /// The whole file as context, so one hunk shows the entire file with its changes.
    pub full_file: bool,
}

/// Context large enough to cover any displayable file (diffs are capped at 5 MB).
const FULL_FILE_CONTEXT: u32 = 10_000_000;

impl DiffView {
    pub(crate) fn apply(&self, opts: &mut DiffOptions) {
        if self.ignore_whitespace {
            opts.ignore_whitespace(true);
        }
        if self.full_file {
            opts.context_lines(FULL_FILE_CONTEXT).interhunk_lines(FULL_FILE_CONTEXT);
        }
    }
}

/// Per-file display limit for diffs and hunks sent to the UI.
pub(crate) const MAX_FILE_DIFF_BYTES: usize = 5 * 1024 * 1024;
/// Whole-response limit for multi-file patches.
const MAX_TOTAL_DIFF_BYTES: usize = 20 * 1024 * 1024;

fn hunks_from_diff(diff: &git2::Diff<'_>, staged: bool) -> GitResult<Vec<HunkJson>> {
    let mut hunks = Vec::new();
    for i in 0..diff.deltas().len() {
        let delta = diff.get_delta(i).ok_or_else(|| git_err("Diff changed while reading it"))?;
        let patch = match git2::Patch::from_diff(diff, i)? {
            Some(p) if !p.delta().flags().is_binary() => p,
            // No patch for a changed file means libgit2 considered it binary.
            other => {
                if other.is_some() || delta.status() != git2::Delta::Unmodified {
                    hunks.push(HunkJson {
                        header: "Binary file".to_string(),
                        lines: Vec::new(),
                        staged,
                        binary: true,
                        truncated: false,
                        lfs: None,
                    });
                }
                continue;
            }
        };
        let mut bytes = 0usize;
        'hunks: for h in 0..patch.num_hunks() {
            let (hunk, line_count) = patch.hunk(h)?;
            let header = String::from_utf8_lossy(hunk.header()).trim_end().to_string();
            hunks.push(HunkJson { header, lines: Vec::new(), staged, binary: false, truncated: false, lfs: None });
            let current = hunks.last_mut().expect("just pushed");
            for l in 0..line_count {
                let line = patch.line_in_hunk(h, l)?;
                let kind = match line.origin() {
                    '+' => Some("add".to_string()),
                    '-' => Some("del".to_string()),
                    ' ' => None,
                    _ => continue,
                };
                bytes += line.content().len();
                if bytes > MAX_FILE_DIFF_BYTES {
                    current.truncated = true;
                    break 'hunks;
                }
                current.lines.push(LineJson { content: String::from_utf8_lossy(line.content()).into_owned(), kind });
            }
        }
    }
    Ok(hunks)
}

/// Renders a diff as patch text, capping each file (and the whole output) so a huge
/// or generated file cannot freeze the UI.
fn patch_text(diff: &git2::Diff<'_>) -> GitResult<String> {
    let mut buf: Vec<u8> = Vec::new();
    let mut file_bytes = 0usize;
    let mut file_truncated = false;
    let mut total_truncated = false;
    diff.print(git2::DiffFormat::Patch, |_d, _h, line| {
        if total_truncated {
            return true;
        }
        let origin = line.origin();
        match origin {
            'F' => {
                file_bytes = 0;
                file_truncated = false;
            }
            '+' | '-' | ' ' => {
                if file_truncated {
                    return true;
                }
                file_bytes += line.content().len() + 1;
                if file_bytes > MAX_FILE_DIFF_BYTES {
                    file_truncated = true;
                    buf.extend_from_slice(b"\\ Diff truncated: file too large to display\n");
                    return true;
                }
                buf.push(origin as u8);
            }
            _ => {}
        }
        buf.extend_from_slice(line.content());
        if buf.len() > MAX_TOTAL_DIFF_BYTES {
            total_truncated = true;
            buf.extend_from_slice(b"\n\\ Diff truncated: too large to display\n");
        }
        true
    })?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// Pairs deletions with additions of similar content so renames show as one entry
/// (git does this by default; libgit2 only on request).
fn detect_renames(diff: &mut git2::Diff<'_>) -> GitResult<()> {
    let mut find = git2::DiffFindOptions::new();
    find.renames(true).renames_from_rewrites(true);
    diff.find_similar(Some(&mut find))?;
    Ok(())
}

fn changes_from_diff(diff: &git2::Diff<'_>) -> Vec<FileChange> {
    let mut file_stats: std::collections::HashMap<String, (usize, usize)> = std::collections::HashMap::new();
    let _ = diff.foreach(
        &mut |_, _| true,
        None,
        None,
        Some(&mut |delta, _, line| {
            let path = delta
                .new_file().path()
                .or_else(|| delta.old_file().path())
                .map(normalize_path)
                .unwrap_or_default();
            let entry = file_stats.entry(path).or_insert((0, 0));
            match line.origin() {
                '+' => entry.0 += 1,
                '-' => entry.1 += 1,
                _ => {}
            }
            true
        }),
    );

    diff.deltas()
        .map(|delta| {
            let path = delta
                .new_file()
                .path()
                .or_else(|| delta.old_file().path())
                .map(normalize_path)
                .unwrap_or_default();
            let status = match delta.status() {
                git2::Delta::Added | git2::Delta::Untracked => FileStatus::Added,
                git2::Delta::Deleted => FileStatus::Deleted,
                git2::Delta::Modified => FileStatus::Modified,
                git2::Delta::Typechange => FileStatus::Typechange,
                // The payload is the previous path; `path` already holds the new one.
                git2::Delta::Renamed => FileStatus::Renamed(
                    delta.old_file().path().map(normalize_path).unwrap_or_default(),
                ),
                git2::Delta::Copied => FileStatus::Copied(path.clone()),
                _ => FileStatus::Unknown,
            };
            let (additions, deletions) = file_stats.get(&path).copied().unwrap_or((0, 0));
            FileChange { path, status, additions, deletions }
        })
        .collect()
}

/// Validates a path given by the UI as a plain relative path inside the working tree
/// (no absolute path, drive prefix, `..`, or `.git` component) and normalizes separators.
pub(crate) fn validate_workdir_path(path: &str) -> GitResult<String> {
    let rel = path.trim().replace('\\', "/");
    let rel = rel.trim_end_matches('/').to_string();
    let outside = || git_err(format!("'{}' is not a path inside the repository", path));
    if rel.is_empty() || rel.starts_with('/') || Path::new(&rel).is_absolute() {
        return Err(outside());
    }
    for c in Path::new(&rel).components() {
        match c {
            std::path::Component::Normal(name) if !is_protected_name(&name.to_string_lossy()) => {}
            _ => return Err(outside()),
        }
    }
    Ok(rel)
}

/// Names that may designate the `.git` folder, like Git's core.protectNTFS: the NTFS short
/// name `GIT~1` (any `git~N`) everywhere and, on Windows, names Windows rewrites or reads as
/// another file (trailing dots or spaces, `name:stream` alternate data streams).
fn is_protected_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower == ".git" {
        return true;
    }
    if let Some(n) = lower.strip_prefix("git~") {
        if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) {
            return true;
        }
    }
    cfg!(windows) && (name.ends_with('.') || name.ends_with(' ') || name.contains(':'))
}

/// Deletes one file of the working tree, refusing anything that resolves outside it
/// (e.g. through a symlinked folder). A missing file is not an error.
pub(crate) fn remove_workdir_file(workdir: &Path, rel: &str) -> GitResult<()> {
    let abs = workdir.join(rel);
    let Ok(meta) = abs.symlink_metadata() else { return Ok(()) };
    if meta.is_dir() {
        return Err(git_err(format!("'{}' is a folder: discard its files individually", rel)));
    }
    let root = std::fs::canonicalize(workdir)?;
    let parent = abs.parent().map(std::fs::canonicalize).transpose()?.unwrap_or_else(|| root.clone());
    if !parent.starts_with(&root) {
        return Err(git_err(format!("'{}' resolves outside the repository and was not deleted", rel)));
    }
    std::fs::remove_file(&abs)?;
    Ok(())
}

pub(crate) fn line_selected(selection: &LineSelection, line: &git2::DiffLine<'_>) -> bool {
    let in_ranges = |ranges: &[(usize, usize)], n: Option<u32>| {
        n.map(|n| ranges.iter().any(|(a, b)| (*a..=*b).contains(&(n as usize))))
            .unwrap_or(false)
    };
    match line.origin() {
        '+' => in_ranges(&selection.added, line.new_lineno()),
        '-' => in_ranges(&selection.removed, line.old_lineno()),
        _ => false,
    }
}

pub(crate) fn missing_hunk_error(e: GitError, hunk_idx: usize, kind: &str, path: &str) -> GitError {
    match e {
        GitError::Git(m) if m.contains("no changed lines") => git_err(format!(
            "Hunk {} does not exist in the {} changes of '{}'",
            hunk_idx, kind, path
        )),
        other => other,
    }
}

enum UndoAction {
    None,
    CheckoutBranch(String),
    CheckoutDetached(Oid),
    Reset(Oid, git2::ResetType),
    /// Moves the branch back and checks the files out (local changes kept): undoes a rebase.
    Restore(Oid),
}

/// The tip before a finished `git rebase`. Its HEAD reflog entry ("rebase (finish): returning
/// to refs/heads/x") has the same old and new id; the branch's own entry ("rebase (finish):
/// refs/heads/x onto …") or, on a detached HEAD, ORIG_HEAD holds the tip before it.
fn tip_before_rebase(repo: &Repository, head_message: &str, head: Oid) -> Option<Oid> {
    let target = head_message.split("(finish): returning to ").nth(1)?.trim();
    if !target.starts_with("refs/heads/") {
        return repo.refname_to_id("ORIG_HEAD").ok();
    }
    let log = repo.reflog(target).ok()?;
    let entry = log.get(0)?;
    (entry.message().unwrap_or("").contains("(finish)") && entry.id_new() == head).then(|| entry.id_old())
}

/// The HEAD-reflog undo, with whether its checkout would hit local changes.
fn undo_plan(repo: &Repository) -> GitResult<(UndoPlan, UndoAction)> {
    let (mut plan, action) = head_undo_plan(repo)?;
    if plan.can_undo {
        let target = match &action {
            UndoAction::CheckoutBranch(b) => repo.find_branch(b, BranchType::Local).ok().and_then(|b| b.get().target()),
            UndoAction::CheckoutDetached(oid) | UndoAction::Restore(oid) => Some(*oid),
            _ => None,
        };
        plan.requires_stash = target.is_some_and(|t| super::undo_ops::checkout_would_conflict(repo, t));
    }
    Ok((plan, action))
}

fn head_undo_plan(repo: &Repository) -> GitResult<(UndoPlan, UndoAction)> {
    let refuse = |operation: &str, why: String| {
        Ok((
            UndoPlan {
                can_undo: false,
                action: "none".to_string(),
                kind: "head".to_string(),
                description: why,
                operation: operation.to_string(),
                target_sha: None,
                requires_stash: false,
            },
            UndoAction::None,
        ))
    };
    if let Err(e) = ensure_clean_state(repo, "undo") {
        return refuse("", e.to_string());
    }
    let reflog = repo.reflog("HEAD")?;
    let Some(entry) = reflog.get(0) else { return refuse("", "Nothing to undo".to_string()) };
    let message = entry.message().unwrap_or("").to_string();
    let recorded = entry.id_new();
    let before_rebase = tip_before_rebase(repo, &message, recorded).filter(|tip| *tip != recorded);
    let prev = before_rebase.unwrap_or(entry.id_old());
    drop(reflog);

    let head = repo.head().ok().and_then(|h| h.target());
    if head != Some(recorded) {
        return refuse(
            &message,
            "Cannot undo: HEAD has moved since the last recorded operation (changed outside Gitsu?)".to_string(),
        );
    }
    if prev.is_zero() {
        return refuse(&message, "Nothing to undo: this is the first commit of the branch".to_string());
    }
    let plan = |action: &str, description: String| UndoPlan {
        can_undo: true,
        action: action.to_string(),
        kind: "head".to_string(),
        description,
        operation: message.clone(),
        target_sha: Some(prev.to_string()),
        requires_stash: false,
    };

    if let Some(rest) = message.strip_prefix("checkout: moving from ") {
        let from = rest.split(" to ").next().unwrap_or("").trim();
        if !from.is_empty() && repo.find_branch(from, BranchType::Local).is_ok() {
            let p = plan("checkout", format!("Switch back to “{}”", from));
            return Ok((p, UndoAction::CheckoutBranch(from.to_string())));
        }
        let p = plan("checkout", format!("Return to {} (detached HEAD)", commit_label(repo, prev)));
        return Ok((p, UndoAction::CheckoutDetached(prev)));
    }

    // `git reset --hard HEAD` (Discard all, a terminal reset) records an entry that moved nothing.
    if prev == recorded {
        return refuse(&message, "Nothing to undo: the last operation did not move HEAD".to_string());
    }

    // Moving the branch back drops `recorded` from it unless `prev` still contains it.
    let drops_commits = !(prev == recorded || repo.graph_descendant_of(prev, recorded).unwrap_or(false));
    if drops_commits {
        if let Some(remote_ref) = published_in(repo, recorded, head_upstream(repo).as_deref()) {
            return refuse(
                &message,
                format!(
                    "Cannot undo “{}”: {} is already pushed ({}). Undoing would rewrite published history; revert the commit instead.",
                    message.lines().next().unwrap_or(""),
                    short_sha(recorded),
                    remote_ref
                ),
            );
        }
    }
    let branch = current_branch(repo).map(|(_, b)| format!("“{}”", b)).unwrap_or_else(|_| "HEAD".to_string());
    if before_rebase.is_some() {
        let p = plan(
            "rebase",
            format!(
                "Undo the rebase: move {} back to {} and check its files out; local changes are kept",
                branch,
                commit_label(repo, prev)
            ),
        );
        return Ok((p, UndoAction::Restore(prev)));
    }
    let is_commit = message.starts_with("commit:") || message.starts_with("commit (");
    if is_commit {
        let p = plan(
            "reset-soft",
            format!(
                "Undo commit {} · move {} back to {}; its changes stay staged",
                commit_label(repo, recorded),
                branch,
                short_sha(prev)
            ),
        );
        return Ok((p, UndoAction::Reset(prev, git2::ResetType::Soft)));
    }
    // The raw reflog line ("merge topic: Fast-forward") is Git jargon: name the operation instead.
    let first = message.lines().next().unwrap_or("");
    let verb = if first.starts_with("reset:") {
        "Undo the reset".to_string()
    } else if let Some(rest) = first.strip_prefix("merge ") {
        format!("Undo the merge of “{}”", rest.split(':').next().unwrap_or(rest).trim())
    } else if first.starts_with("pull") {
        "Undo the pull".to_string()
    } else if first.starts_with("cherry-pick") {
        "Undo the cherry-pick".to_string()
    } else if first.starts_with("revert") {
        "Undo the revert".to_string()
    } else {
        "Undo the last operation".to_string()
    };
    let p = plan(
        "reset-mixed",
        format!(
            "{}: move {} back to {}; file changes stay in the working tree (unstaged)",
            verb,
            branch,
            short_sha(prev)
        ),
    );
    Ok((p, UndoAction::Reset(prev, git2::ResetType::Mixed)))
}

/// Moves HEAD (and its branch) to `oid` with its files checked out; refuses, changing nothing,
/// when that would overwrite local changes.
pub(crate) fn restore_tip(repo: &Repository, oid: Oid, op: &str) -> GitResult<()> {
    let commit = repo.find_commit(oid)?;
    safe_checkout(repo, commit.as_object(), op)?;
    repo.reset(commit.as_object(), git2::ResetType::Mixed, None)?;
    Ok(())
}

/// Shorthand (`origin/main`) of the upstream of the checked-out branch, if it has one.
pub(crate) fn head_upstream(repo: &Repository) -> Option<String> {
    let head = repo.head().ok().filter(|h| h.is_branch())?;
    let upstream = git2::Branch::wrap(head).upstream().ok()?;
    upstream.name().ok().flatten().map(str::to_string)
}

/// First remote-tracking ref containing `commit`, if any. `prefer` (the current branch's
/// upstream) is checked first so a force-push warning names the ref a push would overwrite
/// rather than whichever remote branch happens to sort first.
pub(crate) fn published_in(repo: &Repository, commit: Oid, prefer: Option<&str>) -> Option<String> {
    let contains = |tip: Oid| tip == commit || repo.graph_descendant_of(tip, commit).unwrap_or(false);
    if let Some(name) = prefer {
        if let Some(tip) = repo.find_reference(&format!("refs/remotes/{}", name)).ok().and_then(|r| r.target()) {
            if contains(tip) {
                return Some(name.to_string());
            }
        }
    }
    let refs = repo.references_glob("refs/remotes/*").ok()?;
    for r in refs.flatten() {
        let Some(tip) = r.target() else { continue };
        if contains(tip) {
            return r.shorthand().map(str::to_string);
        }
    }
    None
}

pub(crate) fn commit_info(commit: &git2::Commit<'_>, refs: Vec<RefInfo>) -> CommitInfo {
    let author = commit.author();
    CommitInfo {
        sha: commit.id().to_string(),
        parents: commit.parent_ids().map(|p| p.to_string()).collect(),
        author: author.name().unwrap_or("Unknown").to_string(),
        author_email: author.email().unwrap_or("").to_string(),
        date: commit.time().seconds().max(0) as u64,
        message: commit.message().unwrap_or("").to_string(),
        message_short: commit.summary().unwrap_or("").to_string(),
        refs,
    }
}

impl GitEngine {
    pub fn open_repo(path: &str) -> GitResult<Self> {
        let repo = Repository::open(path)
            .map_err(|e| GitError::Git(format!("Cannot open repo at '{}': {}", path, e.message())))?;
        Ok(GitEngine { repo })
    }

    /// The message Git prepared for the pending merge, cherry-pick or revert commit, so the
    /// composer can prefill it once the resolver closes.
    pub fn prepared_commit_message(&self) -> Option<String> {
        stored_merge_msg(&self.repo)
    }

    pub fn list_branches(&self) -> GitResult<Vec<BranchInfo>> {
        let mut result = Vec::new();
        let branches = self.repo.branches(None)?;

        for item in branches {
            let (branch, kind) = item?;
            let name = match branch.name() {
                Ok(Some(n)) => n.to_string(),
                _ => continue,
            };
            // Symbolic remote refs like origin/HEAD are not real branches.
            if kind == BranchType::Remote && name.ends_with("/HEAD") {
                continue;
            }
            let is_local = kind == BranchType::Local;
            let target_sha = branch
                .get()
                .resolve()
                .ok()
                .and_then(|r| r.target())
                .map(|o| o.to_string())
                .unwrap_or_default();
            let is_head = is_local && branch.is_head();
            let (upstream, ahead, behind) = if is_local { self.upstream_info(&branch) } else { (None, None, None) };
            result.push(BranchInfo { name, is_local, is_head, target_sha, upstream, ahead, behind });
        }

        Ok(result)
    }

    /// Upstream short name and ahead/behind counts of a local branch. The name is reported
    /// even when the remote branch is gone; counts need the remote-tracking ref.
    fn upstream_info(&self, branch: &git2::Branch<'_>) -> (Option<String>, Option<usize>, Option<usize>) {
        let Some(refname) = branch.get().name() else { return (None, None, None) };
        let Some(upstream_ref) = self
            .repo
            .branch_upstream_name(refname)
            .ok()
            .and_then(|b| b.as_str().map(str::to_string))
        else {
            return (None, None, None);
        };
        let short = upstream_ref
            .strip_prefix("refs/remotes/")
            .or_else(|| upstream_ref.strip_prefix("refs/heads/"))
            .unwrap_or(&upstream_ref)
            .to_string();
        let counts = match (branch.get().target(), self.repo.refname_to_id(&upstream_ref).ok()) {
            (Some(local), Some(up)) => self.repo.graph_ahead_behind(local, up).ok(),
            _ => None,
        };
        (Some(short), counts.map(|c| c.0), counts.map(|c| c.1))
    }

    pub fn list_tags(&self) -> GitResult<Vec<TagInfo>> {
        let mut result = Vec::new();

        self.repo
            .tag_foreach(|oid, name_bytes| {
                let raw = std::str::from_utf8(name_bytes).unwrap_or("");
                let name = raw.trim_start_matches("refs/tags/").to_string();
                result.push(TagInfo { name, sha: oid.to_string() });
                true
            })?;

        result.sort_by(|a, b| compare_tag_names(&a.name, &b.name));
        Ok(result)
    }

    pub fn list_stashes(&mut self) -> GitResult<Vec<StashInfo>> {
        let mut raw: Vec<(usize, String, String)> = Vec::new();
        self.repo
            .stash_foreach(|index, message, oid| {
                raw.push((index, message.to_string(), oid.to_string()));
                true
            })?;

        let mut result = Vec::new();
        for (index, message, sha) in raw {
            let parent_sha = Oid::from_str(&sha)
                .ok()
                .and_then(|oid| self.repo.find_commit(oid).ok())
                .and_then(|c| c.parent(0).ok())
                .map(|p| p.id().to_string());
            result.push(StashInfo { index, message, sha, parent_sha });
        }
        Ok(result)
    }

    pub fn walk_commits(&self, limit: usize) -> GitResult<Vec<CommitInfo>> {
        // Build SHA → refs map from all branches and tags
        let mut ref_map: std::collections::HashMap<String, Vec<RefInfo>> =
            std::collections::HashMap::new();

        if let Ok(branches) = self.repo.branches(None) {
            for (branch, branch_type) in branches.flatten() {
                if let Ok(commit) = branch.get().peel_to_commit() {
                    let name = branch.name().ok().flatten().unwrap_or("").to_string();
                    if branch_type == BranchType::Remote && name.ends_with("/HEAD") {
                        continue;
                    }
                    let kind = match branch_type {
                        BranchType::Local  => "branch",
                        BranchType::Remote => "remote",
                    };
                    ref_map.entry(commit.id().to_string()).or_default().push(RefInfo {
                        name,
                        kind: kind.to_string(),
                        is_head: branch.is_head(),
                    });
                }
            }
        }

        if let Ok(tags) = self.repo.references_glob("refs/tags/*") {
            for tag in tags.flatten() {
                if let Ok(commit) = tag.peel_to_commit() {
                    let name = tag.shorthand().unwrap_or("").to_string();
                    ref_map.entry(commit.id().to_string()).or_default().push(RefInfo {
                        name,
                        kind: "tag".to_string(),
                        is_head: false,
                    });
                }
            }
        }

        // Sort refs per commit: HEAD first, then branches, then remotes, then tags
        for refs in ref_map.values_mut() {
            refs.sort_by_key(|r| {
                if r.is_head { 0 }
                else if r.kind == "branch" { 1 }
                else if r.kind == "remote" { 2 }
                else { 3 }
            });
        }

        let mut revwalk = self.repo.revwalk()?;
        // Each push may legitimately fail (unborn HEAD, no remotes, tags on non-commits).
        let _ = revwalk.push_head();
        let _ = revwalk.push_glob("refs/heads/*");
        let _ = revwalk.push_glob("refs/remotes/*");
        let _ = revwalk.push_glob("refs/tags/*");
        revwalk.set_sorting(Sort::TIME | Sort::TOPOLOGICAL)?;

        let mut commits = Vec::with_capacity(limit.min(4096) + 1);

        // Prepend WIP pseudo-commit if repo has uncommitted changes
        let head_sha = self.repo.head().ok().and_then(|h| h.target()).map(|id| id.to_string());
        let is_dirty = {
            let mut opts = StatusOptions::new();
            opts.include_untracked(true).include_ignored(false);
            self.repo.statuses(Some(&mut opts))
                .map(|s| !s.is_empty())
                .unwrap_or(false)
        };

        if is_dirty {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            commits.push(CommitInfo {
                sha:           WIP_SHA.to_string(),
                parents:       head_sha.into_iter().collect(),
                author:        String::new(),
                author_email:  String::new(),
                date:          now,
                message:       "WIP".to_string(),
                message_short: "WIP".to_string(),
                refs:          vec![],
            });
        }

        for oid_result in revwalk.take(limit) {
            let oid = oid_result?;
            let commit = self.repo.find_commit(oid)?;
            let refs = ref_map.remove(&oid.to_string()).unwrap_or_default();
            commits.push(commit_info(&commit, refs));
        }

        Ok(commits)
    }

    /// Working-directory changes (HEAD → workdir, including staged and untracked files).
    fn wip_details(&self) -> GitResult<CommitDetailsInfo> {
        let head_tree = self.repo.head().ok().and_then(|h| h.peel_to_tree().ok());
        let mut opts = DiffOptions::new();
        opts.include_untracked(true)
            .recurse_untracked_dirs(true)
            .show_untracked_content(true)
            .ignore_submodules(true);
        let mut diff = self.repo.diff_tree_to_workdir_with_index(head_tree.as_ref(), Some(&mut opts))?;
        detect_renames(&mut diff)?;
        let parents = self
            .repo
            .head()
            .ok()
            .and_then(|h| h.target())
            .map(|o| vec![o.to_string()])
            .unwrap_or_default();
        Ok(CommitDetailsInfo {
            sha: WIP_SHA.to_string(),
            parents,
            author: String::new(),
            author_email: String::new(),
            date: 0,
            message: "WIP".to_string(),
            message_short: "WIP".to_string(),
            changed_files: changes_from_diff(&diff),
        })
    }

    pub fn get_commit_details(&self, sha: &str) -> GitResult<CommitDetailsInfo> {
        if sha == WIP_SHA {
            return self.wip_details();
        }
        let commit = resolve_commit(&self.repo, sha)?;
        let tree = commit.tree()?;
        let parent_tree = match commit.parent(0) {
            Ok(p) => Some(p.tree()?),
            Err(_) => None,
        };
        let mut diff = self.repo.diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), None)?;
        detect_renames(&mut diff)?;
        let info = commit_info(&commit, vec![]);

        Ok(CommitDetailsInfo {
            sha: info.sha,
            parents: info.parents,
            author: info.author,
            author_email: info.author_email,
            date: info.date,
            message: info.message,
            message_short: info.message_short,
            changed_files: changes_from_diff(&diff),
        })
    }

    /// Hunks of `path` in commit `sha`. For the `WIP` pseudo-commit, returns the
    /// unstaged hunks first (their indices match `stage_hunk`), then the staged ones.
    #[cfg(test)]
    pub fn get_commit_hunks(&self, sha: &str, path: &str) -> GitResult<Vec<HunkJson>> {
        self.get_commit_hunks_with(sha, path, DiffView::default())
    }

    /// `get_commit_hunks` with display options. Hunk indices only match `stage_hunk` /
    /// `unstage_hunk` with the default view.
    pub fn get_commit_hunks_with(&self, sha: &str, path: &str, view: DiffView) -> GitResult<Vec<HunkJson>> {
        if lfs::is_lfs_path(&self.repo, path) {
            return lfs::lfs_hunks(&self.repo, sha, path);
        }
        let mut opts = DiffOptions::new();
        opts.pathspec(path).disable_pathspec_match(true);
        view.apply(&mut opts);

        if sha == WIP_SHA {
            let index = self.repo.index()?;
            opts.include_untracked(true)
                .recurse_untracked_dirs(true)
                .show_untracked_content(true);
            let unstaged = self.repo.diff_index_to_workdir(Some(&index), Some(&mut opts))?;
            let mut hunks = hunks_from_diff(&unstaged, false)?;

            let head_tree = self.repo.head().ok().and_then(|h| h.peel_to_tree().ok());
            let mut staged_opts = DiffOptions::new();
            staged_opts.pathspec(path).disable_pathspec_match(true);
            view.apply(&mut staged_opts);
            let staged = self.repo.diff_tree_to_index(head_tree.as_ref(), Some(&index), Some(&mut staged_opts))?;
            hunks.extend(hunks_from_diff(&staged, true)?);
            return Ok(hunks);
        }

        let commit = resolve_commit(&self.repo, sha)?;
        let tree = commit.tree()?;
        let parent_tree = match commit.parent(0) {
            Ok(p) => Some(p.tree()?),
            Err(_) => None,
        };
        let diff = self.repo.diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), Some(&mut opts))?;
        hunks_from_diff(&diff, false)
    }

    pub fn get_status(repo_path: &str) -> GitResult<StatusInfo> {
        let repo = Repository::open(repo_path)?;
        let mut opts = StatusOptions::new();
        opts.include_untracked(true)
            .recurse_untracked_dirs(true)
            .include_ignored(false);
        let statuses = repo.statuses(Some(&mut opts))?;

        let mut staged: Vec<FileChange> = Vec::new();
        let mut unstaged: Vec<FileChange> = Vec::new();
        let mut untracked: Vec<String> = Vec::new();
        let mut conflicted: Vec<String> = Vec::new();

        for entry in statuses.iter() {
            let path = entry.path().unwrap_or("").to_string();
            let s = entry.status();

            if s.is_conflicted() {
                conflicted.push(path);
                continue;
            }

            // Untracked-only entries
            if s.is_wt_new()
                && !s.intersects(
                    Status::INDEX_NEW
                        | Status::INDEX_MODIFIED
                        | Status::INDEX_DELETED
                        | Status::INDEX_RENAMED
                        | Status::INDEX_TYPECHANGE,
                )
            {
                untracked.push(path);
                continue;
            }

            if s.intersects(
                Status::INDEX_NEW
                    | Status::INDEX_MODIFIED
                    | Status::INDEX_DELETED
                    | Status::INDEX_RENAMED
                    | Status::INDEX_TYPECHANGE,
            ) {
                let file_status = if s.is_index_new() {
                    FileStatus::Added
                } else if s.is_index_deleted() {
                    FileStatus::Deleted
                } else if s.is_index_typechange() {
                    FileStatus::Typechange
                } else {
                    FileStatus::Modified
                };
                staged.push(FileChange { path: path.clone(), status: file_status, additions: 0, deletions: 0 });
            }

            if s.intersects(Status::WT_MODIFIED | Status::WT_DELETED | Status::WT_RENAMED | Status::WT_TYPECHANGE) {
                let file_status = if s.is_wt_deleted() {
                    FileStatus::Deleted
                } else if s.is_wt_typechange() {
                    FileStatus::Typechange
                } else {
                    FileStatus::Modified
                };
                unstaged.push(FileChange { path, status: file_status, additions: 0, deletions: 0 });
            }
        }

        // libgit2 sees every materialized LFS file as modified (content vs pointer blob).
        let lfs_modified: Vec<String> = unstaged
            .iter()
            .filter(|f| f.status == FileStatus::Modified && lfs::is_lfs_path(&repo, &f.path))
            .map(|f| f.path.clone())
            .collect();
        if !lfs_modified.is_empty() {
            let changed = lfs::worktree_changed(&repo, &lfs_modified)?;
            unstaged.retain(|f| !lfs_modified.contains(&f.path) || changed.contains(&f.path));
        }
        let lfs: Vec<String> = staged
            .iter()
            .chain(unstaged.iter())
            .map(|f| &f.path)
            .chain(untracked.iter())
            .chain(conflicted.iter())
            .filter(|p| lfs::is_lfs_path(&repo, p))
            .cloned()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();

        let mode_changes = super::workfiles::mode_changes(&repo, &staged, &unstaged);
        let filemode_warning = !mode_changes.is_empty() && super::workfiles::spurious_filemode_likely(&repo);
        Ok(StatusInfo { staged, unstaged, untracked, conflicted, lfs, mode_changes, filemode_warning })
    }

    pub fn stage_file(repo_path: &str, path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let mut index = repo.index()?;
        let path = path.replace('\\', "/");
        let rel = Path::new(&path);
        let on_disk = repo.workdir().map(|w| w.join(rel).symlink_metadata().is_ok()).unwrap_or(false);
        if on_disk && lfs::filter_driver(&repo, &path).is_some() {
            // Only the CLI runs the clean filter (Git LFS stores a pointer, not the content).
            return lfs::git_add(&repo, &[path]);
        }
        if on_disk {
            index.add_path(rel)?;
        } else {
            index.remove_path(rel)?;
        }
        index.write()?;
        Ok(())
    }

    /// Puts the index entry of `path` back to its HEAD version (removes it when HEAD has
    /// no such file). Done entry by entry rather than with a reset pathspec, which would
    /// treat characters like `[` as glob patterns and touch other files.
    pub fn unstage_file(repo_path: &str, path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let rel = path.replace('\\', "/");
        if conflicted_paths(&repo)?.contains(&rel) {
            return Err(git_err(format!("'{}' has unresolved conflicts: resolve them instead", rel)));
        }
        let mut index = repo.index()?;
        let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
        match head_tree.as_ref().and_then(|t| t.get_path(Path::new(&rel)).ok()) {
            Some(entry) if entry.kind() == Some(git2::ObjectType::Tree) => {
                return Err(git_err(format!("'{}' is a folder: unstage its files individually", rel)));
            }
            Some(entry) => {
                let size = repo.find_blob(entry.id()).map(|b| b.size()).unwrap_or(0);
                index.add(&index_entry(&rel, entry.filemode() as u32, entry.id(), size))?;
            }
            None => index.remove_path(Path::new(&rel))?,
        }
        index.write()?;
        Ok(())
    }

    /// Stages several files with one index write (Git LFS / filtered files through one `git add`).
    pub fn stage_files(repo_path: &str, paths: &[String]) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let workdir = repo.workdir().map(Path::to_path_buf);
        let mut index = repo.index()?;
        let mut filtered = Vec::new();
        for p in paths {
            let rel = p.replace('\\', "/");
            let on_disk = workdir.as_ref().is_some_and(|w| w.join(&rel).symlink_metadata().is_ok());
            if on_disk && lfs::filter_driver(&repo, &rel).is_some() {
                filtered.push(rel);
            } else if on_disk {
                index.add_path(Path::new(&rel))?;
            } else {
                index.remove_path(Path::new(&rel))?;
            }
        }
        index.write()?;
        if !filtered.is_empty() {
            lfs::git_add(&repo, &filtered)?;
        }
        Ok(())
    }

    /// Puts several index entries back to HEAD with one index write (see `unstage_file`).
    pub fn unstage_files(repo_path: &str, paths: &[String]) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let conflicted = conflicted_paths(&repo)?;
        let rels: Vec<String> = paths.iter().map(|p| p.replace('\\', "/")).collect();
        if let Some(p) = rels.iter().find(|p| conflicted.contains(p)) {
            return Err(git_err(format!("'{}' has unresolved conflicts: resolve them instead", p)));
        }
        let mut index = repo.index()?;
        let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
        for rel in &rels {
            match head_tree.as_ref().and_then(|t| t.get_path(Path::new(rel)).ok()) {
                Some(entry) if entry.kind() == Some(git2::ObjectType::Tree) => {
                    return Err(git_err(format!("'{}' is a folder: unstage its files individually", rel)));
                }
                Some(entry) => {
                    let size = repo.find_blob(entry.id()).map(|b| b.size()).unwrap_or(0);
                    index.add(&index_entry(rel, entry.filemode() as u32, entry.id(), size))?;
                }
                None => index.remove_path(Path::new(rel))?,
            }
        }
        index.write()?;
        Ok(())
    }

    /// `discard_changes` for several files in one command. Every path is checked first, so a
    /// refused one (conflicted, a folder) leaves all the files untouched.
    pub fn discard_files(repo_path: &str, paths: &[String], include_staged: bool) -> GitResult<()> {
        super::undo_ops::track_discard(repo_path, paths, || Self::discard_files_untracked(repo_path, paths, include_staged))
    }

    fn discard_files_untracked(repo_path: &str, paths: &[String], include_staged: bool) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let workdir = repo
            .workdir()
            .ok_or_else(|| git_err("Bare repositories have no working tree"))?
            .to_path_buf();
        let conflicted = conflicted_paths(&repo)?;
        let mut rels = Vec::with_capacity(paths.len());
        for p in paths {
            let rel = validate_workdir_path(p)?;
            if conflicted.contains(&rel) {
                return Err(git_err(format!("'{}' has unresolved conflicts: resolve it (ours / theirs) instead of discarding", rel)));
            }
            if workdir.join(&rel).symlink_metadata().map(|m| m.is_dir()).unwrap_or(false) {
                return Err(git_err(format!("'{}' is a folder: discard its files individually", rel)));
            }
            rels.push(rel);
        }
        let mut index = repo.index()?;
        let head_tree = if include_staged { repo.head().ok().and_then(|h| h.peel_to_tree().ok()) } else { None };
        let mut checkout = Vec::new();
        let mut remove = Vec::new();
        let mut index_changed = false;
        for rel in &rels {
            let in_index = index.get_path(Path::new(rel), 0).is_some();
            let status = repo.status_file(Path::new(rel)).unwrap_or(Status::CURRENT);
            let ignored_only = status.contains(Status::IGNORED) && !in_index;
            if include_staged {
                match head_tree.as_ref().and_then(|t| t.get_path(Path::new(rel)).ok()) {
                    Some(entry) => {
                        let size = repo.find_blob(entry.id()).map(|b| b.size()).unwrap_or(0);
                        index.add(&index_entry(rel, entry.filemode() as u32, entry.id(), size))?;
                        index_changed = true;
                        checkout.push(rel.clone());
                    }
                    None if ignored_only => {}
                    None => {
                        if in_index {
                            index.remove_path(Path::new(rel))?;
                            index_changed = true;
                        }
                        remove.push(rel.clone());
                    }
                }
            } else if in_index {
                checkout.push(rel.clone());
            } else if !ignored_only && status.is_wt_new() {
                remove.push(rel.clone());
            }
        }
        if index_changed {
            index.write()?;
        }
        if !checkout.is_empty() {
            let mut co = git2::build::CheckoutBuilder::new();
            co.force();
            if !include_staged {
                co.update_index(false);
            }
            for rel in &checkout {
                co.path(literal_pathspec(rel));
            }
            repo.checkout_index(Some(&mut index), Some(&mut co))?;
        }
        for rel in &remove {
            remove_workdir_file(&workdir, rel)?;
        }
        Ok(())
    }

    pub fn stage_all(repo_path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let workdir = repo.workdir().map(Path::to_path_buf);
        let mut index = repo.index()?;
        // Files with a filter driver (Git LFS…) are left to `git add`, which runs the filter.
        let filtered: RefCell<Vec<String>> = RefCell::new(Vec::new());
        let mut skip_filtered = |path: &Path, _: &[u8]| -> i32 {
            let rel = path.to_string_lossy().replace('\\', "/");
            let on_disk = workdir.as_ref().is_some_and(|w| w.join(&rel).symlink_metadata().is_ok());
            if on_disk && lfs::filter_driver(&repo, &rel).is_some() {
                let mut list = filtered.borrow_mut();
                if !list.contains(&rel) {
                    list.push(rel);
                }
                1
            } else {
                0
            }
        };
        index.add_all(["*"].iter(), git2::IndexAddOption::DEFAULT, Some(&mut skip_filtered))?;
        // add_all ignores files deleted from the workdir; update_all records them.
        index.update_all(["*"].iter(), Some(&mut skip_filtered))?;
        index.write()?;
        let filtered = filtered.into_inner();
        if !filtered.is_empty() {
            lfs::git_add(&repo, &filtered)?;
        }
        Ok(())
    }

    pub fn unstage_all(repo_path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        match repo.head().and_then(|h| h.peel_to_commit()) {
            Ok(head) => repo.reset_default(Some(head.as_object()), std::iter::empty::<&str>())?,
            Err(_) => {
                let mut index = repo.index()?;
                index.clear()?;
                index.write()?;
            }
        }
        Ok(())
    }

    /// Discards the unstaged changes of one file: tracked files go back to their index
    /// version, an untracked file is deleted. With `include_staged`, the file goes back to
    /// HEAD in both the index and the working tree (a file absent from HEAD is removed from
    /// both). Ignored files, folders and paths outside the working tree are refused.
    pub fn discard_changes(repo_path: &str, path: &str, include_staged: bool) -> GitResult<()> {
        super::undo_ops::track_discard(repo_path, &[path.to_string()], || Self::discard_changes_untracked(repo_path, path, include_staged))
    }

    fn discard_changes_untracked(repo_path: &str, path: &str, include_staged: bool) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let workdir = repo
            .workdir()
            .ok_or_else(|| git_err("Bare repositories have no working tree"))?
            .to_path_buf();
        let rel = validate_workdir_path(path)?;
        if conflicted_paths(&repo)?.contains(&rel) {
            return Err(git_err(format!(
                "'{}' has unresolved conflicts: resolve it (ours / theirs) instead of discarding",
                rel
            )));
        }
        let abs = workdir.join(&rel);
        if abs.symlink_metadata().map(|m| m.is_dir()).unwrap_or(false) {
            return Err(git_err(format!("'{}' is a folder: discard its files individually", rel)));
        }
        let mut index = repo.index()?;
        let in_index = index.get_path(Path::new(&rel), 0).is_some();
        let status = repo.status_file(Path::new(&rel)).unwrap_or(Status::CURRENT);
        let ignored_only = status.contains(Status::IGNORED) && !in_index;

        if include_staged {
            let head_entry = repo
                .head()
                .ok()
                .and_then(|h| h.peel_to_tree().ok())
                .and_then(|t| t.get_path(Path::new(&rel)).ok());
            match head_entry {
                Some(entry) => {
                    let size = repo.find_blob(entry.id()).map(|b| b.size()).unwrap_or(0);
                    index.add(&index_entry(&rel, entry.filemode() as u32, entry.id(), size))?;
                    index.write()?;
                    // Written from the index so smudge/CRLF filters and the file mode apply.
                    let mut co = git2::build::CheckoutBuilder::new();
                    co.force().path(literal_pathspec(&rel));
                    repo.checkout_index(Some(&mut index), Some(&mut co))?;
                }
                None => {
                    if ignored_only {
                        return Err(git_err(format!("'{}' is ignored by Git and was not deleted", rel)));
                    }
                    if in_index {
                        index.remove_path(Path::new(&rel))?;
                        index.write()?;
                    }
                    remove_workdir_file(&workdir, &rel)?;
                }
            }
            return Ok(());
        }

        if in_index {
            let mut co = git2::build::CheckoutBuilder::new();
            co.force().path(literal_pathspec(&rel)).update_index(false);
            repo.checkout_index(None, Some(&mut co))?;
        } else if ignored_only {
            return Err(git_err(format!("'{}' is ignored by Git and was not deleted", rel)));
        } else if status.is_wt_new() {
            remove_workdir_file(&workdir, &rel)?;
        }
        Ok(())
    }

    /// Stages hunk `hunk_idx` of the unstaged (index → workdir) diff of `path`.
    /// Indices match the unstaged hunks returned by `get_commit_hunks("WIP", path)`.
    pub fn stage_hunk(repo_path: &str, path: &str, hunk_idx: usize) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        partial_index_update(&repo, path, IndexEdit::Stage, |h, _| h == hunk_idx)
            .map_err(|e| missing_hunk_error(e, hunk_idx, "unstaged", path))
    }

    /// Unstages hunk `hunk_idx` of the staged (HEAD → index) diff of `path`.
    /// Indices match the staged hunks (`staged: true`, in order) of `get_commit_hunks("WIP", path)`.
    pub fn unstage_hunk(repo_path: &str, path: &str, hunk_idx: usize) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        partial_index_update(&repo, path, IndexEdit::Unstage, |h, _| h == hunk_idx)
            .map_err(|e| missing_hunk_error(e, hunk_idx, "staged", path))
    }

    /// Stages selected lines of the unstaged diff of `path`: `added` ranges are line numbers
    /// in the working-tree file, `removed` ranges line numbers in the index file (1-based, inclusive).
    pub fn stage_lines(repo_path: &str, path: &str, selection: &LineSelection) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        partial_index_update(&repo, path, IndexEdit::Stage, |_, line| line_selected(selection, line))
    }

    /// Unstages selected lines of the staged diff of `path`: `added` ranges are line numbers
    /// in the index file, `removed` ranges line numbers in the HEAD file (1-based, inclusive).
    pub fn unstage_lines(repo_path: &str, path: &str, selection: &LineSelection) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        partial_index_update(&repo, path, IndexEdit::Unstage, |_, line| line_selected(selection, line))
    }

    /// Commits the index (or amends HEAD), running the commit hooks like `git commit -m`;
    /// `skip_hooks` is `--no-verify` (pre-commit and commit-msg are skipped). A message no
    /// hook rewrote is committed byte for byte.
    pub fn create_commit(
        repo_path: &str,
        message: &str,
        amend: bool,
        sign: bool,
        skip_hooks: bool,
    ) -> GitResult<String> {
        Self::create_commit_as(repo_path, message, amend, sign, skip_hooks, None)
    }

    /// `create_commit` with another author for a new commit (the committer stays the user).
    pub fn create_commit_as(
        repo_path: &str,
        message: &str,
        amend: bool,
        sign: bool,
        skip_hooks: bool,
        author: Option<&git2::Signature<'_>>,
    ) -> GitResult<String> {
        let repo = Repository::open(repo_path)?;
        if message.trim().is_empty() {
            return Err(git_err("Commit message cannot be empty"));
        }
        if bisect_in_progress(&repo) {
            return Err(git_err("Cannot commit: a bisect is in progress. Finish or abort it first."));
        }
        if repo.index()?.has_conflicts() {
            let paths = conflicted_paths(&repo)?;
            return Err(git_err(format!(
                "Cannot commit: unresolved conflicts in {}. Resolve them first.",
                list_paths(&paths)
            )));
        }

        match repo.state() {
            RepositoryState::Merge
            | RepositoryState::CherryPick
            | RepositoryState::CherryPickSequence
            | RepositoryState::Revert
            | RepositoryState::RevertSequence => {
                if amend {
                    return Err(git_err("Cannot amend while a merge, cherry-pick or revert is in progress"));
                }
                return finish_in_progress(&repo, Some(message), sign, !skip_hooks);
            }
            RepositoryState::Rebase | RepositoryState::RebaseInteractive | RepositoryState::RebaseMerge
                if !super::rebase::stopped_for_edit(&repo) =>
            {
                return Err(git_err("A rebase is in progress. Resolve conflicts and continue the rebase instead of committing."));
            }
            _ => {}
        }

        let verify = !skip_hooks;
        let mut index = repo.index()?;
        let parent_commit = repo.head().ok().and_then(|h| h.peel_to_commit().ok());
        if amend && parent_commit.is_none() {
            return Err(git_err("Nothing to amend: the repository has no commits yet"));
        }
        let nothing_staged = |tree: Oid| !amend && parent_commit.as_ref().is_some_and(|p| p.tree_id() == tree);
        if nothing_staged(index.write_tree()?) {
            return Err(git_err("Nothing to commit: no staged changes"));
        }
        let sig = signature(&repo)?;

        if verify {
            hooks::run_pre(&repo, "pre-commit", &[], None)?;
            // Hooks such as lint-staged restage files.
            index.read(true)?;
        }
        let tree = repo.find_tree(index.write_tree()?)?;
        if nothing_staged(tree.id()) {
            return Err(git_err("Nothing to commit: no staged changes are left after the pre-commit hook"));
        }
        // The message always comes from the composer: `git commit [--amend] -m` passes `message`.
        let message = run_message_hooks(&repo, message, &["message"], verify)?;
        let message = message.as_str();

        let oid = match parent_commit.as_ref().filter(|_| amend) {
            Some(head) if sign_enabled(&repo, sign) => {
                let parents: Vec<git2::Commit<'_>> = head.parents().collect();
                let parent_refs: Vec<&git2::Commit<'_>> = parents.iter().collect();
                let oid = create_signed_commit(&repo, &head.author(), &sig, message, &tree, &parent_refs)?;
                let summary = message.lines().next().unwrap_or("");
                update_head(&repo, oid, &format!("commit (amend): {}", summary))?;
                oid
            }
            // Author is kept (None); only the committer is refreshed.
            Some(head) => head.amend(Some("HEAD"), None, Some(&sig), None, Some(message), Some(&tree))?,
            None => {
                let parents: Vec<&git2::Commit<'_>> = parent_commit.iter().collect();
                commit_on_head(&repo, author.unwrap_or(&sig), &sig, message, &tree, &parents, sign)?
            }
        };

        // Like `git commit`: the message prepared by a squash merge is used up.
        let _ = std::fs::remove_file(repo.path().join("SQUASH_MSG"));
        hooks::run_post(&repo, "post-commit", &[], None);
        if let Some(old) = parent_commit.as_ref().filter(|_| amend) {
            hooks::run_post(&repo, "post-rewrite", &["amend"], Some(&format!("{} {}\n", old.id(), oid)));
        }
        Ok(oid.to_string())
    }

    // ── Task 6: Branch CRUD + checkout ──────────────────────────────────────

    pub fn create_branch(
        repo_path: &str,
        name: &str,
        from_sha: Option<&str>,
    ) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let commit = match from_sha {
            Some(rev) => resolve_commit(&repo, rev)?,
            None => repo
                .head()
                .and_then(|h| h.peel_to_commit())
                .map_err(|_| git_err("Cannot create a branch: the repository has no commits yet"))?,
        };
        repo.branch(name, &commit, false).map_err(|e| {
            if e.code() == ErrorCode::Exists {
                git_err(format!("A branch named '{}' already exists", name))
            } else {
                e.into()
            }
        })?;
        Ok(())
    }

    /// Deletes a local branch. Without `force`, refuses when its commits are not
    /// reachable from HEAD (or from its upstream), like `git branch -d`.
    pub fn delete_branch(repo_path: &str, name: &str, force: bool) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let mut branch = repo
            .find_branch(name, BranchType::Local)
            .map_err(|_| git_err(format!("Branch '{}' not found", name)))?;
        if branch.is_head() {
            return Err(git_err(format!(
                "Cannot delete branch '{}': it is currently checked out. Switch to another branch first.",
                name
            )));
        }
        if let Some(path) = super::branches::worktree_holding(&repo, &format!("refs/heads/{}", name)) {
            return Err(git_err(format!(
                "Cannot delete branch '{}': it is checked out in the worktree at {}. Remove that worktree (Worktrees in the sidebar) or switch it to another branch first.",
                name, path
            )));
        }
        if !force && !branch_merged(&repo, &branch) {
            return Err(git_err(format!(
                "Branch '{}' is not fully merged. Use force delete to discard its commits.",
                name
            )));
        }
        let snapshot = super::undo_ops::snapshot_branch(&repo, name)?;
        branch.delete()?;
        super::undo_ops::record_branch_delete(repo_path, snapshot);
        Ok(())
    }

    pub fn rename_branch(repo_path: &str, old_name: &str, new_name: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let mut branch = repo.find_branch(old_name, BranchType::Local)?;
        branch.rename(new_name, false)?;
        Ok(())
    }

    fn checkout_local_branch(repo: &Repository, refname: &str) -> GitResult<()> {
        let commit = repo.find_reference(refname)?.peel_to_commit()?;
        safe_checkout(repo, commit.as_object(), "checkout")?;
        repo.set_head(refname)?;
        Ok(())
    }

    /// Checks out a local branch, a remote branch (via a local tracking branch) or any
    /// revision (detached), then runs post-checkout like `git checkout`.
    pub fn checkout(repo_path: &str, ref_name: &str) -> GitResult<()> {
        let before = head_oid_hex(&Repository::open(repo_path)?);
        Self::checkout_ref(repo_path, ref_name)?;
        let repo = Repository::open(repo_path)?;
        hooks::run_post(&repo, "post-checkout", &[&before, &head_oid_hex(&repo), "1"], None);
        Ok(())
    }

    /// Checkout blocked by local changes: stashes them (untracked files included), checks
    /// `ref_name` out and, with `bring_changes`, pops them onto it. A failed checkout pops
    /// the stash back, so the tree is as before. Returns a warning when the changes stay
    /// stashed (pop conflicts on the new branch).
    pub fn checkout_with_stash(repo_path: &str, ref_name: &str, bring_changes: bool) -> GitResult<Option<String>> {
        let name = ref_name.strip_prefix("refs/heads/").unwrap_or(ref_name);
        Self::stash_create(repo_path, Some(&format!("Before checking out {}", name)), true, false)?;
        if let Err(e) = Self::checkout(repo_path, ref_name) {
            return Err(match Self::stash_pop(repo_path, 0) {
                Ok(()) => e,
                Err(pop) => git_err(format!("{} Your changes are kept in stash@{{0}} ({}).", e, pop)),
            });
        }
        if !bring_changes {
            return Ok(None);
        }
        Ok(Self::stash_pop(repo_path, 0).err().map(|e| e.to_string()))
    }

    /// What `git clone` does once the files are checked out: post-checkout with a null
    /// previous HEAD.
    pub fn after_clone(repo_path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        if repo.workdir().is_some() {
            hooks::run_post(&repo, "post-checkout", &[hooks::zero_oid(), &head_oid_hex(&repo), "1"], None);
        }
        Ok(())
    }

    fn checkout_ref(repo_path: &str, ref_name: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        // Switching branches mid-operation would make "continue" commit onto the wrong
        // branch, and a leftover MERGE_HEAD would turn the next commit into a merge.
        ensure_clean_state(&repo, "checkout")?;
        if repo.index()?.has_conflicts() {
            return Err(git_err("Cannot checkout: resolve the current conflicts first"));
        }
        let name = ref_name.strip_prefix("refs/heads/").unwrap_or(ref_name);

        if repo.find_branch(name, BranchType::Local).is_ok() {
            return Self::checkout_local_branch(&repo, &format!("refs/heads/{}", name));
        }

        let remote_short = name.strip_prefix("refs/remotes/").unwrap_or(name);
        if let Ok(remote_branch) = repo.find_branch(remote_short, BranchType::Remote) {
            let full = remote_branch
                .get()
                .name()
                .ok_or_else(|| git_err("Invalid remote branch name"))?
                .to_string();
            let remote_name = repo
                .branch_remote_name(&full)
                .ok()
                .and_then(|b| b.as_str().map(str::to_string))
                .ok_or_else(|| git_err(format!("Cannot determine the remote of '{}'", remote_short)))?;
            let local_name = full
                .strip_prefix(&format!("refs/remotes/{}/", remote_name))
                .unwrap_or(remote_short)
                .to_string();
            let local_ref = format!("refs/heads/{}", local_name);

            if repo.find_reference(&local_ref).is_err() {
                let commit = remote_branch.get().peel_to_commit()?;
                safe_checkout(&repo, commit.as_object(), "checkout")?;
                let mut local = repo.branch(&local_name, &commit, false)?;
                local.set_upstream(Some(remote_short))?;
                repo.set_head(&local_ref)?;
                return Ok(());
            }
            return Self::checkout_local_branch(&repo, &local_ref);
        }

        let (object, reference) = repo
            .revparse_ext(ref_name)
            .map_err(|_| git_err(format!("Unknown branch or revision '{}'", ref_name)))?;
        let commit = object.peel_to_commit()?;
        safe_checkout(&repo, commit.as_object(), "checkout")?;
        match reference {
            Some(r) if r.is_branch() => repo.set_head(r.name().unwrap_or("HEAD"))?,
            _ => repo.set_head_detached(commit.id())?,
        }
        Ok(())
    }

    // ── Task 7: Merge + Rebase ───────────────────────────────────────────────

    pub(crate) fn collect_conflicts(repo: &Repository) -> GitResult<Vec<ConflictFile>> {
        Ok(conflicted_paths(repo)?
            .into_iter()
            .map(|path| ConflictFile { path, ours: String::new(), theirs: String::new(), base: None })
            .collect())
    }

    /// Merges `from_branch` into HEAD like `git merge`; `skip_hooks` is `--no-verify`.
    pub fn merge(
        repo_path: &str,
        from_branch: &str,
        commit_message: Option<&str>,
        skip_hooks: bool,
    ) -> GitResult<MergeResult> {
        let repo = Repository::open(repo_path)?;
        ensure_clean_state(&repo, "merge")?;
        let their_ref = find_branch_ref(&repo, from_branch)?;
        let their_commit = their_ref.peel_to_commit()?;
        let annotated = repo.reference_to_annotated_commit(&their_ref)?;
        let (analysis, _) = repo.merge_analysis(&[&annotated])?;

        if analysis.is_up_to_date() {
            return Ok(MergeResult { success: true, conflicts: vec![], message: "Already up to date.".to_string() });
        }

        if analysis.is_unborn() || analysis.is_fast_forward() {
            let head_ref = current_branch(&repo).ok().map(|(full, _)| full);
            fast_forward(
                &repo,
                head_ref.as_deref(),
                their_commit.id(),
                "merge",
                &format!("merge {}: Fast-forward", from_branch),
            )?;
            run_post_merge(&repo);
            return Ok(MergeResult { success: true, conflicts: vec![], message: "Fast-forward".to_string() });
        }

        let head_commit = repo.head()?.peel_to_commit()?;
        let base_tree = repo
            .merge_base(head_commit.id(), their_commit.id())
            .ok()
            .and_then(|b| repo.find_commit(b).ok())
            .and_then(|c| c.tree().ok());
        ensure_safe_to_integrate(&repo, base_tree.as_ref(), &their_commit.tree()?, "merge")?;

        repo.merge(&[&annotated], None, None)?;

        let paths = conflicted_paths(&repo)?;
        if !paths.is_empty() {
            return Ok(MergeResult {
                success: false,
                conflicts: Self::collect_conflicts(&repo)?,
                message: conflict_summary("Merge", &paths),
            });
        }

        let msg = commit_message
            .map(str::to_string)
            .or_else(|| stored_merge_msg(&repo))
            .unwrap_or_else(|| format!("Merge branch '{}'", from_branch));
        commit_clean_merge(&repo, &[&head_commit, &their_commit], &msg, !skip_hooks)?;
        run_post_merge(&repo);

        Ok(MergeResult { success: true, conflicts: vec![], message: String::new() })
    }

    /// `git merge --squash`: the combined changes of `from_branch` are staged (conflicts left
    /// in the index), no MERGE_HEAD is written, SQUASH_MSG holds the prepared message and the
    /// user commits. post-merge runs with `1` when nothing conflicts, as Git does.
    pub fn merge_squash(repo_path: &str, from_branch: &str) -> GitResult<SquashResult> {
        let repo = Repository::open(repo_path)?;
        ensure_clean_state(&repo, "squash merge")?;
        let head_commit = repo
            .head()
            .and_then(|h| h.peel_to_commit())
            .map_err(|_| git_err("Cannot squash merge into a branch without commits"))?;
        let their_ref = find_branch_ref(&repo, from_branch)?;
        let their_commit = their_ref.peel_to_commit()?;
        if their_commit.id() == head_commit.id() || repo.graph_descendant_of(head_commit.id(), their_commit.id()).unwrap_or(false) {
            return Ok(SquashResult { message: String::new(), commits: 0, conflicts: Vec::new(), up_to_date: true });
        }
        let base_tree = repo
            .merge_base(head_commit.id(), their_commit.id())
            .ok()
            .and_then(|b| repo.find_commit(b).ok())
            .and_then(|c| c.tree().ok());
        ensure_safe_to_integrate(&repo, base_tree.as_ref(), &their_commit.tree()?, "squash merge")?;

        let mut walk = repo.revwalk()?;
        walk.push(their_commit.id())?;
        walk.hide(head_commit.id())?;
        let commits: Vec<String> = walk.flatten().map(|oid| format!("* {}", commit_label(&repo, oid))).collect();
        let message = format!("Squash commit of '{}'\n\n{}\n", from_branch, commits.join("\n"));

        let annotated = repo.reference_to_annotated_commit(&their_ref)?;
        repo.merge(&[&annotated], None, None)?;
        // A squash is ordinary staged changes: no merge in progress.
        repo.cleanup_state()?;
        std::fs::write(repo.path().join("SQUASH_MSG"), &message)?;
        let conflicts = conflicted_paths(&repo)?;
        if conflicts.is_empty() {
            hooks::run_post(&repo, "post-merge", &["1"], None);
        }
        Ok(SquashResult { message, commits: commits.len(), conflicts, up_to_date: false })
    }

    #[cfg(test)]
    pub fn rebase(repo_path: &str, onto_branch: &str) -> GitResult<RebaseResult> {
        Self::rebase_with(repo_path, onto_branch, false)
    }

    /// Rebases HEAD onto `onto_branch`; `skip_hooks` is `--no-verify` (pre-rebase is skipped).
    pub fn rebase_with(repo_path: &str, onto_branch: &str, skip_hooks: bool) -> GitResult<RebaseResult> {
        let repo = Repository::open(repo_path)?;
        ensure_clean_state(&repo, "rebase")?;
        // A branch or tag name, or any commit (a SHA picked in the graph).
        let onto_annotated = match find_branch_ref(&repo, onto_branch) {
            Ok(r) => repo.reference_to_annotated_commit(&r)?,
            Err(_) => {
                let commit = resolve_commit(&repo, onto_branch)
                    .map_err(|_| git_err(format!("'{}' is neither a branch nor a commit", onto_branch)))?;
                repo.find_annotated_commit(commit.id())?
            }
        };
        run_pre_rebase(&repo, onto_branch, skip_hooks)?;
        let mut rebase = start_rebase(&repo, &onto_annotated)?;
        drive_rebase(&repo, &mut rebase, false)
    }

    // ── Task 8: Cherry-pick, Revert, Reset ──────────────────────────────────

    /// Cherry-picks a commit. On conflicts the repository is left in the
    /// cherry-pick state (resolve, then commit or abort) and an error describes it.
    pub fn cherry_pick(repo_path: &str, commit_sha: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        ensure_clean_state(&repo, "cherry-pick")?;
        let commit = resolve_commit(&repo, commit_sha)?;
        let head = repo
            .head()
            .and_then(|h| h.peel_to_commit())
            .map_err(|_| git_err("Cannot cherry-pick into a repository without commits"))?;

        let base_tree = commit.parent(0).ok().and_then(|p| p.tree().ok());
        ensure_safe_to_integrate(&repo, base_tree.as_ref(), &commit.tree()?, "cherry-pick")?;

        let mut opts = git2::CherrypickOptions::new();
        if commit.parent_count() > 1 {
            opts.mainline(1);
        }
        repo.cherrypick(&commit, Some(&mut opts))?;

        let paths = conflicted_paths(&repo)?;
        if !paths.is_empty() {
            return Err(git_err(format!(
                "Cherry-pick of {} stopped. {}. Resolve the conflicts and commit, or abort.",
                short_sha(commit.id()),
                conflict_summary("Merge", &paths)
            )));
        }

        let mut index = repo.index()?;
        let tree = repo.find_tree(index.write_tree()?)?;
        if tree.id() == head.tree_id() {
            repo.cleanup_state()?;
            return Err(git_err(format!(
                "Nothing to cherry-pick: the changes of {} are already on the current branch",
                short_sha(commit.id())
            )));
        }
        let sig = signature(&repo)?;
        let msg = run_pick_message_hooks(&repo, commit.message().unwrap_or("Cherry-pick commit"), "cherry-pick")?;
        commit_on_head(&repo, &commit.author(), &sig, &msg, &tree, &[&head], false)?;
        repo.cleanup_state()?;
        hooks::run_post(&repo, "post-commit", &[], None);
        Ok(())
    }

    /// Reverts a commit. On conflicts the repository is left in the revert state.
    pub fn revert(repo_path: &str, commit_sha: &str) -> GitResult<String> {
        let repo = Repository::open(repo_path)?;
        ensure_clean_state(&repo, "revert")?;
        let commit = resolve_commit(&repo, commit_sha)?;
        let head = repo.head()?.peel_to_commit()?;

        let target_tree = match commit.parent(0) {
            Ok(p) => p.tree()?,
            Err(_) => repo.find_tree(repo.treebuilder(None)?.write()?)?,
        };
        ensure_safe_to_integrate(&repo, Some(&commit.tree()?), &target_tree, "revert")?;

        let mut opts = git2::RevertOptions::new();
        if commit.parent_count() > 1 {
            opts.mainline(1);
        }
        repo.revert(&commit, Some(&mut opts))?;

        let paths = conflicted_paths(&repo)?;
        if !paths.is_empty() {
            return Err(git_err(format!(
                "Revert of {} stopped. {}. Resolve the conflicts and commit, or abort.",
                short_sha(commit.id()),
                conflict_summary("Merge", &paths)
            )));
        }

        let mut index = repo.index()?;
        let tree = repo.find_tree(index.write_tree()?)?;
        let sig = signature(&repo)?;
        let msg = format!(
            "Revert \"{}\"\n\nThis reverts commit {}.\n",
            commit.summary().unwrap_or("unknown"),
            commit.id()
        );
        let msg = run_pick_message_hooks(&repo, &msg, "revert")?;
        let new_oid = commit_on_head(&repo, &sig, &sig, &msg, &tree, &[&head], false)?;
        repo.cleanup_state()?;
        hooks::run_post(&repo, "post-commit", &[], None);
        Ok(new_oid.to_string())
    }

    pub fn reset(repo_path: &str, to_sha: &str, mode: ResetMode) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        // libgit2's reset clears the operation state, which is how a single merge,
        // cherry-pick or revert is abandoned; a rebase, sequencer or bisect would lose its
        // bookkeeping, so those must be finished or aborted first.
        match repo.state() {
            RepositoryState::Merge | RepositoryState::CherryPick | RepositoryState::Revert => {}
            // Splitting a commit at an `edit` stop of an interactive rebase.
            _ if super::rebase::stopped_for_edit(&repo) && !matches!(mode, ResetMode::Hard) => {}
            _ => ensure_clean_state(&repo, "reset")?,
        }
        let commit = resolve_commit(&repo, to_sha)?;
        let reset_type = match mode {
            ResetMode::Soft => git2::ResetType::Soft,
            ResetMode::Mixed => git2::ResetType::Mixed,
            ResetMode::Hard => git2::ResetType::Hard,
        };
        repo.reset(commit.as_object(), reset_type, None)?;
        Ok(())
    }

    // ── Task 9: Stash operations ─────────────────────────────────────────────

    pub fn stash_create(
        repo_path: &str,
        message: Option<&str>,
        include_untracked: bool,
        keep_index: bool,
    ) -> GitResult<()> {
        let mut repo = Repository::open(repo_path)?;
        let msg = message.unwrap_or("WIP stash");
        if lfs::stash_through_cli(&repo) {
            return lfs::stash_push(&repo, msg, include_untracked, keep_index);
        }
        let sig = signature(&repo)?;
        let mut flags = git2::StashFlags::DEFAULT;
        if include_untracked {
            flags |= git2::StashFlags::INCLUDE_UNTRACKED;
        }
        if keep_index {
            flags |= git2::StashFlags::KEEP_INDEX;
        }
        repo.stash_save(&sig, msg, Some(flags)).map_err(|e| {
            if e.code() == ErrorCode::NotFound {
                git_err("No local changes to stash")
            } else {
                e.into()
            }
        })?;
        Ok(())
    }

    /// Applies stash `index`, through the Git CLI when the repository uses LFS (see
    /// `lfs::stash_through_cli`). Returns the repository reopened, with a fresh index.
    fn apply_stash(repo_path: &str, index: usize) -> GitResult<Repository> {
        let mut repo = Repository::open(repo_path)?;
        if lfs::stash_through_cli(&repo) {
            lfs::stash_apply(&repo, index)?;
            return Ok(Repository::open(repo_path)?);
        }
        repo.stash_apply(index, None).map_err(Self::stash_error)?;
        Ok(repo)
    }

    pub fn stash_apply(repo_path: &str, index: usize) -> GitResult<()> {
        let repo = Self::apply_stash(repo_path, index)?;
        let conflicts = conflicted_paths(&repo)?;
        if !conflicts.is_empty() {
            return Err(git_err(format!(
                "Conflicts while applying stash in {}; the stash is unchanged. Resolve the conflicts.",
                list_paths(&conflicts)
            )));
        }
        Ok(())
    }

    /// Applies then drops a stash, like `git stash pop`: when applying leaves conflicts
    /// the stash is kept, since it is then the only intact copy of that work.
    pub fn stash_pop(repo_path: &str, index: usize) -> GitResult<()> {
        let mut repo = Self::apply_stash(repo_path, index)?;
        let conflicts = conflicted_paths(&repo)?;
        if !conflicts.is_empty() {
            return Err(git_err(format!(
                "Conflicts while applying stash in {}; the stash was kept. Resolve the conflicts, then drop the stash.",
                list_paths(&conflicts)
            )));
        }
        repo.stash_drop(index)?;
        Ok(())
    }

    fn stash_error(e: git2::Error) -> GitError {
        match e.code() {
            ErrorCode::Conflict | ErrorCode::MergeConflict => git_err(
                "Cannot apply stash: it conflicts with your local changes. Commit or stash them first.",
            ),
            _ => e.into(),
        }
    }

    pub fn stash_drop(repo_path: &str, index: usize) -> GitResult<()> {
        let mut repo = Repository::open(repo_path)?;
        repo.stash_drop(index)?;
        Ok(())
    }

    // ── Task 10: Tags, Diff, File-at-commit, Reflog, Undo ───────────────────

    /// Lightweight tag without a message, annotated tag with one. `sign`: `Some(true)` signs
    /// (annotated only), `Some(false)` never signs, `None` follows `tag.gpgSign`.
    pub fn create_tag(
        repo_path: &str,
        name: &str,
        sha: &str,
        message: Option<&str>,
        sign: Option<bool>,
    ) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let commit = resolve_commit(&repo, sha)?;
        let obj = commit.as_object();
        let result = match message.filter(|m| !m.trim().is_empty()) {
            Some(msg) if sign.unwrap_or_else(|| tag_sign_configured(&repo)) => {
                let sig = signature(&repo)?;
                create_signed_tag(&repo, name, obj, &sig, msg)?;
                return Ok(());
            }
            Some(msg) => {
                let sig = signature(&repo)?;
                repo.tag(name, obj, &sig, msg, false)
            }
            None if sign == Some(true) => {
                return Err(git_err(
                    "A lightweight tag is only a name for a commit and cannot be signed: add a message to create a signed annotated tag.",
                ))
            }
            None => repo.tag_lightweight(name, obj, false),
        };
        result.map_err(|e| {
            if e.code() == ErrorCode::Exists {
                git_err(format!("A tag named '{}' already exists", name))
            } else {
                e.into()
            }
        })?;
        Ok(())
    }

    pub fn delete_tag(repo_path: &str, name: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        repo.tag_delete(name)?;
        Ok(())
    }

    #[allow(dead_code)]
    pub fn list_remotes(repo_path: &str) -> GitResult<Vec<(String, String)>> {
        let repo = Repository::open(repo_path)?;
        let remotes = repo.remotes()?;
        let mut result = vec![];

        for name_str in remotes.iter().flatten() {
            if let Ok(remote) = repo.find_remote(name_str) {
                if let Some(url) = remote.url() {
                    result.push((name_str.to_string(), url.to_string()));
                }
            }
        }

        Ok(result)
    }

    fn network_error(action: &str, remote: &str, repo: &Repository, e: git2::Error) -> GitError {
        if network::is_cancelled(&network::cancel_key(repo)) {
            return git_err(format!("{} '{}' was cancelled", action, remote));
        }
        match e.code() {
            ErrorCode::NotFastForward => git_err(format!(
                "Push to '{}' rejected: the remote branch contains commits you do not have. Pull first, or force push.",
                remote
            )),
            _ => git_err(format!(
                "{} '{}' failed: {}",
                action,
                remote,
                crate::util::redact_url_credentials(e.message())
            )),
        }
    }

    /// Pushes `refspecs` ("[+]src:dst"), turning server-side ref rejections into errors.
    fn push_refspecs(repo: &Repository, remote_name: &str, refspecs: &[String]) -> GitResult<()> {
        network::begin_operation(repo);
        let mut resolved = ResolvedRemote::open(repo, remote_name, true)?;
        Self::push_with(repo, &mut resolved, refspecs, None)
    }

    /// pre-push stdin, like `git push`: one `<local ref> <local sha> <remote ref> <remote sha>`
    /// line per ref to update. The remote values come from the server's advertisement: a stale
    /// remote-tracking ref would let a hook such as git-lfs skip objects the server lacks.
    fn pre_push_input(updates: &[git2::PushUpdate<'_>]) -> String {
        let mut stdin = String::new();
        for u in updates.iter().filter(|u| u.src() != u.dst()) {
            let local_ref = if u.dst().is_zero() { "(delete)" } else { u.src_refname().unwrap_or("") };
            stdin.push_str(&format!("{} {} {} {}\n", local_ref, u.dst(), u.dst_refname().unwrap_or(""), u.src()));
        }
        stdin
    }

    /// Pushes, running pre-push and the force-with-lease check once libgit2 knows what the
    /// server has (its push negotiation), so either can still stop the push. Listing the
    /// remote's refs beforehand is not an option: git2's `list()` aborts the process on a
    /// remote without refs.
    fn push_with(repo: &Repository, resolved: &mut ResolvedRemote<'_>, refspecs: &[String], lease: Option<&Lease>) -> GitResult<()> {
        let rejected: RefCell<Vec<(String, String)>> = RefCell::new(Vec::new());
        let stopped: RefCell<Option<GitError>> = RefCell::new(None);
        let has_hook = hooks::find_hook(repo, "pre-push").is_some();
        let name = resolved.name.clone();
        let url = resolved.remote.pushurl().or_else(|| resolved.remote.url()).unwrap_or("").to_string();
        let key = network::cancel_key(repo);
        let session = network::session(repo, &url);
        let pushed = session.run(|| {
            // Attempts are only retried when the connection failed before negotiation.
            rejected.borrow_mut().clear();
            let mut callbacks = network::callbacks(&session, repo);
            callbacks.push_negotiation(|updates| {
                if network::is_cancelled(&key) {
                    return Err(git2::Error::from_str("Operation cancelled"));
                }
                let check = || -> GitResult<()> {
                    if let Some(lease) = lease {
                        lease.check(updates)?;
                    }
                    if has_hook {
                        let cancelled = || network::is_cancelled(&key);
                        let credentials = session.cli_credentials();
                        let credentials = hooks::pre_push_credentials(repo, credentials.as_ref());
                        let env = hooks::HookEnv { cancelled: &cancelled, transfer: true, credentials };
                        hooks::run_pre_with(repo, "pre-push", &[&name, &url], Some(&Self::pre_push_input(updates)), &env)?;
                    }
                    Ok(())
                };
                check().map_err(|e| {
                    let msg = e.to_string();
                    *stopped.borrow_mut() = Some(e);
                    git2::Error::from_str(&msg)
                })
            });
            callbacks.push_update_reference(|refname, status| {
                if let Some(msg) = status {
                    rejected.borrow_mut().push((refname.to_string(), msg.to_string()));
                }
                Ok(())
            });
            let mut push_opts = git2::PushOptions::new();
            push_opts.remote_callbacks(callbacks);
            resolved.remote.push(refspecs, Some(&mut push_opts))
        });
        if let Some(e) = stopped.into_inner() {
            if network::is_cancelled(&key) {
                return Err(git_err(format!("Push to '{}' was cancelled", resolved.name)));
            }
            return Err(e);
        }
        pushed.map_err(|e| Self::network_error("Push to", &resolved.name, repo, e))?;
        let rejected = rejected.into_inner();
        let accepted: Vec<(Option<Oid>, String)> = refspecs
            .iter()
            .filter_map(|spec| {
                let (src, dst) = spec.trim_start_matches('+').split_once(':')?;
                if rejected.iter().any(|(r, _)| r == dst) {
                    return None;
                }
                let src_oid = if src.is_empty() { None } else { Some(repo.refname_to_id(src).ok()?) };
                Some((src_oid, dst.to_string()))
            })
            .collect();
        resolved.after_push(repo, &accepted);
        if !rejected.is_empty() {
            let details: Vec<String> = rejected.iter().map(|(r, m)| format!("{} ({})", r, m)).collect();
            return Err(git_err(format!(
                "Push rejected by '{}': {}",
                resolved.name,
                details.join(", ")
            )));
        }
        Ok(())
    }

    /// Pushes every local tag. libgit2 rejects wildcard push refspecs, so each tag gets its own.
    pub fn push_tags(repo_path: &str, remote: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let specs: Vec<String> = repo
            .tag_names(None)?
            .iter()
            .flatten()
            .map(|t| format!("refs/tags/{0}:refs/tags/{0}", t))
            .collect();
        if specs.is_empty() {
            return Err(git_err("There are no tags to push"));
        }
        Self::push_refspecs(&repo, remote, &specs)
    }

    pub fn push_tag(repo_path: &str, remote: &str, tag: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let tag = tag.trim().trim_start_matches("refs/tags/");
        let refname = format!("refs/tags/{}", tag);
        if repo.find_reference(&refname).is_err() {
            return Err(git_err(format!("Tag '{}' not found", tag)));
        }
        Self::push_refspecs(&repo, remote, &[format!("{0}:{0}", refname)])
    }

    /// Overwrites `tag` on `remote` with the local tag, whatever the remote has.
    pub fn push_tag_force(repo_path: &str, remote: &str, tag: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let tag = tag.trim().trim_start_matches("refs/tags/");
        let refname = format!("refs/tags/{}", tag);
        if repo.find_reference(&refname).is_err() {
            return Err(git_err(format!("Tag '{}' not found", tag)));
        }
        Self::push_refspecs(&repo, remote, &[format!("+{0}:{0}", refname)])
    }

    pub fn delete_remote_tag(repo_path: &str, remote: &str, tag: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let tag = tag.trim().trim_start_matches("refs/tags/");
        if tag.is_empty() {
            return Err(git_err("No tag specified"));
        }
        Self::push_refspecs(&repo, remote, &[format!(":refs/tags/{}", tag)])
    }

    /// Deletes `branch` on `remote` (`git push <remote> --delete <branch>`) and its
    /// remote-tracking ref. `branch` may also be given as listed by `list_branches`
    /// ("origin/feature").
    pub fn delete_remote_branch(repo_path: &str, remote: &str, branch: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let mut name = branch.trim().trim_start_matches("refs/heads/").to_string();
        let prefix = format!("{}/", remote);
        if repo.find_reference(&format!("refs/remotes/{}/{}", remote, name)).is_err() {
            if let Some(stripped) = name.strip_prefix(&prefix) {
                name = stripped.to_string();
            }
        }
        if name.is_empty() {
            return Err(git_err("No branch specified"));
        }
        network::begin_operation(&repo);
        let mut resolved = ResolvedRemote::open(&repo, remote, true)?;
        // Delete with a lease: only the commit we last fetched may go. A commit someone else
        // pushed since would be lost for everyone.
        let remote_ref = format!("refs/heads/{}", name);
        let fetched_tip = repo.refname_to_id(&format!("refs/remotes/{}/{}", remote, name)).ok();
        let lease = Lease {
            expected: resolved.tracking_ref(&remote_ref).and_then(|t| repo.refname_to_id(&t).ok()),
            local: None,
            refused: format!(
                "Not deleted: '{}' on '{}' has commits you have not fetched (someone else pushed). Fetch and review them first.",
                name, remote
            ),
            remote_ref: remote_ref.clone(),
        };
        Self::push_with(&repo, &mut resolved, &[format!(":{}", remote_ref)], Some(&lease))?;
        if let Ok(mut tracking) = repo.find_reference(&format!("refs/remotes/{}/{}", remote, name)) {
            let _ = tracking.delete();
        }
        if let Some(tip) = fetched_tip {
            super::undo_ops::record_remote_branch_delete(repo_path, remote, &name, tip);
        }
        Ok(())
    }

    /// `prune`: `None` follows `remote.<name>.prune` / `fetch.prune`.
    fn fetch_remote(repo: &Repository, remote_name: &str, prune: Option<bool>) -> GitResult<()> {
        network::begin_operation(repo);
        let mut resolved = ResolvedRemote::open(repo, remote_name, false)?;
        let specs = resolved.fetch_refspecs()?;
        let url = resolved.remote.url().unwrap_or("").to_string();
        let prune = if super::remotes::effective_prune(repo, remote_name, prune)? {
            git2::FetchPrune::On
        } else {
            git2::FetchPrune::Off
        };
        let session = network::session(repo, &url);
        session
            .run(|| {
                let mut fetch_opts = git2::FetchOptions::new();
                fetch_opts.remote_callbacks(network::callbacks(&session, repo));
                fetch_opts.prune(prune);
                resolved.remote.fetch(&specs, Some(&mut fetch_opts), Some(&format!("fetch {}", remote_name)))
            })
            .map_err(|e| Self::network_error("Fetch from", remote_name, repo, e))?;
        Ok(())
    }

    /// Fetches every remote, going on after a failure; the error lists the remotes that
    /// failed. Stops at once when the user cancels.
    fn fetch_all_remotes(repo: &Repository, prune: Option<bool>) -> GitResult<()> {
        let names: Vec<String> = repo.remotes()?.iter().flatten().map(str::to_string).collect();
        if names.is_empty() {
            return Err(git_err("This repository has no remotes"));
        }
        let key = network::cancel_key(repo);
        let mut failed = Vec::new();
        network::as_one_operation(repo, || {
            for name in &names {
                if network::is_cancelled(&key) {
                    return Err(git_err(format!("Fetch from '{}' was cancelled", name)));
                }
                if let Err(e) = Self::fetch_remote(repo, name, prune) {
                    if network::is_cancelled(&key) {
                        return Err(e);
                    }
                    failed.push(e.to_string());
                }
            }
            Ok(())
        })?;
        if failed.is_empty() {
            Ok(())
        } else {
            Err(git_err(failed.join("\n")))
        }
    }

    /// Fetches only `refspecs` (`+src:dst`) from `remote_name`, with the usual authentication
    /// (pull request heads such as `refs/pull/12/head`).
    pub fn fetch_refspecs(repo_path: &str, remote_name: &str, refspecs: &[String]) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        network::begin_operation(&repo);
        let mut resolved = ResolvedRemote::open(&repo, remote_name, false)?;
        let url = resolved.remote.url().unwrap_or("").to_string();
        let session = network::session(&repo, &url);
        session
            .run(|| {
                let mut fetch_opts = git2::FetchOptions::new();
                fetch_opts.remote_callbacks(network::callbacks(&session, &repo));
                resolved.remote.fetch(refspecs, Some(&mut fetch_opts), Some(&format!("fetch {}", remote_name)))
            })
            .map_err(|e| Self::network_error("Fetch from", remote_name, &repo, e))?;
        Ok(())
    }

    fn default_remote(repo: &Repository) -> String {
        current_branch(repo)
            .ok()
            .and_then(|(full, _)| repo.branch_upstream_remote(&full).ok())
            .and_then(|b| b.as_str().map(str::to_string))
            .unwrap_or_else(|| "origin".to_string())
    }

    pub fn fetch(repo_path: &str, remote: Option<&str>) -> GitResult<()> {
        Self::fetch_with(repo_path, remote, false, None)
    }

    /// Fetches `remote` (default: the current branch's upstream remote, else `origin`), or
    /// every remote with `all`. `prune`: `None` follows the Git configuration.
    pub fn fetch_with(repo_path: &str, remote: Option<&str>, all: bool, prune: Option<bool>) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        if all {
            return Self::fetch_all_remotes(&repo, prune);
        }
        let remote_name = remote.map(str::to_string).unwrap_or_else(|| Self::default_remote(&repo));
        Self::fetch_remote(&repo, &remote_name, prune)
    }

    /// Fetches then integrates the branch's upstream (fast-forward, merge or rebase).
    /// Conflicts leave the repository in the merge/rebase state and return an error describing them.
    /// `skip_hooks` is `--no-verify` for the merge commit.
    #[cfg(test)]
    pub fn pull(repo_path: &str, remote: Option<&str>, rebase: bool, skip_hooks: bool) -> GitResult<()> {
        let mode = if rebase { PullMode::Rebase } else { PullMode::Merge };
        Self::pull_with(repo_path, remote, &PullOptions { mode, skip_hooks, ..Default::default() }).map(|_| ())
    }

    /// Pull with its options: mode, fetching every remote, prune, and autostash (tracked
    /// changes stashed before and restored after; the stash is never dropped unless restored
    /// cleanly). Ok carries a warning for the user (other remotes that failed to fetch, a stash
    /// left to apply by hand).
    pub fn pull_with(repo_path: &str, remote: Option<&str>, opts: &PullOptions) -> GitResult<Option<String>> {
        {
            let repo = Repository::open(repo_path)?;
            ensure_clean_state(&repo, "pull")?;
            current_branch(&repo).map_err(|_| git_err("Cannot pull: HEAD is detached. Check out a branch first."))?;
        }
        let stashed = opts.autostash && local_changes(&Repository::open(repo_path)?)?.has_tracked_changes();
        if stashed {
            Self::stash_create(repo_path, Some(AUTOSTASH_MESSAGE), false, false)?;
        }
        // The upstream's remote, then the others with "fetch all": Cancel stops them all.
        let pulled = network::as_one_operation(&Repository::open(repo_path)?, || Self::pull_inner(repo_path, remote, opts));
        if !stashed {
            return pulled;
        }
        let in_progress = Repository::open(repo_path).map(|r| r.state() != RepositoryState::Clean).unwrap_or(false);
        let kept = format!("Your local changes are kept in the stash \"{}\" (stash@{{0}})", AUTOSTASH_MESSAGE);
        match pulled {
            // Conflicts to resolve first: the changes wait in the stash.
            Err(e) if in_progress => Err(git_err(format!("{}\n\n{}: apply it once the pull is completed or aborted.", e, kept))),
            // Nothing was integrated (or it completed): put the changes back.
            result => match Self::stash_pop(repo_path, 0) {
                Ok(()) => result,
                Err(pop) => {
                    let warning = format!("{}: restoring them failed ({}). Resolve the conflicts, then drop the stash.", kept, pop);
                    match result {
                        Ok(w) => Ok(Some(w.map(|w| format!("{}\n{}", w, warning)).unwrap_or(warning))),
                        Err(e) => Err(git_err(format!("{}\n\n{}", e, warning))),
                    }
                }
            },
        }
    }

    fn pull_inner(repo_path: &str, remote: Option<&str>, opts: &PullOptions) -> GitResult<Option<String>> {
        let rebase = opts.mode == PullMode::Rebase;
        let skip_hooks = opts.skip_hooks;
        let repo = Repository::open(repo_path)?;
        ensure_clean_state(&repo, "pull")?;
        let (branch_ref, branch_name) = current_branch(&repo)
            .map_err(|_| git_err("Cannot pull: HEAD is detached. Check out a branch first."))?;

        let upstream_remote = repo
            .branch_upstream_remote(&branch_ref)
            .ok()
            .and_then(|b| b.as_str().map(str::to_string));
        let remote_name = remote
            .map(str::to_string)
            .or_else(|| upstream_remote.clone())
            .unwrap_or_else(|| "origin".to_string());

        Self::fetch_remote(&repo, &remote_name, opts.prune)?;
        // The other remotes: their failures do not stop the pull.
        let mut warning = None;
        if opts.fetch_all {
            let key = network::cancel_key(&repo);
            let others: Vec<String> = repo.remotes()?.iter().flatten().filter(|r| *r != remote_name).map(str::to_string).collect();
            let mut failed = Vec::new();
            for other in others {
                if network::is_cancelled(&key) {
                    return Err(git_err(format!("Fetch from '{}' was cancelled", other)));
                }
                if let Err(e) = Self::fetch_remote(&repo, &other, opts.prune) {
                    if network::is_cancelled(&key) {
                        return Err(e);
                    }
                    failed.push(e.to_string());
                }
            }
            if !failed.is_empty() {
                warning = Some(failed.join("\n"));
            }
        }

        let configured = repo
            .branch_upstream_name(&branch_ref)
            .ok()
            .and_then(|b| b.as_str().map(str::to_string))
            .filter(|_| upstream_remote.as_deref() == Some(remote_name.as_str()));
        let upstream_ref = configured
            .unwrap_or_else(|| format!("refs/remotes/{}/{}", remote_name, branch_name));
        let remote_ref = repo.find_reference(&upstream_ref).map_err(|_| {
            git_err(format!(
                "No remote branch to pull from ('{}'). Push the branch first or set its upstream.",
                upstream_ref.trim_start_matches("refs/remotes/")
            ))
        })?;
        let upstream_short = remote_ref.shorthand().unwrap_or(&upstream_ref).to_string();
        let remote_annotated = repo.reference_to_annotated_commit(&remote_ref)?;
        let remote_commit = repo.find_commit(remote_annotated.id())?;
        let (analysis, _) = repo.merge_analysis(&[&remote_annotated])?;

        if analysis.is_up_to_date() {
            return Ok(warning);
        }

        if analysis.is_unborn() || analysis.is_fast_forward() {
            fast_forward(&repo, Some(&branch_ref), remote_commit.id(), "pull", "pull: Fast-forward")?;
            run_post_merge(&repo);
            return Ok(warning);
        }

        if opts.mode == PullMode::FastForwardOnly {
            return Err(git_err(format!(
                "Not possible to fast-forward: '{}' and {} have diverged. Pull with merge or rebase instead.",
                branch_name, upstream_short
            )));
        }

        if rebase {
            run_pre_rebase(&repo, &upstream_short, skip_hooks)?;
            let mut rb = start_rebase(&repo, &remote_annotated)?;
            let result = drive_rebase(&repo, &mut rb, false)?;
            if !result.success {
                return Err(git_err(format!("Pull (rebase) stopped. {}", result.message)));
            }
            return Ok(warning);
        }

        let head_commit = repo.head()?.peel_to_commit()?;
        let base_tree = repo
            .merge_base(head_commit.id(), remote_commit.id())
            .ok()
            .and_then(|b| repo.find_commit(b).ok())
            .and_then(|c| c.tree().ok());
        ensure_safe_to_integrate(&repo, base_tree.as_ref(), &remote_commit.tree()?, "pull")?;

        repo.merge(&[&remote_annotated], None, None)?;
        let paths = conflicted_paths(&repo)?;
        if !paths.is_empty() {
            return Err(git_err(format!(
                "Pull stopped. {}. Resolve the conflicts and commit to complete the merge, or abort it.",
                conflict_summary("Merge", &paths)
            )));
        }

        let msg = format!("Merge remote-tracking branch '{}'", upstream_short);
        commit_clean_merge(&repo, &[&head_commit, &remote_commit], &msg, !skip_hooks)?;
        run_post_merge(&repo);
        Ok(warning)
    }

    /// Fetches, then moves the current branch to its upstream only when that is a fast-forward
    /// (bulk "Pull all"). Anything else — diverged, no upstream, detached HEAD, an operation in
    /// progress — is refused without touching the working tree. Ok(true) when it moved.
    pub fn pull_fast_forward(repo_path: &str) -> GitResult<bool> {
        let repo = Repository::open(repo_path)?;
        ensure_clean_state(&repo, "pull")?;
        let (branch_ref, branch_name) = current_branch(&repo)
            .map_err(|_| git_err("Cannot pull: HEAD is detached. Check out a branch first."))?;
        let remote_name = repo
            .branch_upstream_remote(&branch_ref)
            .ok()
            .and_then(|b| b.as_str().map(str::to_string))
            .ok_or_else(|| git_err(format!("'{}' has no upstream branch", branch_name)))?;
        Self::fetch_remote(&repo, &remote_name, None)?;
        let upstream_ref = repo
            .branch_upstream_name(&branch_ref)
            .ok()
            .and_then(|b| b.as_str().map(str::to_string))
            .ok_or_else(|| git_err(format!("'{}' has no upstream branch", branch_name)))?;
        let remote_ref = repo
            .find_reference(&upstream_ref)
            .map_err(|_| git_err(format!("The upstream of '{}' was not fetched", branch_name)))?;
        let remote_annotated = repo.reference_to_annotated_commit(&remote_ref)?;
        let (analysis, _) = repo.merge_analysis(&[&remote_annotated])?;
        if analysis.is_up_to_date() {
            return Ok(false);
        }
        if !(analysis.is_fast_forward() || analysis.is_unborn()) {
            return Err(git_err(format!(
                "'{}' has diverged from {}: not a fast-forward. Open the repository to merge or rebase.",
                branch_name,
                remote_ref.shorthand().unwrap_or(&upstream_ref)
            )));
        }
        fast_forward(&repo, Some(&branch_ref), remote_annotated.id(), "pull", "pull: Fast-forward")?;
        run_post_merge(&repo);
        Ok(true)
    }

    pub fn push(
        repo_path: &str,
        remote: Option<&str>,
        branch: Option<&str>,
        force: bool,
    ) -> GitResult<()> {
        Self::push_to(repo_path, branch, remote, None, false, force)
    }

    /// Pushes local `branch` (default: the checked-out one) to `remote` (default: its upstream
    /// remote, else `origin`) as `remote_branch` (default: the upstream's name on that remote,
    /// else the same name). The upstream is set when `set_upstream` or when the branch had none
    /// (like `git push -u` on a first push).
    pub fn push_to(
        repo_path: &str,
        branch: Option<&str>,
        remote: Option<&str>,
        remote_branch: Option<&str>,
        set_upstream: bool,
        force: bool,
    ) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let branch_name = match branch {
            Some(b) => b.to_string(),
            None => current_branch(&repo)
                .map_err(|_| git_err("Cannot push: HEAD is detached. Check out a branch first."))?
                .1,
        };
        let local = repo
            .find_branch(&branch_name, BranchType::Local)
            .map_err(|_| git_err(format!("Local branch '{}' not found", branch_name)))?;
        if local.get().target().is_none() {
            return Err(git_err("Cannot push: the branch has no commits yet"));
        }
        let local_ref = format!("refs/heads/{}", branch_name);

        let upstream_remote = repo
            .branch_upstream_remote(&local_ref)
            .ok()
            .and_then(|b| b.as_str().map(str::to_string));
        let remote_name = remote
            .map(str::to_string)
            .or_else(|| upstream_remote.clone())
            .unwrap_or_else(|| "origin".to_string());

        // Push to the configured upstream branch name when it lives on this remote.
        let configured = repo
            .branch_upstream_name(&local_ref)
            .ok()
            .and_then(|b| b.as_str().map(str::to_string))
            .filter(|_| upstream_remote.as_deref() == Some(remote_name.as_str()))
            .and_then(|up| {
                up.strip_prefix(&format!("refs/remotes/{}/", remote_name))
                    .map(str::to_string)
            });
        let remote_branch = match remote_branch.map(str::trim).filter(|b| !b.is_empty()) {
            Some(b) => {
                let b = b.trim_start_matches("refs/heads/");
                if !git2::Reference::is_valid_name(&format!("refs/heads/{}", b)) {
                    return Err(git_err(format!("'{}' is not a valid branch name", b)));
                }
                b.to_string()
            }
            None => configured.unwrap_or_else(|| branch_name.clone()),
        };

        let refspec = format!(
            "{}{}:refs/heads/{}",
            if force { "+" } else { "" },
            local_ref,
            remote_branch
        );
        network::begin_operation(&repo);
        let mut resolved = ResolvedRemote::open(&repo, &remote_name, true)?;
        // Force-with-lease: only overwrite what we last fetched, never commits pushed by
        // someone else in the meantime.
        let lease = force.then(|| {
            let remote_ref = format!("refs/heads/{}", remote_branch);
            Lease {
                expected: resolved.tracking_ref(&remote_ref).and_then(|t| repo.refname_to_id(&t).ok()),
                local: local.get().target(),
                refused: format!(
                    "Force push refused: '{}' on '{}' has commits you have not fetched (someone else pushed). Fetch and review them first.",
                    remote_branch, remote_name
                ),
                remote_ref,
            }
        });
        Self::push_with(&repo, &mut resolved, &[refspec], lease.as_ref())?;

        // Like `git push -u` on first push: track the branch we just created.
        if set_upstream || upstream_remote.is_none() {
            let _ = super::branches::set_upstream(repo_path, &branch_name, Some(&format!("{}/{}", remote_name, remote_branch)));
        }
        Ok(())
    }

    /// Pushes local `branch` (default: the checked-out one) to every remote, under its upstream
    /// name on the upstream remote and its own name elsewhere. Goes on after a failure; stops
    /// when the user cancels. The upstream is left as it was.
    pub fn push_all_remotes(repo_path: &str, branch: Option<&str>) -> GitResult<Vec<super::remotes::RemoteOutcome>> {
        let repo = Repository::open(repo_path)?;
        let branch_name = match branch {
            Some(b) => b.to_string(),
            None => current_branch(&repo)
                .map_err(|_| git_err("Cannot push: HEAD is detached. Check out a branch first."))?
                .1,
        };
        let had_upstream = repo.branch_upstream_remote(&format!("refs/heads/{}", branch_name)).is_ok();
        let names: Vec<String> = repo.remotes()?.iter().flatten().map(str::to_string).collect();
        if names.is_empty() {
            return Err(git_err("This repository has no remotes"));
        }
        let key = network::cancel_key(&repo);
        let mut outcomes = Vec::new();
        network::as_one_operation(&repo, || {
            for name in names {
                if network::is_cancelled(&key) {
                    outcomes.push(super::remotes::RemoteOutcome { error: Some(format!("Push to '{}' was cancelled", name)), remote: name });
                    break;
                }
                let result = Self::push_to(repo_path, Some(&branch_name), Some(&name), None, false, false);
                if !had_upstream {
                    // Pushing everywhere picks no remote to track.
                    let _ = super::branches::set_upstream(repo_path, &branch_name, None);
                }
                let cancelled = result.is_err() && network::is_cancelled(&key);
                outcomes.push(super::remotes::RemoteOutcome { remote: name, error: result.err().map(|e| e.to_string()) });
                if cancelled {
                    break;
                }
            }
        });
        Ok(outcomes)
    }

    pub fn get_diff(
        repo_path: &str,
        from_sha: &str,
        to_sha: &str,
        path: Option<&str>,
    ) -> GitResult<String> {
        Self::get_diff_with(repo_path, from_sha, to_sha, path, DiffView::default())
    }

    pub fn get_diff_with(
        repo_path: &str,
        from_sha: &str,
        to_sha: &str,
        path: Option<&str>,
        view: DiffView,
    ) -> GitResult<String> {
        let repo = Repository::open(repo_path)?;

        let from_tree = if from_sha.is_empty() {
            None
        } else {
            match repo.revparse_single(from_sha) {
                Ok(obj) => Some(obj.peel_to_commit()?.tree()?),
                Err(_) => None,
            }
        };

        let mut opts = DiffOptions::new();
        if let Some(p) = path {
            opts.pathspec(p.replace('\\', "/")).disable_pathspec_match(true);
        }
        view.apply(&mut opts);

        // "WIP" compares `from_sha` with the working copy (staged, unstaged and untracked).
        let mut diff = if to_sha == WIP_SHA {
            opts.include_untracked(true)
                .recurse_untracked_dirs(true)
                .show_untracked_content(true)
                .ignore_submodules(true);
            repo.diff_tree_to_workdir_with_index(from_tree.as_ref(), Some(&mut opts))?
        } else {
            let to_tree = repo.revparse_single(to_sha)?.peel_to_commit()?.tree()?;
            repo.diff_tree_to_tree(from_tree.as_ref(), Some(&to_tree), Some(&mut opts))?
        };
        // With a single-path pathspec the other side of a rename is filtered out anyway.
        if path.is_none() {
            detect_renames(&mut diff)?;
        }
        patch_text(&diff)
    }

    #[cfg(test)]
    pub fn get_workdir_diff(repo_path: &str) -> GitResult<String> {
        Self::get_workdir_diff_with(repo_path, DiffView::default())
    }

    pub fn get_workdir_diff_with(repo_path: &str, view: DiffView) -> GitResult<String> {
        let repo = Repository::open(repo_path)?;
        let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
        let mut opts = DiffOptions::new();
        opts.include_untracked(true)
            .recurse_untracked_dirs(true)
            .show_untracked_content(true)
            .ignore_submodules(true);
        view.apply(&mut opts);
        let diff = repo.diff_tree_to_workdir_with_index(head_tree.as_ref(), Some(&mut opts))?;
        patch_text(&diff)
    }

    pub fn get_staged_diff(repo_path: &str) -> GitResult<String> {
        let repo = Repository::open(repo_path)?;
        let mut index = repo.index()?;
        index.read(false)?;

        let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());

        let diff = repo.diff_tree_to_index(head_tree.as_ref(), Some(&index), None)?;
        patch_text(&diff)
    }

    pub fn walk_commits_range(repo_path: &str, base_sha: &str, head_sha: &str) -> GitResult<Vec<CommitInfo>> {
        Self::walk_commits_range_limited(repo_path, base_sha, head_sha, None)
    }

    /// `walk_commits_range` that stops after `limit` commits instead of walking (and building
    /// a `CommitInfo` for) the whole range.
    pub fn walk_commits_range_limited(repo_path: &str, base_sha: &str, head_sha: &str, limit: Option<usize>) -> GitResult<Vec<CommitInfo>> {
        let repo = Repository::open(repo_path)?;
        let mut revwalk = repo.revwalk()?;
        revwalk.set_sorting(Sort::TOPOLOGICAL | Sort::TIME)?;
        revwalk.push(resolve_commit(&repo, head_sha)?.id())?;
        revwalk.hide(resolve_commit(&repo, base_sha)?.id())?;

        let mut commits = Vec::new();
        for oid_result in revwalk.take(limit.unwrap_or(usize::MAX)) {
            let commit = repo.find_commit(oid_result?)?;
            commits.push(commit_info(&commit, vec![]));
        }
        Ok(commits)
    }

    /// The `limit` oldest commits of the range, oldest first. Only oids are collected for the
    /// whole range; a `CommitInfo` is built just for the kept ones.
    pub fn walk_commits_range_oldest_first(repo_path: &str, base_sha: &str, head_sha: &str, limit: usize) -> GitResult<Vec<CommitInfo>> {
        let repo = Repository::open(repo_path)?;
        let mut revwalk = repo.revwalk()?;
        revwalk.set_sorting(Sort::TOPOLOGICAL | Sort::TIME)?;
        revwalk.push(resolve_commit(&repo, head_sha)?.id())?;
        revwalk.hide(resolve_commit(&repo, base_sha)?.id())?;

        let oids = revwalk.collect::<Result<Vec<_>, _>>()?;
        oids.into_iter()
            .rev()
            .take(limit)
            .map(|oid| Ok(commit_info(&repo.find_commit(oid)?, vec![])))
            .collect()
    }

    pub fn get_reflog(repo_path: &str, limit: usize) -> GitResult<Vec<ReflogEntry>> {
        let repo = Repository::open(repo_path)?;
        let reflog = repo.reflog("HEAD")?;
        let entries = reflog
            .iter()
            .take(limit)
            .map(|e| ReflogEntry {
                sha: e.id_new().to_string(),
                message: e.message().unwrap_or("").to_string(),
                timestamp: e.committer().when().seconds() as u64,
            })
            .collect();
        Ok(entries)
    }

    /// Undoes the last HEAD movement recorded in the reflog (see `describe_undo`).
    /// A checkout is undone by checking out the previous branch; a commit (including
    /// amend and merge commits) with a soft reset so its changes stay staged; anything
    /// else (merge, pull, reset…) with a mixed reset, so working tree content is never lost.
    #[cfg(test)]
    pub fn undo_last_operation(repo_path: &str) -> GitResult<()> {
        Self::undo_last_operation_with(repo_path, false)
    }

    /// `undo_last_operation`; with `stash_first`, local changes the undo would overwrite are
    /// stashed first (put back when the undo fails).
    pub fn undo_last_operation_with(repo_path: &str, stash_first: bool) -> GitResult<()> {
        Self::undo_with(repo_path, stash_first, Self::run_undo)
    }

    /// `undo_last_operation_with`, the HEAD undo itself being `run` (a test replaces it to make
    /// the undo fail once the local changes are stashed).
    fn undo_with(repo_path: &str, stash_first: bool, run: impl FnOnce(&str, UndoAction, &str) -> GitResult<()>) -> GitResult<()> {
        if super::undo_ops::undo_newest(repo_path)? {
            return Ok(());
        }
        let repo = Repository::open(repo_path)?;
        let (plan, action) = undo_plan(&repo)?;
        if matches!(action, UndoAction::None) {
            return Err(git_err(plan.description));
        }
        let log_before = super::undo_ops::head_log_len(&repo);
        let stashed = stash_first && plan.requires_stash;
        if stashed {
            Self::stash_create(repo_path, Some("Gitsu: local changes stashed before undo"), true, false)?;
        }
        if let Err(e) = run(repo_path, action, &plan.operation) {
            if stashed && Self::stash_pop(repo_path, 0).is_err() {
                return Err(git_err(format!("{} Your local changes are in the stash list (\"Gitsu: local changes stashed before undo\").", e)));
            }
            return Err(e);
        }
        super::undo_ops::restamp(repo_path, log_before);
        Ok(())
    }

    fn run_undo(repo_path: &str, action: UndoAction, operation: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        // What Redo needs to come back here.
        let (before_head, before_branch) = super::redo::head_state(&repo)?;
        let redo = match action {
            UndoAction::None => return Ok(()),
            UndoAction::CheckoutBranch(branch) => {
                Self::checkout(repo_path, &branch)?;
                super::redo::RedoStep::Checkout { branch: before_branch, oid: before_head }
            }
            UndoAction::CheckoutDetached(oid) => {
                let commit = repo.find_commit(oid)?;
                safe_checkout(&repo, commit.as_object(), "undo")?;
                repo.set_head_detached(oid)?;
                super::redo::RedoStep::Checkout { branch: before_branch, oid: before_head }
            }
            UndoAction::Reset(oid, kind) => {
                let commit = repo.find_commit(oid)?;
                repo.reset(commit.as_object(), kind, None)?;
                super::redo::RedoStep::Reset { oid: before_head, soft: kind == git2::ResetType::Soft }
            }
            UndoAction::Restore(oid) => {
                restore_tip(&repo, oid, "undo")?;
                super::redo::RedoStep::Restore { oid: before_head }
            }
        };
        super::redo::remember(repo_path, redo, operation);
        Ok(())
    }

    /// What `undo_last_operation` would do right now, without changing anything.
    pub fn describe_undo(repo_path: &str) -> GitResult<UndoPlan> {
        if let Some(plan) = super::undo_ops::newest_plan(repo_path) {
            return Ok(plan);
        }
        let repo = Repository::open(repo_path)?;
        Ok(undo_plan(&repo)?.0)
    }

    /// Repository operation in progress: "clean", "merge", "cherry-pick", "revert", "rebase", "bisect" or "am".
    #[allow(dead_code)]
    pub fn operation_state(repo_path: &str) -> GitResult<String> {
        let repo = Repository::open(repo_path)?;
        let s = match repo.state() {
            RepositoryState::Clean => {
                if repo.path().join(crate::git::bisect::STATE_FILE).exists() { "bisect" } else { "clean" }
            }
            RepositoryState::Merge => "merge",
            RepositoryState::CherryPick | RepositoryState::CherryPickSequence => "cherry-pick",
            RepositoryState::Revert | RepositoryState::RevertSequence => "revert",
            RepositoryState::Rebase | RepositoryState::RebaseInteractive | RepositoryState::RebaseMerge => "rebase",
            RepositoryState::Bisect => "bisect",
            RepositoryState::ApplyMailbox | RepositoryState::ApplyMailboxOrRebase => "am",
        };
        Ok(s.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn init_test_repo() -> (TempDir, String) {
        let dir = TempDir::new().unwrap();
        let path = dir.path().to_string_lossy().to_string();

        let run = |args: &[&str]| {
            std::process::Command::new("git")
                .args(args)
                .current_dir(&path)
                .output()
                .unwrap();
        };

        run(&["init"]);
        run(&["config", "user.email", "test@test.com"]);
        run(&["config", "user.name", "Test"]);

        (dir, path)
    }

    fn make_commit(path: &str, filename: &str, content: &str) {
        let file = std::path::Path::new(path).join(filename);
        std::fs::write(&file, content).unwrap();
        let run = |args: &[&str]| {
            std::process::Command::new("git")
                .args(args)
                .current_dir(path)
                .output()
                .unwrap();
        };
        run(&["add", "."]);
        run(&["commit", "-m", &format!("add {}", filename)]);
    }

    #[test]
    fn commits_range_limit_stops_the_walk() {
        let (_dir, path) = init_test_repo();
        for i in 0..5 {
            make_commit(&path, &format!("f{i}.txt"), "x\n");
        }
        let all = GitEngine::walk_commits_range(&path, "HEAD~4", "HEAD").unwrap();
        assert_eq!(all.len(), 4);
        let limited = GitEngine::walk_commits_range_limited(&path, "HEAD~4", "HEAD", Some(2)).unwrap();
        assert_eq!(limited.len(), 2);
        assert_eq!(limited[0].sha, all[0].sha);
        assert!(GitEngine::walk_commits_range_limited(&path, "HEAD~4", "HEAD", Some(0)).unwrap().is_empty());
    }

    #[test]
    fn commits_range_oldest_first_keeps_the_oldest_in_order() {
        let (_dir, path) = init_test_repo();
        for i in 0..5 {
            make_commit(&path, &format!("f{i}.txt"), "x\n");
        }
        let all = GitEngine::walk_commits_range(&path, "HEAD~4", "HEAD").unwrap();
        let oldest = GitEngine::walk_commits_range_oldest_first(&path, "HEAD~4", "HEAD", 3).unwrap();
        let expected: Vec<_> = all.iter().rev().take(3).map(|c| c.sha.clone()).collect();
        assert_eq!(oldest.iter().map(|c| c.sha.clone()).collect::<Vec<_>>(), expected);
        assert_eq!(GitEngine::walk_commits_range_oldest_first(&path, "HEAD~4", "HEAD", 99).unwrap().len(), 4);
        assert!(GitEngine::walk_commits_range_oldest_first(&path, "HEAD~4", "HEAD", 0).unwrap().is_empty());
    }

    #[test]
    fn commit_details_report_renames_with_old_path() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "old_name.txt", "line one\nline two\nline three\n");
        std::process::Command::new("git")
            .args(["mv", "old_name.txt", "new_name.txt"])
            .current_dir(&path)
            .output()
            .unwrap();
        std::process::Command::new("git")
            .args(["commit", "-m", "rename"])
            .current_dir(&path)
            .output()
            .unwrap();

        let engine = GitEngine::open_repo(&path).unwrap();
        let details = engine.get_commit_details("HEAD").unwrap();
        assert_eq!(details.changed_files.len(), 1, "rename must be a single entry");
        let change = &details.changed_files[0];
        assert_eq!(change.path, "new_name.txt");
        assert_eq!(change.status, FileStatus::Renamed("old_name.txt".to_string()));

        let patch = GitEngine::get_diff(&path, "HEAD~1", "HEAD", None).unwrap();
        assert!(patch.contains("rename from old_name.txt"), "patch: {patch}");
    }

    #[test]
    fn test_open_valid_repo() {
        let (_dir, path) = init_test_repo();
        assert!(GitEngine::open_repo(&path).is_ok());
    }

    #[test]
    fn test_open_invalid_path_fails() {
        assert!(GitEngine::open_repo("/nonexistent/path/to/repo").is_err());
    }

    #[test]
    fn test_walk_commits_empty_repo() {
        let (_dir, path) = init_test_repo();
        let engine = GitEngine::open_repo(&path).unwrap();
        let commits = engine.walk_commits(100).unwrap();
        assert_eq!(commits.len(), 0);
    }

    #[test]
    fn test_walk_commits_linear() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "a");
        make_commit(&path, "b.txt", "b");
        make_commit(&path, "c.txt", "c");

        let engine = GitEngine::open_repo(&path).unwrap();
        let commits = engine.walk_commits(100).unwrap();
        assert_eq!(commits.len(), 3);
        // Newest first
        assert!(commits[0].message_short.contains("c.txt"));
    }

    #[test]
    fn test_list_branches_empty_repo() {
        let (_dir, path) = init_test_repo();
        let engine = GitEngine::open_repo(&path).unwrap();
        let branches = engine.list_branches().unwrap();
        // No branches before first commit
        assert!(branches.is_empty());
    }

    #[test]
    fn test_list_branches_after_commit() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "a");

        let engine = GitEngine::open_repo(&path).unwrap();
        let branches = engine.list_branches().unwrap();
        assert!(!branches.is_empty());
        let head = branches.iter().find(|b| b.is_head);
        assert!(head.is_some());
    }

    #[test]
    fn test_list_tags_empty() {
        let (_dir, path) = init_test_repo();
        let engine = GitEngine::open_repo(&path).unwrap();
        let tags = engine.list_tags().unwrap();
        assert!(tags.is_empty());
    }

    #[test]
    fn tag_names_sort_by_version_newest_first() {
        let mut names = vec![
            "v1.9.2", "nightly", "v1.10.0", "release-1.9.10", "v1.0.0-rc.1", "v1.0.0",
            "v1.0.0-rc.10", "alpha", "v2", "99999999999999999999999999999999999999999999",
        ];
        names.sort_by(|a, b| compare_tag_names(a, b));
        assert_eq!(names, vec![
            "99999999999999999999999999999999999999999999", "v2", "v1.10.0", "release-1.9.10",
            "v1.9.2", "v1.0.0", "v1.0.0-rc.10", "v1.0.0-rc.1", "alpha", "nightly",
        ]);

        // Mixed pre-release labels: a consistent order, rc above beta whatever the numbers.
        let mut pre = vec!["v1.0.0-beta.20", "v1.0.0-final", "v1.0.0-rc9", "v1.0.0-rc.1", "v1.0.0-beta10"];
        pre.sort_by(|a, b| compare_tag_names(a, b));
        assert_eq!(pre, vec!["v1.0.0-rc.1", "v1.0.0-rc9", "v1.0.0-final", "v1.0.0-beta.20", "v1.0.0-beta10"]);
        for a in &pre {
            for b in &pre {
                for c in &pre {
                    use std::cmp::Ordering::Less;
                    if compare_tag_names(a, b) == Less && compare_tag_names(b, c) == Less {
                        assert_eq!(compare_tag_names(a, c), Less, "{} < {} < {}", a, b, c);
                    }
                }
            }
        }
    }

    #[test]
    fn list_tags_returns_newest_version_first() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a");
        let repo = Repository::open(&path).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        for name in ["v1.9.2", "v1.10.0", "v1.2.0"] {
            repo.tag_lightweight(name, head.as_object(), false).unwrap();
        }
        let engine = GitEngine::open_repo(&path).unwrap();
        let names: Vec<String> = engine.list_tags().unwrap().into_iter().map(|t| t.name).collect();
        assert_eq!(names, vec!["v1.10.0", "v1.9.2", "v1.2.0"]);
    }

    #[test]
    fn test_list_stashes_empty() {
        let (_dir, path) = init_test_repo();
        let mut engine = GitEngine::open_repo(&path).unwrap();
        let stashes = engine.list_stashes().unwrap();
        assert!(stashes.is_empty());
    }

    #[test]
    fn test_get_commit_details() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "hello.txt", "hello");

        let engine = GitEngine::open_repo(&path).unwrap();
        let commits = engine.walk_commits(1).unwrap();
        assert_eq!(commits.len(), 1);

        let details = engine.get_commit_details(&commits[0].sha).unwrap();
        assert_eq!(details.sha, commits[0].sha);
        assert_eq!(details.changed_files.len(), 1);
        assert_eq!(details.changed_files[0].path, "hello.txt");
        assert!(matches!(details.changed_files[0].status, FileStatus::Added));
    }

    #[test]
    fn test_get_status_clean_repo() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "hello");
        let status = GitEngine::get_status(&path).unwrap();
        assert!(status.staged.is_empty());
        assert!(status.unstaged.is_empty());
        assert!(status.untracked.is_empty());
    }

    #[test]
    fn test_get_status_with_changes() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "hello");

        // unstaged modification
        std::fs::write(format!("{}/a.txt", path), "modified").unwrap();
        // new untracked file
        std::fs::write(format!("{}/b.txt", path), "new").unwrap();
        // staged new file
        std::fs::write(format!("{}/c.txt", path), "staged").unwrap();
        std::process::Command::new("git")
            .args(["-C", &path, "add", "c.txt"])
            .output().unwrap();

        let status = GitEngine::get_status(&path).unwrap();
        assert_eq!(status.staged.len(), 1, "should have 1 staged file");
        assert_eq!(status.staged[0].path, "c.txt");
        assert!(matches!(status.staged[0].status, FileStatus::Added));
        assert_eq!(status.unstaged.len(), 1, "should have 1 unstaged file");
        assert_eq!(status.unstaged[0].path, "a.txt");
        assert!(status.untracked.contains(&"b.txt".to_string()));
    }

    #[test]
    fn test_stage_unstage_file() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "hello");

        std::fs::write(format!("{}/b.txt", path), "new file").unwrap();
        GitEngine::stage_file(&path, "b.txt").unwrap();

        let status = GitEngine::get_status(&path).unwrap();
        assert!(status.staged.iter().any(|f| f.path == "b.txt"), "b.txt should be staged");

        GitEngine::unstage_file(&path, "b.txt").unwrap();
        let status2 = GitEngine::get_status(&path).unwrap();
        assert!(!status2.staged.iter().any(|f| f.path == "b.txt"), "b.txt should not be staged");
        assert!(status2.untracked.contains(&"b.txt".to_string()), "b.txt should be untracked");
    }

    #[test]
    fn a_failed_head_undo_after_stashing_puts_the_local_changes_back() {
        let (_dir, path) = init_test_repo();
        let git = |args: &[&str]| {
            let out = std::process::Command::new("git").args(["-c", "user.name=T", "-c", "user.email=t@t.com"]).args(args).current_dir(&path).output().unwrap();
            assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
        };
        make_commit(&path, "a.txt", "main version\n");
        git(&["checkout", "-q", "-b", "topic"]);
        std::fs::write(format!("{}/a.txt", path), "topic version\n").unwrap();
        git(&["commit", "-q", "-am", "topic"]);
        git(&["checkout", "-q", "-"]);
        git(&["checkout", "-q", "topic"]);
        std::fs::write(format!("{}/a.txt", path), "local edit\n").unwrap();
        assert!(GitEngine::describe_undo(&path).unwrap().requires_stash, "the undo would overwrite the local edit");

        // The HEAD undo itself fails once the changes are stashed (simulated): they must come back.
        let err = GitEngine::undo_with(&path, true, |_, _, _| Err(git_err("simulated failure"))).unwrap_err().to_string();
        assert!(err.contains("simulated failure"), "{err}");
        assert_eq!(std::fs::read_to_string(format!("{}/a.txt", path)).unwrap().replace("\r\n", "\n"), "local edit\n");
        let stashes = std::process::Command::new("git").args(["stash", "list"]).current_dir(&path).output().unwrap();
        assert!(stashes.stdout.is_empty(), "nothing is left in the stash list");
        let head = std::process::Command::new("git").args(["rev-parse", "--abbrev-ref", "HEAD"]).current_dir(&path).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&head.stdout).trim(), "topic", "the failed undo moved nothing");
    }

    #[test]
    fn test_discard_changes() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "original");

        std::fs::write(format!("{}/a.txt", path), "modified").unwrap();
        let status = GitEngine::get_status(&path).unwrap();
        assert!(!status.unstaged.is_empty(), "should have unstaged changes");

        GitEngine::discard_changes(&path, "a.txt", false).unwrap();
        let content = std::fs::read_to_string(format!("{}/a.txt", path)).unwrap();
        assert_eq!(content, "original", "file should be restored to original content");
    }

    #[test]
    fn test_stage_hunk() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "line1\nline2\nline3\n");

        // Modify the file
        std::fs::write(format!("{}/a.txt", path), "line1\nMODIFIED\nline3\n").unwrap();

        // Stage hunk 0
        GitEngine::stage_hunk(&path, "a.txt", 0).unwrap();

        let status = GitEngine::get_status(&path).unwrap();
        assert!(
            status.staged.iter().any(|f| f.path == "a.txt"),
            "a.txt should be staged after stage_hunk"
        );
    }

    #[test]
    fn test_create_commit() {
        let (_dir, path) = init_test_repo();
        // Stage a file, then commit
        std::fs::write(format!("{}/a.txt", path), "hello").unwrap();
        GitEngine::stage_file(&path, "a.txt").unwrap();
        let sha = GitEngine::create_commit(&path, "first commit", false, false, false).unwrap();
        assert_eq!(sha.len(), 40, "SHA should be 40 chars");

        let repo = git2::Repository::open(&path).unwrap();
        let msg = repo.head().unwrap().peel_to_commit().unwrap().message().unwrap().to_string();
        assert!(msg.contains("first commit"));
    }

    #[test]
    fn test_amend_commit() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "hello");

        // Amend with new message
        let _sha = GitEngine::create_commit(&path, "amended message", true, false, false).unwrap();

        let repo = git2::Repository::open(&path).unwrap();
        let msg = repo.head().unwrap().peel_to_commit().unwrap().message().unwrap().to_string();
        assert!(msg.contains("amended message"), "commit message should be amended");
    }

    // ── Task 6 tests ────────────────────────────────────────────────────────

    #[test]
    fn test_branch_crud() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "x");

        GitEngine::create_branch(&path, "feature-x", None).unwrap();
        let repo = git2::Repository::open(&path).unwrap();
        assert!(repo.find_branch("feature-x", git2::BranchType::Local).is_ok());

        GitEngine::rename_branch(&path, "feature-x", "feature-y").unwrap();
        assert!(repo.find_branch("feature-y", git2::BranchType::Local).is_ok());

        GitEngine::delete_branch(&path, "feature-y", false).unwrap();
        assert!(repo.find_branch("feature-y", git2::BranchType::Local).is_err());
    }

    #[test]
    fn test_checkout_branch() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "x");
        std::process::Command::new("git").args(["-C", &path, "branch", "other"]).output().unwrap();

        GitEngine::checkout(&path, "other").unwrap();
        let repo = git2::Repository::open(&path).unwrap();
        assert_eq!(repo.head().unwrap().shorthand().unwrap(), "other");
    }

    // ── Task 7 tests ────────────────────────────────────────────────────────

    #[test]
    fn test_merge_simple() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "base");

        // Create feature branch with a new file
        std::process::Command::new("git").args(["-C", &path, "checkout", "-b", "feature"]).output().unwrap();
        make_commit(&path, "b.txt", "feature file");

        // Get back to main/master
        let main_branch = {
            let repo = git2::Repository::open(&path).unwrap();
            if repo.find_branch("main", git2::BranchType::Local).is_ok() { "main" } else { "master" }
        };
        std::process::Command::new("git").args(["-C", &path, "checkout", main_branch]).output().unwrap();

        let result = GitEngine::merge(&path, "feature", None, false).unwrap();
        assert!(result.success, "merge should succeed");
        assert!(result.conflicts.is_empty(), "should have no conflicts");
    }

    // ── Task 8 tests ────────────────────────────────────────────────────────

    #[test]
    fn test_cherry_pick() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "base");

        // Create a side branch with a unique commit
        std::process::Command::new("git").args(["-C", &path, "checkout", "-b", "side"]).output().unwrap();
        make_commit(&path, "side.txt", "side content");
        let sha_out = std::process::Command::new("git")
            .args(["-C", &path, "rev-parse", "HEAD"])
            .output().unwrap();
        let sha = String::from_utf8_lossy(&sha_out.stdout).trim().to_string();

        // Back to main/master
        std::process::Command::new("git").args(["-C", &path, "checkout", "-"]).output().unwrap();

        GitEngine::cherry_pick(&path, &sha).unwrap();
        assert!(std::path::Path::new(&format!("{}/side.txt", path)).exists(),
            "cherry-picked file should exist");
    }

    // ── Task 9 tests ────────────────────────────────────────────────────────

    #[test]
    fn test_stash_workflow() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "original");

        // Modify file and stash
        std::fs::write(format!("{}/a.txt", path), "modified").unwrap();
        GitEngine::stash_create(&path, Some("test stash"), false, false).unwrap();

        // Workdir should be clean (restored to original)
        let content = std::fs::read_to_string(format!("{}/a.txt", path)).unwrap();
        assert_eq!(content, "original", "stash should restore working tree");

        // Pop stash — modification comes back
        GitEngine::stash_pop(&path, 0).unwrap();
        let content = std::fs::read_to_string(format!("{}/a.txt", path)).unwrap();
        assert_eq!(content, "modified", "pop should restore modification");
    }

    // ── Task 10 tests ───────────────────────────────────────────────────────

    #[test]
    fn test_create_delete_tag() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "x");

        let sha_out = std::process::Command::new("git")
            .args(["-C", &path, "rev-parse", "HEAD"])
            .output().unwrap();
        let sha = String::from_utf8_lossy(&sha_out.stdout).trim().to_string();

        GitEngine::create_tag(&path, "v1.0.0", &sha, Some("Release 1.0"), None).unwrap();
        let repo = git2::Repository::open(&path).unwrap();
        assert!(repo.find_reference("refs/tags/v1.0.0").is_ok(), "tag should exist");

        GitEngine::delete_tag(&path, "v1.0.0").unwrap();
        assert!(repo.find_reference("refs/tags/v1.0.0").is_err(), "tag should be deleted");
    }

    #[test]
    fn test_get_diff() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "line1\nline2\n");

        let sha_out = std::process::Command::new("git")
            .args(["-C", &path, "rev-parse", "HEAD"])
            .output().unwrap();
        let sha = String::from_utf8_lossy(&sha_out.stdout).trim().to_string();

        // Diff of initial commit (from empty tree)
        let diff = GitEngine::get_diff(&path, "", &sha, None).unwrap();
        assert!(diff.contains("+line1"), "diff should contain added lines");
        assert!(diff.contains("+line2"), "diff should contain added lines");
    }

    #[test]
    fn test_get_reflog() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "x");
        make_commit(&path, "b.txt", "y");

        let entries = GitEngine::get_reflog(&path, 10).unwrap();
        assert!(!entries.is_empty(), "should have reflog entries");
        assert_eq!(entries[0].sha.len(), 40, "SHA should be 40 chars");
    }

    // ── Safety / correctness regression tests ───────────────────────────────

    fn git(path: &str, args: &[&str]) -> String {
        let out = std::process::Command::new("git").args(args).current_dir(path).output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn read(path: &str, file: &str) -> String {
        std::fs::read_to_string(format!("{}/{}", path, file)).unwrap()
    }

    fn head_sha(path: &str) -> String {
        git(path, &["rev-parse", "HEAD"])
    }

    fn init_main_repo() -> (TempDir, String) {
        let dir = TempDir::new().unwrap();
        let path = dir.path().to_string_lossy().to_string();
        git(&path, &["init", "--initial-branch=main"]);
        git(&path, &["config", "user.email", "test@test.com"]);
        git(&path, &["config", "user.name", "Test"]);
        git(&path, &["config", "core.autocrlf", "false"]);
        (dir, path)
    }

    /// base: file.txt="base", other.txt="other"; feature: file.txt="feature"; main: file.txt="main".
    fn diverged_repo() -> (TempDir, String) {
        let (dir, path) = init_main_repo();
        std::fs::write(format!("{}/other.txt", path), "other\n").unwrap();
        make_commit(&path, "file.txt", "base\n");
        git(&path, &["checkout", "-b", "feature"]);
        make_commit(&path, "file.txt", "feature\n");
        git(&path, &["checkout", "main"]);
        make_commit(&path, "file.txt", "main\n");
        (dir, path)
    }

    /// seed repo pushed to a bare remote, then cloned twice (a, b).
    fn remote_setup() -> (TempDir, String, String, String) {
        let root = TempDir::new().unwrap();
        let r = root.path().to_string_lossy().to_string();
        let seed = format!("{}/seed", r);
        std::fs::create_dir_all(&seed).unwrap();
        git(&seed, &["init", "--initial-branch=main"]);
        git(&seed, &["config", "user.email", "s@s.com"]);
        git(&seed, &["config", "user.name", "Seed"]);
        make_commit(&seed, "a.txt", "a\n");
        git(&seed, &["checkout", "-b", "feature"]);
        make_commit(&seed, "feat.txt", "feat\n");
        git(&seed, &["checkout", "main"]);
        let remote = format!("{}/remote.git", r);
        git(&r, &["clone", "--bare", &seed, &remote]);
        let a = format!("{}/a", r);
        let b = format!("{}/b", r);
        git(&r, &["-c", "core.autocrlf=false", "clone", &remote, &a]);
        git(&r, &["-c", "core.autocrlf=false", "clone", &remote, &b]);
        for c in [&a, &b] {
            git(c, &["config", "core.autocrlf", "false"]);
            git(c, &["config", "user.email", "c@c.com"]);
            git(c, &["config", "user.name", "Cloner"]);
        }
        (root, remote, a, b)
    }

    #[test]
    fn test_ff_merge_refuses_dirty_tree() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "base\n");
        let base = head_sha(&path);
        git(&path, &["checkout", "-b", "feature"]);
        make_commit(&path, "a.txt", "feature\n");
        git(&path, &["checkout", "main"]);
        std::fs::write(format!("{}/a.txt", path), "local edit\n").unwrap();

        let err = GitEngine::merge(&path, "feature", None, false).unwrap_err().to_string();
        assert!(err.contains("would be overwritten") && err.contains("a.txt"), "{}", err);
        assert_eq!(read(&path, "a.txt"), "local edit\n", "local work must survive");
        assert_eq!(head_sha(&path), base, "branch must not move");
    }

    #[test]
    fn test_ff_merge_keeps_unrelated_local_changes() {
        let (_dir, path) = init_main_repo();
        std::fs::write(format!("{}/b.txt", path), "b\n").unwrap();
        make_commit(&path, "a.txt", "base\n");
        git(&path, &["checkout", "-b", "feature"]);
        make_commit(&path, "a.txt", "feature\n");
        let feature = head_sha(&path);
        git(&path, &["checkout", "main"]);
        std::fs::write(format!("{}/b.txt", path), "local b\n").unwrap();

        let result = GitEngine::merge(&path, "feature", None, false).unwrap();
        assert!(result.success);
        assert_eq!(head_sha(&path), feature);
        assert_eq!(read(&path, "a.txt"), "feature\n");
        assert_eq!(read(&path, "b.txt"), "local b\n");
    }

    #[test]
    fn test_merge_conflict_status_then_complete() {
        let (_dir, path) = diverged_repo();
        let result = GitEngine::merge(&path, "feature", None, false).unwrap();
        assert!(!result.success);
        assert_eq!(result.conflicts.len(), 1);
        assert_eq!(result.message, "Merge conflict in 1 file: file.txt");

        let status = GitEngine::get_status(&path).unwrap();
        assert_eq!(status.conflicted, vec!["file.txt".to_string()]);
        assert!(!status.staged.iter().any(|f| f.path == "file.txt"));
        assert!(!status.unstaged.iter().any(|f| f.path == "file.txt"));
        assert!(GitEngine::is_in_merge_state(&path).unwrap());
        assert!(GitEngine::complete_merge(&path, None, false).is_err(), "unresolved conflicts must block");

        GitEngine::resolve_conflict(&path, "file.txt", ConflictStrategy::Theirs).unwrap();
        GitEngine::complete_merge(&path, None, false).unwrap();

        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.state(), RepositoryState::Clean, "MERGE_HEAD must be cleaned up");
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.parent_count(), 2);
        assert!(head.message().unwrap().contains("Merge branch 'feature'"));
        assert_eq!(read(&path, "file.txt"), "feature\n");
    }

    #[test]
    fn test_create_commit_concludes_merge() {
        let (_dir, path) = diverged_repo();
        GitEngine::merge(&path, "feature", None, false).unwrap();
        GitEngine::resolve_conflict(&path, "file.txt", ConflictStrategy::Both).unwrap();
        assert_eq!(read(&path, "file.txt"), "main\nfeature\n");
        GitEngine::create_commit(&path, "merged by hand", false, false, false).unwrap();
        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.state(), RepositoryState::Clean);
        assert_eq!(repo.head().unwrap().peel_to_commit().unwrap().parent_count(), 2);
    }

    #[test]
    fn test_merge_abort_keeps_unrelated_changes() {
        let (_dir, path) = diverged_repo();
        std::fs::write(format!("{}/other.txt", path), "local other\n").unwrap();
        let result = GitEngine::merge(&path, "feature", None, false).unwrap();
        assert!(!result.success);
        GitEngine::abort_merge(&path).unwrap();

        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.state(), RepositoryState::Clean);
        assert_eq!(read(&path, "file.txt"), "main\n");
        assert_eq!(read(&path, "other.txt"), "local other\n");
        assert!(GitEngine::get_status(&path).unwrap().conflicted.is_empty());
    }

    #[test]
    fn test_cherry_pick_conflict_keeps_state_and_author() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "f.txt", "base\n");
        git(&path, &["checkout", "-b", "side"]);
        std::fs::write(format!("{}/f.txt", path), "side\n").unwrap();
        git(&path, &["-c", "user.name=Side Author", "-c", "user.email=side@x.com", "commit", "-am", "side change"]);
        let side = head_sha(&path);
        git(&path, &["checkout", "main"]);
        make_commit(&path, "f.txt", "main\n");

        let err = GitEngine::cherry_pick(&path, &side[..8]).unwrap_err().to_string();
        assert!(err.contains("conflict") && err.contains("f.txt"), "{}", err);
        {
            let repo = Repository::open(&path).unwrap();
            assert_eq!(repo.state(), RepositoryState::CherryPick);
        }
        assert_eq!(GitEngine::get_status(&path).unwrap().conflicted, vec!["f.txt".to_string()]);
        assert!(GitEngine::is_in_merge_state(&path).unwrap());

        GitEngine::resolve_conflict(&path, "f.txt", ConflictStrategy::Theirs).unwrap();
        GitEngine::create_commit(&path, "side change", false, false, false).unwrap();

        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.state(), RepositoryState::Clean);
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.parent_count(), 1);
        assert_eq!(head.author().name(), Some("Side Author"));
        assert_eq!(head.committer().name(), Some("Test"));
    }

    #[test]
    fn test_cherry_pick_keeps_original_author() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "base\n");
        git(&path, &["checkout", "-b", "side"]);
        std::fs::write(format!("{}/s.txt", path), "s\n").unwrap();
        git(&path, &["add", "."]);
        git(&path, &["-c", "user.name=Orig", "-c", "user.email=o@x.com", "commit", "-m", "side"]);
        let side = head_sha(&path);
        git(&path, &["checkout", "main"]);
        GitEngine::cherry_pick(&path, &side).unwrap();
        let repo = Repository::open(&path).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.author().name(), Some("Orig"));
    }

    #[test]
    fn test_stage_all_with_deletion() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a");
        make_commit(&path, "b.txt", "b");
        std::fs::remove_file(format!("{}/b.txt", path)).unwrap();
        std::fs::write(format!("{}/c.txt", path), "c").unwrap();
        GitEngine::stage_all(&path).unwrap();
        let status = GitEngine::get_status(&path).unwrap();
        assert!(status.staged.iter().any(|f| f.path == "b.txt" && f.status == FileStatus::Deleted));
        assert!(status.staged.iter().any(|f| f.path == "c.txt" && f.status == FileStatus::Added));
        assert!(status.unstaged.is_empty());
    }

    #[test]
    fn test_stage_file_deleted() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a");
        make_commit(&path, "b.txt", "b");
        std::fs::remove_file(format!("{}/a.txt", path)).unwrap();
        GitEngine::stage_file(&path, "a.txt").unwrap();
        let status = GitEngine::get_status(&path).unwrap();
        assert!(status.staged.iter().any(|f| f.path == "a.txt" && f.status == FileStatus::Deleted));
        assert!(status.unstaged.is_empty());
    }

    #[test]
    fn test_stage_lines_partial() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n");
        std::fs::write(format!("{}/a.txt", path), "1\nA\n2\n3\n4\n6\n7\n8\n9\n10\nB\n").unwrap();

        // Added line "A" is line 2 of the working file.
        GitEngine::stage_lines(&path, "a.txt", &LineSelection { added: vec![(2, 2)], removed: vec![] }).unwrap();
        assert_eq!(git(&path, &["show", ":a.txt"]), "1\nA\n2\n3\n4\n5\n6\n7\n8\n9\n10");

        // Removed line "5" is line 6 of the (updated) index file.
        GitEngine::stage_lines(&path, "a.txt", &LineSelection { added: vec![], removed: vec![(6, 6)] }).unwrap();
        assert_eq!(git(&path, &["show", ":a.txt"]), "1\nA\n2\n3\n4\n6\n7\n8\n9\n10");

        assert_eq!(read(&path, "a.txt"), "1\nA\n2\n3\n4\n6\n7\n8\n9\n10\nB\n", "workdir untouched");
        let status = GitEngine::get_status(&path).unwrap();
        assert!(status.staged.iter().any(|f| f.path == "a.txt"));
        assert!(status.unstaged.iter().any(|f| f.path == "a.txt"), "line B stays unstaged");
    }

    #[test]
    fn test_stage_hunk_second_hunk_and_untracked() {
        let (_dir, path) = init_main_repo();
        let original: String = (1..=20).map(|i| format!("{}\n", i)).collect();
        make_commit(&path, "a.txt", &original);
        let modified: String = (1..=20)
            .map(|i| match i {
                2 => "two\n".to_string(),
                19 => "nineteen\n".to_string(),
                _ => format!("{}\n", i),
            })
            .collect();
        std::fs::write(format!("{}/a.txt", path), &modified).unwrap();

        let engine = GitEngine::open_repo(&path).unwrap();
        let hunks = engine.get_commit_hunks(WIP_SHA, "a.txt").unwrap();
        assert_eq!(hunks.iter().filter(|h| !h.staged).count(), 2);

        GitEngine::stage_hunk(&path, "a.txt", 1).unwrap();
        let staged = git(&path, &["show", ":a.txt"]);
        assert!(staged.contains("nineteen") && !staged.contains("two"), "{}", staged);

        std::fs::write(format!("{}/new.txt", path), "hello\n").unwrap();
        GitEngine::stage_hunk(&path, "new.txt", 0).unwrap();
        let status = GitEngine::get_status(&path).unwrap();
        assert!(status.staged.iter().any(|f| f.path == "new.txt" && f.status == FileStatus::Added));
    }

    #[test]
    fn test_wip_details_lists_working_changes() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a\n");
        std::fs::write(format!("{}/a.txt", path), "changed\n").unwrap();
        std::fs::write(format!("{}/n.txt", path), "new\n").unwrap();
        let engine = GitEngine::open_repo(&path).unwrap();
        let details = engine.get_commit_details(WIP_SHA).unwrap();
        assert_eq!(details.changed_files.len(), 2);
    }

    #[test]
    fn test_checkout_remote_branch_creates_tracking_branch() {
        let (_root, _remote, a, _b) = remote_setup();
        GitEngine::checkout(&a, "origin/feature").unwrap();
        let repo = Repository::open(&a).unwrap();
        let head = repo.head().unwrap();
        assert_eq!(head.name(), Some("refs/heads/feature"));
        let branch = repo.find_branch("feature", BranchType::Local).unwrap();
        assert_eq!(branch.upstream().unwrap().name().unwrap(), Some("origin/feature"));
        assert!(std::path::Path::new(&format!("{}/feat.txt", a)).exists());

        // Second time: the existing local branch is reused.
        GitEngine::checkout(&a, "main").unwrap();
        GitEngine::checkout(&a, "origin/feature").unwrap();
        assert_eq!(Repository::open(&a).unwrap().head().unwrap().name(), Some("refs/heads/feature"));
    }

    #[test]
    fn test_checkout_refuses_to_overwrite_local_changes() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "base\n");
        git(&path, &["checkout", "-b", "other"]);
        make_commit(&path, "a.txt", "other\n");
        git(&path, &["checkout", "main"]);
        std::fs::write(format!("{}/a.txt", path), "mine\n").unwrap();
        let err = GitEngine::checkout(&path, "other").unwrap_err().to_string();
        assert!(err.contains("would be overwritten"), "{}", err);
        assert_eq!(read(&path, "a.txt"), "mine\n");
        assert_eq!(git(&path, &["symbolic-ref", "--short", "HEAD"]), "main");
    }

    #[test]
    fn checkout_with_stash_leaves_or_brings_the_changes() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "base\n");
        git(&path, &["checkout", "-b", "other"]);
        make_commit(&path, "b.txt", "other\n");
        git(&path, &["checkout", "main"]);
        std::fs::write(format!("{}/a.txt", path), "mine\n").unwrap();
        std::fs::write(format!("{}/new.txt", path), "untracked\n").unwrap();

        // Left behind: clean checkout, the changes wait in stash@{0}.
        assert_eq!(GitEngine::checkout_with_stash(&path, "other", false).unwrap(), None);
        assert_eq!(git(&path, &["symbolic-ref", "--short", "HEAD"]), "other");
        assert_eq!(read(&path, "a.txt"), "base\n");
        assert!(!std::path::Path::new(&format!("{}/new.txt", path)).exists());
        assert!(git(&path, &["stash", "list"]).contains("Before checking out other"));

        // Brought along: popped onto the target, no stash left.
        git(&path, &["stash", "pop"]);
        assert_eq!(GitEngine::checkout_with_stash(&path, "main", true).unwrap(), None);
        assert_eq!(git(&path, &["symbolic-ref", "--short", "HEAD"]), "main");
        assert_eq!(read(&path, "a.txt"), "mine\n");
        assert_eq!(read(&path, "new.txt"), "untracked\n");
        assert_eq!(git(&path, &["stash", "list"]), "");
    }

    #[test]
    fn checkout_with_stash_restores_the_changes_when_the_checkout_fails() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "base\n");
        std::fs::write(format!("{}/a.txt", path), "mine\n").unwrap();
        assert!(GitEngine::checkout_with_stash(&path, "no-such-branch", true).is_err());
        assert_eq!(read(&path, "a.txt"), "mine\n");
        assert_eq!(git(&path, &["stash", "list"]), "");
    }

    #[test]
    fn test_pull_fast_forward_from_local_bare_remote() {
        let (_root, _remote, a, b) = remote_setup();
        make_commit(&b, "b.txt", "from b\n");
        GitEngine::push(&b, None, None, false).unwrap();
        let b_head = head_sha(&b);

        std::fs::write(format!("{}/untracked.txt", a), "keep\n").unwrap();
        GitEngine::pull(&a, None, false, false).unwrap();
        assert_eq!(head_sha(&a), b_head);
        assert_eq!(read(&a, "b.txt"), "from b\n");
        assert_eq!(read(&a, "untracked.txt"), "keep\n");
    }

    #[test]
    fn test_pull_merge_conflict_leaves_merge_state() {
        let (_root, _remote, a, b) = remote_setup();
        make_commit(&b, "a.txt", "b version\n");
        GitEngine::push(&b, None, None, false).unwrap();
        make_commit(&a, "a.txt", "a version\n");

        let err = GitEngine::pull(&a, None, false, false).unwrap_err().to_string();
        assert!(err.contains("Merge conflict in 1 file: a.txt"), "{}", err);
        assert!(GitEngine::is_in_merge_state(&a).unwrap());
        GitEngine::resolve_conflict(&a, "a.txt", ConflictStrategy::Ours).unwrap();
        GitEngine::complete_merge(&a, None, false).unwrap();
        let repo = Repository::open(&a).unwrap();
        assert_eq!(repo.head().unwrap().peel_to_commit().unwrap().parent_count(), 2);
    }

    #[test]
    fn test_pull_rebase_from_local_bare_remote() {
        let (_root, _remote, a, b) = remote_setup();
        make_commit(&b, "b.txt", "b\n");
        GitEngine::push(&b, None, None, false).unwrap();
        let b_head = head_sha(&b);
        make_commit(&a, "c.txt", "c\n");

        GitEngine::pull(&a, None, true, false).unwrap();
        let repo = Repository::open(&a).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.parent_id(0).unwrap().to_string(), b_head);
        assert_eq!(repo.state(), RepositoryState::Clean);
    }

    #[test]
    fn test_push_and_non_fast_forward_rejection() {
        let (_root, remote, a, b) = remote_setup();
        make_commit(&a, "x.txt", "x\n");
        GitEngine::push(&a, Some("origin"), Some("main"), false).unwrap();
        assert_eq!(git(&remote, &["rev-parse", "main"]), head_sha(&a));

        make_commit(&b, "y.txt", "y\n");
        let err = GitEngine::push(&b, None, None, false);
        assert!(err.is_err(), "non fast-forward push must fail");
        assert_eq!(git(&remote, &["rev-parse", "main"]), head_sha(&a), "remote unchanged");

        // Force-with-lease: b has not seen a's commit, so overwriting it is refused.
        let err = GitEngine::push(&b, None, None, true).unwrap_err().to_string();
        assert!(err.contains("Force push refused"), "{}", err);
        assert_eq!(git(&remote, &["rev-parse", "main"]), head_sha(&a), "remote unchanged");

        GitEngine::fetch(&b, None).unwrap();
        GitEngine::push(&b, None, None, true).unwrap();
        assert_eq!(git(&remote, &["rev-parse", "main"]), head_sha(&b), "force push succeeds once fetched");
    }

    #[test]
    fn test_push_new_branch_sets_upstream() {
        let (_root, remote, a, _b) = remote_setup();
        git(&a, &["checkout", "-b", "topic"]);
        make_commit(&a, "t.txt", "t\n");
        GitEngine::push(&a, None, None, false).unwrap();
        assert_eq!(git(&remote, &["rev-parse", "topic"]), head_sha(&a));
        let repo = Repository::open(&a).unwrap();
        let branch = repo.find_branch("topic", BranchType::Local).unwrap();
        assert_eq!(branch.upstream().unwrap().name().unwrap(), Some("origin/topic"));
    }

    #[test]
    fn test_walk_commits_unborn_with_changes_has_rootless_wip() {
        let (_dir, path) = init_test_repo();
        std::fs::write(format!("{}/a.txt", path), "a").unwrap();
        let engine = GitEngine::open_repo(&path).unwrap();
        let commits = engine.walk_commits(100).unwrap();
        assert_eq!(commits.len(), 1);
        assert_eq!(commits[0].sha, WIP_SHA);
        assert!(commits[0].parents.is_empty());
        let status = GitEngine::get_status(&path).unwrap();
        assert_eq!(status.untracked, vec!["a.txt".to_string()]);
    }

    #[test]
    fn test_walk_commits_detached_head_and_tags() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a");
        make_commit(&path, "b.txt", "b");
        git(&path, &["checkout", "--detach"]);
        make_commit(&path, "c.txt", "c");
        let detached = head_sha(&path);
        git(&path, &["tag", "only-tag"]);
        git(&path, &["checkout", "main"]);
        git(&path, &["checkout", "--detach"]);
        make_commit(&path, "d.txt", "d");
        let detached2 = head_sha(&path);

        let engine = GitEngine::open_repo(&path).unwrap();
        let commits = engine.walk_commits(100).unwrap();
        let shas: Vec<&str> = commits.iter().map(|c| c.sha.as_str()).collect();
        assert!(shas.contains(&detached.as_str()), "tag-only commit must be listed");
        assert!(shas.contains(&detached2.as_str()), "detached HEAD commit must be listed");
        assert_eq!(commits.len(), 4);
    }

    #[test]
    fn test_amend_keeps_author() {
        let (_dir, path) = init_main_repo();
        std::fs::write(format!("{}/a.txt", path), "a").unwrap();
        git(&path, &["add", "."]);
        git(&path, &["-c", "user.name=Original", "-c", "user.email=orig@x.com", "commit", "-m", "first"]);

        GitEngine::create_commit(&path, "reworded", true, false, false).unwrap();
        let repo = Repository::open(&path).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.message(), Some("reworded"));
        assert_eq!(head.author().name(), Some("Original"));
        assert_eq!(head.committer().name(), Some("Test"));
    }

    #[test]
    fn test_create_tag_and_branch_accept_revisions() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a");
        make_commit(&path, "b.txt", "b");
        GitEngine::create_tag(&path, "v1", "HEAD", None, None).unwrap();
        GitEngine::create_branch(&path, "prev", Some("HEAD~1")).unwrap();
        assert_eq!(git(&path, &["rev-parse", "v1"]), head_sha(&path));
        assert_eq!(git(&path, &["rev-parse", "prev"]), git(&path, &["rev-parse", "HEAD~1"]));
    }

    #[test]
    fn test_list_branches_is_head_uses_checked_out_branch() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a");
        git(&path, &["branch", "same-target"]);
        let engine = GitEngine::open_repo(&path).unwrap();
        let heads: Vec<String> = engine
            .list_branches()
            .unwrap()
            .into_iter()
            .filter(|b| b.is_head)
            .map(|b| b.name)
            .collect();
        assert_eq!(heads, vec!["main".to_string()]);
    }

    #[test]
    fn test_undo_checkout_returns_to_previous_branch() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a");
        let main_sha = head_sha(&path);
        git(&path, &["checkout", "-b", "other"]);
        make_commit(&path, "b.txt", "b");
        GitEngine::checkout(&path, "main").unwrap();
        GitEngine::checkout(&path, "other").unwrap();
        GitEngine::undo_last_operation(&path).unwrap();
        assert_eq!(git(&path, &["symbolic-ref", "--short", "HEAD"]), "main");
        assert_eq!(head_sha(&path), main_sha);
        assert_ne!(git(&path, &["rev-parse", "other"]), main_sha, "other branch untouched");
    }

    #[test]
    fn test_rebase_onto_branch() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a");
        git(&path, &["checkout", "-b", "topic"]);
        make_commit(&path, "t.txt", "t");
        git(&path, &["checkout", "main"]);
        make_commit(&path, "m.txt", "m");
        let main_sha = head_sha(&path);
        git(&path, &["checkout", "topic"]);
        let result = GitEngine::rebase(&path, "main").unwrap();
        assert!(result.success);
        let repo = Repository::open(&path).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.parent_id(0).unwrap().to_string(), main_sha);
    }

    #[test]
    fn test_rebase_onto_commit_sha() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a");
        git(&path, &["checkout", "-b", "topic"]);
        make_commit(&path, "t.txt", "t");
        git(&path, &["checkout", "main"]);
        make_commit(&path, "m.txt", "m");
        let target = head_sha(&path);
        make_commit(&path, "n.txt", "n");
        git(&path, &["checkout", "topic"]);
        let result = GitEngine::rebase(&path, &target).unwrap();
        assert!(result.success);
        let repo = Repository::open(&path).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.parent_id(0).unwrap().to_string(), target);
        assert_eq!(repo.head().unwrap().name(), Some("refs/heads/topic"));
    }

    #[test]
    fn test_rebase_onto_unknown_revision_fails() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a");
        assert!(GitEngine::rebase(&path, "no-such-thing").is_err());
    }

    #[test]
    fn test_rebase_conflict_continue() {
        let (_dir, path) = diverged_repo();
        git(&path, &["checkout", "feature"]);
        let result = GitEngine::rebase(&path, "main").unwrap();
        assert!(!result.success);
        assert_eq!(result.conflicts.len(), 1);
        assert!(!GitEngine::is_in_merge_state(&path).unwrap(), "rebase is not a merge");
        GitEngine::resolve_conflict(&path, "file.txt", ConflictStrategy::Theirs).unwrap();
        GitEngine::continue_rebase(&path).unwrap();
        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.state(), RepositoryState::Clean);
        assert_eq!(repo.head().unwrap().name(), Some("refs/heads/feature"));
    }

    #[test]
    fn test_delete_branch_requires_force_when_unmerged() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a");
        git(&path, &["branch", "merged"]);
        git(&path, &["checkout", "-b", "unmerged"]);
        make_commit(&path, "u.txt", "u");
        git(&path, &["checkout", "main"]);

        let err = GitEngine::delete_branch(&path, "unmerged", false).unwrap_err().to_string();
        assert_eq!(err, "Branch 'unmerged' is not fully merged. Use force delete to discard its commits.");
        GitEngine::delete_branch(&path, "unmerged", true).unwrap();
        GitEngine::delete_branch(&path, "merged", false).unwrap();

        let err = GitEngine::delete_branch(&path, "main", true).unwrap_err().to_string();
        assert!(err.contains("currently checked out"), "{}", err);
        let repo = Repository::open(&path).unwrap();
        assert!(repo.find_branch("unmerged", BranchType::Local).is_err());
        assert!(repo.find_branch("merged", BranchType::Local).is_err());
        assert!(repo.find_branch("main", BranchType::Local).is_ok());
    }

    /// Fake gpg printing a fixed armored signature.
    fn fake_gpg(dir: &std::path::Path) -> String {
        #[cfg(windows)]
        {
            let p = dir.join("fakegpg.bat");
            std::fs::write(
                &p,
                "@echo off\r\necho -----BEGIN PGP SIGNATURE-----\r\necho.\r\necho ZmFrZQ==\r\necho -----END PGP SIGNATURE-----\r\nexit /b 0\r\n",
            )
            .unwrap();
            p.to_string_lossy().to_string()
        }
        #[cfg(not(windows))]
        {
            use std::os::unix::fs::PermissionsExt;
            let p = dir.join("fakegpg.sh");
            std::fs::write(
                &p,
                "#!/bin/sh\ncat >/dev/null\nprintf -- '-----BEGIN PGP SIGNATURE-----\n\nZmFrZQ==\n-----END PGP SIGNATURE-----\n'\n",
            )
            .unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
            p.to_string_lossy().to_string()
        }
    }

    #[test]
    fn test_signed_commit_and_amend() {
        let (dir, path) = init_main_repo();
        let tools = TempDir::new().unwrap();
        let program = fake_gpg(tools.path());
        {
            let repo = Repository::open(&path).unwrap();
            let mut cfg = repo.config().unwrap();
            cfg.set_str("gpg.program", &program).unwrap();
            cfg.set_str("user.signingkey", "TESTKEY").unwrap();
        }
        std::fs::write(dir.path().join("a.txt"), "a").unwrap();
        GitEngine::stage_file(&path, "a.txt").unwrap();
        let sha = GitEngine::create_commit(&path, "signed", false, true, false).unwrap();

        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.head().unwrap().name(), Some("refs/heads/main"));
        assert_eq!(repo.head().unwrap().target().unwrap().to_string(), sha);
        let (signature, _) = repo.extract_signature(&Oid::from_str(&sha).unwrap(), None).unwrap();
        assert!(signature.as_str().unwrap().contains("BEGIN PGP SIGNATURE"));
        assert!(!repo.reflog("HEAD").unwrap().is_empty(), "HEAD reflog updated");

        let amended = GitEngine::create_commit(&path, "signed amend", true, true, false).unwrap();
        let commit = repo.find_commit(Oid::from_str(&amended).unwrap()).unwrap();
        assert_eq!(commit.parent_count(), 0);
        assert_eq!(commit.message(), Some("signed amend"));
        assert!(repo.extract_signature(&commit.id(), None).is_ok());
        assert_eq!(head_sha(&path), amended);
    }

    #[test]
    fn test_signing_with_missing_program_fails_cleanly() {
        let (dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a");
        let before = head_sha(&path);
        {
            let repo = Repository::open(&path).unwrap();
            let mut cfg = repo.config().unwrap();
            cfg.set_str("gpg.program", "gitsu-missing-gpg-program").unwrap();
            cfg.set_bool("commit.gpgsign", true).unwrap();
        }
        std::fs::write(dir.path().join("b.txt"), "b").unwrap();
        GitEngine::stage_file(&path, "b.txt").unwrap();
        let err = GitEngine::create_commit(&path, "will fail", false, false, false).unwrap_err().to_string();
        assert!(err.contains("not found"), "{}", err);
        assert_eq!(head_sha(&path), before, "HEAD must not move");
    }

    #[test]
    fn test_tag_signing_follows_request_and_tag_gpgsign() {
        let (_dir, path) = init_main_repo();
        let tools = TempDir::new().unwrap();
        let program = fake_gpg(tools.path());
        make_commit(&path, "a.txt", "a");
        {
            let repo = Repository::open(&path).unwrap();
            let mut cfg = repo.config().unwrap();
            cfg.set_str("gpg.program", &program).unwrap();
            cfg.set_str("user.signingkey", "TESTKEY").unwrap();
        }
        let raw = |name: &str| {
            let repo = Repository::open(&path).unwrap();
            let oid = repo.find_reference(&format!("refs/tags/{}", name)).unwrap().target().unwrap();
            let odb = repo.odb().unwrap();
            let obj = odb.read(oid).unwrap();
            (obj.kind(), String::from_utf8_lossy(obj.data()).into_owned())
        };
        let err = GitEngine::create_tag(&path, "light", "HEAD", None, Some(true)).unwrap_err().to_string();
        assert!(err.contains("cannot be signed"), "{}", err);

        GitEngine::create_tag(&path, "requested", "HEAD", Some("Release"), Some(true)).unwrap();
        let (kind, text) = raw("requested");
        assert_eq!(kind, git2::ObjectType::Tag);
        assert!(text.contains("\ntag requested\n") && text.contains("Release\n-----BEGIN PGP SIGNATURE-----"), "{}", text);

        GitEngine::create_tag(&path, "plain", "HEAD", Some("Release"), None).unwrap();
        assert!(!raw("plain").1.contains("SIGNATURE"));

        git(&path, &["config", "tag.gpgSign", "true"]);
        GitEngine::create_tag(&path, "configured", "HEAD", Some("Release"), None).unwrap();
        assert!(raw("configured").1.contains("BEGIN PGP SIGNATURE"));
        GitEngine::create_tag(&path, "opted-out", "HEAD", Some("Release"), Some(false)).unwrap();
        assert!(!raw("opted-out").1.contains("SIGNATURE"));
        GitEngine::create_tag(&path, "light2", "HEAD", None, None).unwrap();
        assert_eq!(raw("light2").0, git2::ObjectType::Commit, "lightweight tags stay lightweight");
    }

    // ── Follow-ups: status, branches, remotes ───────────────────────────────

    fn set_relative_origin(clone: &str) {
        git(clone, &["remote", "set-url", "origin", "../remote.git"]);
        assert_eq!(git(clone, &["remote", "get-url", "origin"]), "../remote.git");
    }

    #[test]
    fn test_list_branches_reports_upstream_and_divergence() {
        let (_root, _remote, a, b) = remote_setup();
        make_commit(&b, "b.txt", "b\n");
        GitEngine::push(&b, None, None, false).unwrap();
        make_commit(&a, "x.txt", "x\n");
        make_commit(&a, "y.txt", "y\n");
        GitEngine::fetch(&a, None).unwrap();
        git(&a, &["branch", "no-upstream"]);

        let branches = GitEngine::open_repo(&a).unwrap().list_branches().unwrap();
        let main = branches.iter().find(|b| b.is_local && b.name == "main").unwrap();
        assert_eq!(main.upstream.as_deref(), Some("origin/main"));
        assert_eq!(main.ahead, Some(2));
        assert_eq!(main.behind, Some(1));
        let plain = branches.iter().find(|b| b.name == "no-upstream").unwrap();
        assert_eq!((plain.upstream.as_deref(), plain.ahead, plain.behind), (None, None, None));
        let remote = branches.iter().find(|b| !b.is_local && b.name == "origin/main").unwrap();
        assert!(remote.upstream.is_none());
    }

    #[test]
    fn test_delete_remote_branch_accepts_both_name_forms() {
        let (_root, remote, a, _b) = remote_setup();
        GitEngine::fetch(&a, None).unwrap();
        assert!(!git(&remote, &["rev-parse", "--verify", "feature"]).is_empty());
        GitEngine::delete_remote_branch(&a, "origin", "origin/feature").unwrap();
        assert!(git(&remote, &["branch", "--list", "feature"]).is_empty(), "deleted on the remote");
        let repo = Repository::open(&a).unwrap();
        assert!(repo.find_reference("refs/remotes/origin/feature").is_err(), "tracking ref removed");

        git(&a, &["checkout", "-b", "topic"]);
        make_commit(&a, "t.txt", "t\n");
        GitEngine::push(&a, None, None, false).unwrap();
        GitEngine::delete_remote_branch(&a, "origin", "topic").unwrap();
        assert!(git(&remote, &["branch", "--list", "topic"]).is_empty());
    }

    #[test]
    fn test_push_tags_individually_and_delete_remote_tag() {
        let (_root, remote, a, _b) = remote_setup();
        GitEngine::create_tag(&a, "v1", "HEAD", None, None).unwrap();
        GitEngine::create_tag(&a, "v2", "HEAD", Some("annotated"), None).unwrap();
        GitEngine::push_tags(&a, "origin").unwrap();
        let tags = git(&remote, &["tag", "--list"]);
        assert!(tags.contains("v1") && tags.contains("v2"), "{}", tags);

        GitEngine::create_tag(&a, "v3", "HEAD", None, None).unwrap();
        GitEngine::push_tag(&a, "origin", "v3").unwrap();
        assert!(git(&remote, &["tag", "--list"]).contains("v3"));
        assert!(GitEngine::push_tag(&a, "origin", "missing").is_err());

        GitEngine::delete_remote_tag(&a, "origin", "v1").unwrap();
        let tags = git(&remote, &["tag", "--list"]);
        assert!(!tags.contains("v1") && tags.contains("v2"), "{}", tags);
    }

    #[test]
    fn test_relative_remote_url_fetch_pull_push() {
        let (_root, remote, a, b) = remote_setup();
        set_relative_origin(&a);
        set_relative_origin(&b);
        make_commit(&b, "b.txt", "b\n");
        GitEngine::push(&b, None, None, false).unwrap();
        assert_eq!(git(&remote, &["rev-parse", "main"]), head_sha(&b));
        assert_eq!(git(&b, &["rev-parse", "origin/main"]), head_sha(&b), "tracking ref updated after push");

        GitEngine::fetch(&a, None).unwrap();
        assert_eq!(git(&a, &["rev-parse", "origin/main"]), head_sha(&b), "tracking ref updated by fetch");
        GitEngine::pull(&a, None, false, false).unwrap();
        assert_eq!(head_sha(&a), head_sha(&b));
        assert_eq!(git(&a, &["remote", "get-url", "origin"]), "../remote.git", "config untouched");
    }

    #[test]
    fn test_cancelled_fetch_reports_cancellation() {
        let (_root, _remote, a, b) = remote_setup();
        make_commit(&b, "b.txt", "b\n");
        GitEngine::push(&b, None, None, false).unwrap();
        // A cancellation requested before an operation starts is stale and must be ignored.
        network::request_cancel(&a).unwrap();
        GitEngine::fetch(&a, None).unwrap();
        assert_eq!(git(&a, &["rev-parse", "origin/main"]), head_sha(&b));
    }

    #[test]
    fn cancel_between_remotes_stops_every_remote_left() {
        let (root, remote, a, b) = remote_setup();
        let second = format!("{}/second.git", root.path().to_string_lossy());
        git(&root.path().to_string_lossy(), &["clone", "-q", "--bare", &remote, &second]);
        git(&a, &["remote", "add", "second", &second]);
        make_commit(&b, "b.txt", "b\n");
        GitEngine::push(&b, None, None, false).unwrap();
        let repo = Repository::open(&a).unwrap();

        // Cancel arrives while the operation runs (here: right after it started).
        let fetched = network::as_one_operation(&repo, || {
            network::request_cancel(&a).unwrap();
            GitEngine::fetch_with(&a, None, true, None)
        });
        assert!(fetched.unwrap_err().to_string().contains("was cancelled"));
        assert!(repo.find_reference("refs/remotes/second/main").is_err(), "the second remote is not fetched");
        assert_ne!(git(&a, &["rev-parse", "origin/main"]), head_sha(&b));

        let outcomes = network::as_one_operation(&repo, || {
            network::request_cancel(&a).unwrap();
            GitEngine::push_all_remotes(&a, None).unwrap()
        });
        assert_eq!(outcomes.len(), 1, "stops at the first remote: {:?}", outcomes);
        assert!(outcomes[0].error.as_deref().is_some_and(|e| e.contains("cancelled")));

        let pulled = network::as_one_operation(&repo, || {
            network::request_cancel(&a).unwrap();
            GitEngine::pull_with(&a, None, &PullOptions { fetch_all: true, ..Default::default() })
        });
        assert!(pulled.is_err());

        // A new operation starts clean again.
        GitEngine::fetch_with(&a, None, true, None).unwrap();
        assert!(repo.find_reference("refs/remotes/second/main").is_ok());
    }

    #[test]
    fn test_status_agrees_with_git_under_autocrlf() {
        for (blob, autocrlf) in [("a\nb\n", "true"), ("a\r\nb\r\n", "true"), ("a\nb\n", "input")] {
            let (_dir, path) = init_main_repo();
            make_commit(&path, "README.md", blob);
            git(&path, &["config", "core.autocrlf", autocrlf]);
            // Rewrite through git so the working file has the line endings git would produce.
            std::fs::remove_file(format!("{}/README.md", path)).unwrap();
            git(&path, &["checkout", "--", "README.md"]);
            // Force libgit2 to re-hash the file instead of trusting the index stat cache.
            std::thread::sleep(std::time::Duration::from_millis(1100));
            let bytes = std::fs::read(format!("{}/README.md", path)).unwrap();
            std::fs::write(format!("{}/README.md", path), bytes).unwrap();

            let ours = GitEngine::get_status(&path).unwrap();
            let theirs = git(&path, &["status", "--porcelain"]);
            assert_eq!(ours.unstaged.is_empty(), theirs.is_empty(), "blob {:?} autocrlf={}: git='{}'", blob, autocrlf, theirs);
        }
    }

    // ── Follow-ups: discard / partial staging ───────────────────────────────

    #[test]
    fn test_discard_deletes_untracked_and_refuses_escapes() {
        let (dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a\n");
        std::fs::write(dir.path().join("new.txt"), "new\n").unwrap();
        std::fs::write(dir.path().join(".gitignore"), "ignored.txt\n").unwrap();
        std::fs::write(dir.path().join("ignored.txt"), "keep\n").unwrap();

        GitEngine::discard_changes(&path, "new.txt", false).unwrap();
        assert!(!dir.path().join("new.txt").exists());

        let err = GitEngine::discard_changes(&path, "ignored.txt", false).unwrap_err().to_string();
        assert!(err.contains("ignored"), "{}", err);
        assert!(dir.path().join("ignored.txt").exists());

        for bad in ["../outside.txt", "/etc/passwd", "C:\\Windows\\win.ini", ".git/config", "sub/../../x"] {
            assert!(GitEngine::discard_changes(&path, bad, false).is_err(), "{}", bad);
            assert!(GitEngine::discard_changes(&path, bad, true).is_err(), "{}", bad);
        }
        assert!(dir.path().join(".git/config").exists());
    }

    #[test]
    fn test_discard_glob_characters_are_literal() {
        let (dir, path) = init_main_repo();
        std::fs::create_dir_all(dir.path().join("app")).unwrap();
        for f in ["app/[id].tsx", "app/i.tsx", "app/d.tsx"] {
            std::fs::write(dir.path().join(f), "orig\n").unwrap();
        }
        git(&path, &["add", "."]);
        git(&path, &["commit", "-m", "files"]);
        for f in ["app/[id].tsx", "app/i.tsx", "app/d.tsx"] {
            std::fs::write(dir.path().join(f), "edited\n").unwrap();
        }
        GitEngine::discard_changes(&path, "app/[id].tsx", false).unwrap();
        assert_eq!(read(&path, "app/[id].tsx"), "orig\n");
        assert_eq!(read(&path, "app/i.tsx"), "edited\n", "other files must not be discarded");
        assert_eq!(read(&path, "app/d.tsx"), "edited\n");

        git(&path, &["add", "."]);
        GitEngine::unstage_file(&path, "app/[id].tsx").unwrap();
        let status = GitEngine::get_status(&path).unwrap();
        let staged: Vec<&str> = status.staged.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(staged, vec!["app/d.tsx", "app/i.tsx"], "only the named file is unstaged");
    }

    #[test]
    fn test_discard_including_staged() {
        let (dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "orig\n");
        std::fs::write(dir.path().join("a.txt"), "staged\n").unwrap();
        git(&path, &["add", "a.txt"]);
        std::fs::write(dir.path().join("a.txt"), "staged and more\n").unwrap();

        GitEngine::discard_changes(&path, "a.txt", false).unwrap();
        assert_eq!(read(&path, "a.txt"), "staged\n", "plain discard keeps the staged version");

        GitEngine::discard_changes(&path, "a.txt", true).unwrap();
        assert_eq!(read(&path, "a.txt"), "orig\n");
        assert!(git(&path, &["status", "--porcelain"]).is_empty());

        std::fs::write(dir.path().join("n.txt"), "new\n").unwrap();
        git(&path, &["add", "n.txt"]);
        GitEngine::discard_changes(&path, "n.txt", true).unwrap();
        assert!(!dir.path().join("n.txt").exists());
        assert!(git(&path, &["status", "--porcelain"]).is_empty(), "removed from index and disk");
    }

    #[test]
    fn batch_stage_unstage_and_discard_of_a_folder() {
        let (dir, path) = init_main_repo();
        std::fs::create_dir_all(dir.path().join("d")).unwrap();
        make_commit(&path, "d/a.txt", "a\n");
        make_commit(&path, "d/[b].txt", "b\n");
        make_commit(&path, "other.txt", "o\n");
        for f in ["d/a.txt", "d/[b].txt", "other.txt"] {
            std::fs::write(dir.path().join(f), "edited\n").unwrap();
        }
        std::fs::write(dir.path().join("d/new.txt"), "new\n").unwrap();
        std::fs::remove_file(dir.path().join("d/a.txt")).unwrap();
        let folder: Vec<String> = ["d/a.txt", "d/[b].txt", "d/new.txt"].iter().map(|s| s.to_string()).collect();

        GitEngine::stage_files(&path, &folder).unwrap();
        assert_eq!(git(&path, &["status", "--porcelain"]), "M  d/[b].txt\nD  d/a.txt\nA  d/new.txt\n M other.txt");
        GitEngine::unstage_files(&path, &folder).unwrap();
        assert_eq!(git(&path, &["status", "--porcelain"]), "M d/[b].txt\n D d/a.txt\n M other.txt\n?? d/new.txt");

        GitEngine::discard_files(&path, &folder, false).unwrap();
        assert_eq!(read(&path, "d/a.txt"), "a\n");
        assert_eq!(read(&path, "d/[b].txt"), "b\n");
        assert!(!dir.path().join("d/new.txt").exists());
        assert_eq!(read(&path, "other.txt"), "edited\n", "outside the folder: untouched");

        std::fs::write(dir.path().join("d/a.txt"), "staged\n").unwrap();
        std::fs::write(dir.path().join("d/n2.txt"), "n2\n").unwrap();
        git(&path, &["add", "d"]);
        let staged: Vec<String> = ["d/a.txt", "d/n2.txt"].iter().map(|s| s.to_string()).collect();
        GitEngine::discard_files(&path, &staged, true).unwrap();
        assert_eq!(read(&path, "d/a.txt"), "a\n");
        assert!(!dir.path().join("d/n2.txt").exists());
        assert_eq!(git(&path, &["status", "--porcelain"]), "M other.txt");
        assert!(GitEngine::discard_files(&path, &["d".to_string()], false).is_err(), "a folder is refused");
    }

    #[test]
    fn test_stage_lines_with_separate_added_and_removed_ranges() {
        let (_dir, path) = init_main_repo();
        // Line 3 is removed (index line 3) and "X" added at working line 3: the same
        // number on both sides, which a single range list cannot tell apart.
        make_commit(&path, "a.txt", "1\n2\n3\n4\n");
        std::fs::write(format!("{}/a.txt", path), "1\n2\nX\n4\n").unwrap();

        let added_only = LineSelection { added: vec![(3, 3)], removed: vec![] };
        GitEngine::stage_lines(&path, "a.txt", &added_only).unwrap();
        assert_eq!(git(&path, &["show", ":a.txt"]), "1\n2\n3\nX\n4", "the removed line stays");
    }

    #[test]
    fn test_unstage_hunk_and_lines() {
        let (_dir, path) = init_main_repo();
        let original: String = (1..=20).map(|i| format!("{}\n", i)).collect();
        make_commit(&path, "a.txt", &original);
        let modified: String = (1..=20)
            .map(|i| match i {
                2 => "two\n".to_string(),
                19 => "nineteen\n".to_string(),
                _ => format!("{}\n", i),
            })
            .collect();
        std::fs::write(format!("{}/a.txt", path), &modified).unwrap();
        git(&path, &["add", "a.txt"]);

        let engine = GitEngine::open_repo(&path).unwrap();
        let staged: Vec<HunkJson> = engine.get_commit_hunks(WIP_SHA, "a.txt").unwrap().into_iter().filter(|h| h.staged).collect();
        assert_eq!(staged.len(), 2);

        GitEngine::unstage_hunk(&path, "a.txt", 0).unwrap();
        let index = git(&path, &["show", ":a.txt"]);
        assert!(!index.contains("two") && index.contains("nineteen"), "{}", index);
        assert_eq!(read(&path, "a.txt"), modified, "workdir untouched");
        assert!(GitEngine::unstage_hunk(&path, "a.txt", 5).is_err());

        // Unstage only the '+' line of the remaining hunk: "nineteen" is index line 19,
        // the removed "19" stays staged (HEAD line 19 not selected).
        let sel = LineSelection { added: vec![(19, 19)], removed: vec![] };
        GitEngine::unstage_lines(&path, "a.txt", &sel).unwrap();
        let index = git(&path, &["show", ":a.txt"]);
        assert!(!index.contains("nineteen") && !index.contains("\n19\n"), "{}", index);

        // Unstaging the removal too brings the index back to HEAD.
        let sel = LineSelection { added: vec![], removed: vec![(19, 19)] };
        GitEngine::unstage_lines(&path, "a.txt", &sel).unwrap();
        assert!(GitEngine::get_status(&path).unwrap().staged.is_empty());
    }

    #[test]
    fn test_unstage_whole_new_file_by_lines_removes_it_from_index() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a\n");
        std::fs::write(format!("{}/n.txt", path), "x\ny\n").unwrap();
        git(&path, &["add", "n.txt"]);
        GitEngine::unstage_lines(&path, "n.txt", &LineSelection { added: vec![(1, 1)], removed: vec![] }).unwrap();
        assert_eq!(git(&path, &["show", ":n.txt"]), "y");
        GitEngine::unstage_hunk(&path, "n.txt", 0).unwrap();
        let status = GitEngine::get_status(&path).unwrap();
        assert!(status.staged.is_empty());
        assert_eq!(status.untracked, vec!["n.txt".to_string()]);
    }

    #[test]
    fn test_binary_and_large_payloads_are_capped() {
        let (dir, path) = init_main_repo();
        std::fs::write(dir.path().join("bin.dat"), [0u8, 1, 2, 0, 255]).unwrap();
        make_commit(&path, "a.txt", "a\n");
        std::fs::write(dir.path().join("bin.dat"), [0u8, 9, 9, 0, 255]).unwrap();
        let engine = GitEngine::open_repo(&path).unwrap();
        let hunks = engine.get_commit_hunks(WIP_SHA, "bin.dat").unwrap();
        assert!(hunks.iter().all(|h| h.binary) && !hunks.is_empty(), "{:?}", hunks);

        let big: String = (0..(MAX_FILE_DIFF_BYTES / 10 + 10)).map(|i| format!("{:09}\n", i)).collect();
        std::fs::write(dir.path().join("big.txt"), &big).unwrap();
        let hunks = engine.get_commit_hunks(WIP_SHA, "big.txt").unwrap();
        assert!(hunks.last().unwrap().truncated);
        let diff = GitEngine::get_workdir_diff(&path).unwrap();
        assert!(diff.len() < MAX_FILE_DIFF_BYTES + 64 * 1024, "{}", diff.len());
        assert!(diff.contains("Diff truncated"));
    }

    // ── Follow-ups: stash, undo, state guards ───────────────────────────────

    fn stash_conflict_repo() -> (TempDir, String) {
        let (dir, path) = init_main_repo();
        make_commit(&path, "f.txt", "base\n");
        std::fs::write(dir.path().join("f.txt"), "stashed\n").unwrap();
        GitEngine::stash_create(&path, Some("s"), false, false).unwrap();
        make_commit(&path, "f.txt", "committed\n");
        (dir, path)
    }

    #[test]
    fn test_stash_pop_with_conflicts_keeps_the_stash() {
        let (_dir, path) = stash_conflict_repo();
        let err = GitEngine::stash_pop(&path, 0).unwrap_err().to_string();
        assert!(err.contains("the stash was kept"), "{}", err);
        assert_eq!(GitEngine::open_repo(&path).unwrap().list_stashes().unwrap().len(), 1);
        assert_eq!(GitEngine::get_status(&path).unwrap().conflicted, vec!["f.txt".to_string()]);
    }

    #[test]
    fn test_abort_after_stash_conflict_keeps_working_files() {
        let (_dir, path) = stash_conflict_repo();
        let _ = GitEngine::stash_apply(&path, 0);
        let with_markers = read(&path, "f.txt");
        assert!(with_markers.contains("stashed"), "{}", with_markers);
        GitEngine::abort_merge(&path).unwrap();
        assert_eq!(read(&path, "f.txt"), with_markers, "the conflicted file is not overwritten");
        let status = GitEngine::get_status(&path).unwrap();
        assert!(status.conflicted.is_empty());
        assert!(status.unstaged.iter().any(|f| f.path == "f.txt"));
    }

    #[test]
    fn test_undo_commit_keeps_changes_staged() {
        let (dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a\n");
        let before = head_sha(&path);
        std::fs::write(dir.path().join("b.txt"), "b\n").unwrap();
        GitEngine::stage_file(&path, "b.txt").unwrap();
        GitEngine::create_commit(&path, "add b", false, false, false).unwrap();

        let plan = GitEngine::describe_undo(&path).unwrap();
        assert!(plan.can_undo);
        assert_eq!(plan.action, "reset-soft");
        assert_eq!(plan.target_sha.as_deref(), Some(before.as_str()));
        assert!(plan.description.contains("stay staged"), "{}", plan.description);

        GitEngine::undo_last_operation(&path).unwrap();
        assert_eq!(head_sha(&path), before);
        let status = GitEngine::get_status(&path).unwrap();
        assert!(status.staged.iter().any(|f| f.path == "b.txt"), "commit's changes are staged again");
    }

    #[test]
    fn test_undo_refuses_to_drop_pushed_commit() {
        let (_root, _remote, a, _b) = remote_setup();
        make_commit(&a, "x.txt", "x\n");
        GitEngine::push(&a, None, None, false).unwrap();
        let head = head_sha(&a);
        let plan = GitEngine::describe_undo(&a).unwrap();
        assert!(!plan.can_undo);
        assert!(plan.description.contains("already pushed"), "{}", plan.description);
        assert!(GitEngine::undo_last_operation(&a).is_err());
        assert_eq!(head_sha(&a), head);
    }

    #[test]
    fn test_undo_refuses_a_reset_that_moved_nothing() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a\n");
        git(&path, &["reset", "--hard", "HEAD"]);
        let plan = GitEngine::describe_undo(&path).unwrap();
        assert!(!plan.can_undo, "{}", plan.description);
        assert!(plan.description.contains("did not move HEAD"), "{}", plan.description);
    }

    #[test]
    fn test_undo_reset_names_the_operation() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a\n");
        let before = head_sha(&path);
        make_commit(&path, "a.txt", "b\n");
        git(&path, &["reset", "--hard", "HEAD~1"]);
        git(&path, &["reset", "--hard", "HEAD@{1}"]);
        let plan = GitEngine::describe_undo(&path).unwrap();
        assert!(plan.can_undo, "{}", plan.description);
        assert!(
            plan.description.starts_with(&format!("Undo the reset: move “main” back to {}", &before[..7])),
            "{}",
            plan.description
        );
    }

    #[test]
    fn test_prepared_commit_message_drops_comment_lines() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a\n");
        let engine = GitEngine::open_repo(&path).unwrap();
        assert_eq!(engine.prepared_commit_message(), None);
        let git_dir = Repository::open(&path).unwrap().path().to_path_buf();
        std::fs::write(git_dir.join("MERGE_MSG"), "Merge branch 'topic'\n\n# Conflicts:\n#\tf.txt\n").unwrap();
        assert_eq!(engine.prepared_commit_message().as_deref(), Some("Merge branch 'topic'"));
    }

    #[test]
    fn test_reset_and_checkout_refused_during_rebase() {
        let (_dir, path) = diverged_repo();
        git(&path, &["checkout", "feature"]);
        let result = GitEngine::rebase(&path, "main").unwrap();
        assert!(!result.success);
        let err = GitEngine::checkout(&path, "main").unwrap_err().to_string();
        assert!(err.contains("rebase is in progress"), "{}", err);
        let err = GitEngine::reset(&path, "HEAD", ResetMode::Hard).unwrap_err().to_string();
        assert!(err.contains("rebase is in progress"), "{}", err);
        assert!(Repository::open(&path).unwrap().path().join("rebase-merge").exists(), "rebase state intact");
        GitEngine::abort_rebase(&path).unwrap();
    }

    #[test]
    fn test_checkout_refused_with_resolved_merge_pending() {
        let (_dir, path) = diverged_repo();
        GitEngine::merge(&path, "feature", None, false).unwrap();
        GitEngine::resolve_conflict(&path, "file.txt", ConflictStrategy::Theirs).unwrap();
        let err = GitEngine::checkout(&path, "feature").unwrap_err().to_string();
        assert!(err.contains("merge is in progress"), "{}", err);
    }

    #[test]
    fn test_commit_and_merge_refused_while_bisecting() {
        let (_dir, path) = init_main_repo();
        for i in 0..4 {
            make_commit(&path, "f.txt", &format!("{}\n", i));
        }
        crate::git::bisect::start_bisect(&path, "HEAD", "HEAD~3").unwrap();
        std::fs::write(format!("{}/x.txt", path), "x").unwrap();
        GitEngine::stage_file(&path, "x.txt").unwrap();
        let err = GitEngine::create_commit(&path, "during bisect", false, false, false).unwrap_err().to_string();
        assert!(err.contains("bisect"), "{}", err);
        GitEngine::unstage_file(&path, "x.txt").unwrap();
        assert!(GitEngine::merge(&path, "main", None, false).unwrap_err().to_string().contains("bisect"));
        crate::git::bisect::abort_bisect(&path).unwrap();
    }

    // ── Follow-ups: cherry-pick / revert / rebase steps ─────────────────────

    #[test]
    fn test_empty_cherry_pick_after_resolution_is_refused_then_skipped() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "f.txt", "base\n");
        git(&path, &["checkout", "-b", "side"]);
        make_commit(&path, "f.txt", "side\n");
        let side = head_sha(&path);
        git(&path, &["checkout", "main"]);
        make_commit(&path, "f.txt", "main\n");
        let main = head_sha(&path);

        assert!(GitEngine::cherry_pick(&path, &side).is_err());
        GitEngine::resolve_conflict(&path, "f.txt", ConflictStrategy::Ours).unwrap();
        let err = GitEngine::complete_merge(&path, None, false).unwrap_err().to_string();
        assert!(err.contains("Nothing to commit"), "{}", err);
        assert_eq!(head_sha(&path), main, "no empty commit created");

        GitEngine::skip_rebase_step(&path).unwrap();
        assert_eq!(Repository::open(&path).unwrap().state(), RepositoryState::Clean);
        assert_eq!(head_sha(&path), main);
    }

    #[test]
    fn test_cli_cherry_pick_sequence_is_continued_not_destroyed() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "f.txt", "base\n");
        git(&path, &["checkout", "-b", "side"]);
        make_commit(&path, "f.txt", "side\n");
        make_commit(&path, "g.txt", "g\n");
        git(&path, &["checkout", "main"]);
        make_commit(&path, "f.txt", "main\n");

        git(&path, &["cherry-pick", "side~1", "side"]);
        assert_eq!(Repository::open(&path).unwrap().state(), RepositoryState::CherryPickSequence);
        GitEngine::resolve_conflict(&path, "f.txt", ConflictStrategy::Theirs).unwrap();
        GitEngine::complete_merge(&path, None, false).unwrap();

        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.state(), RepositoryState::Clean);
        assert_eq!(read(&path, "f.txt"), "side\n");
        assert_eq!(read(&path, "g.txt"), "g\n", "the second commit of the sequence was applied");
    }

    #[test]
    fn test_rebase_step_blocked_by_untracked_file_is_replayed_not_dropped() {
        let (dir, path) = init_main_repo();
        make_commit(&path, "f.txt", "base\n");
        git(&path, &["checkout", "-b", "topic"]);
        make_commit(&path, "f.txt", "topic\n");
        make_commit(&path, "x.txt", "from topic\n");
        git(&path, &["checkout", "main"]);
        make_commit(&path, "f.txt", "main\n");
        git(&path, &["checkout", "topic"]);

        let result = GitEngine::rebase(&path, "main").unwrap();
        assert!(!result.success, "first step conflicts");
        GitEngine::resolve_conflict(&path, "f.txt", ConflictStrategy::Theirs).unwrap();
        // An untracked file now blocks the next step's checkout.
        std::fs::write(dir.path().join("x.txt"), "untracked\n").unwrap();
        let err = GitEngine::continue_rebase(&path).unwrap_err().to_string();
        assert!(err.contains("Rebase paused before applying"), "{}", err);
        assert_eq!(read(&path, "x.txt"), "untracked\n", "untracked file untouched");

        // Continuing while the file is still there changes nothing and asks again.
        assert!(GitEngine::continue_rebase(&path).is_err());
        assert_eq!(read(&path, "x.txt"), "untracked\n");

        std::fs::remove_file(dir.path().join("x.txt")).unwrap();
        GitEngine::continue_rebase(&path).unwrap();
        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.state(), RepositoryState::Clean);
        assert_eq!(read(&path, "x.txt"), "from topic\n", "the blocked commit was applied, not lost");
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.summary(), Some("add x.txt"));
        assert_eq!(repo.head().unwrap().name(), Some("refs/heads/topic"));
    }

    #[test]
    fn test_rebase_continue_with_nothing_to_commit_requires_skip() {
        let (_dir, path) = diverged_repo();
        git(&path, &["checkout", "feature"]);
        let feature_before = head_sha(&path);
        assert!(!GitEngine::rebase(&path, "main").unwrap().success);
        let details = GitEngine::get_conflict_details(&path, "file.txt").unwrap();
        assert_eq!(details.operation, "rebase");
        assert!(details.ours_label.contains("main"), "{}", details.ours_label);
        assert!(details.theirs_label.contains("Your commit"), "{}", details.theirs_label);

        // Taking "ours" (main) leaves the step empty: continuing must not drop it silently.
        GitEngine::resolve_conflict(&path, "file.txt", ConflictStrategy::Ours).unwrap();
        let err = GitEngine::continue_rebase(&path).unwrap_err().to_string();
        assert!(err.contains("Skip this commit"), "{}", err);
        assert!(GitEngine::operation_state(&path).unwrap() == "rebase");

        let result = GitEngine::skip_rebase_step(&path).unwrap();
        assert!(result.success, "{}", result.message);
        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.state(), RepositoryState::Clean);
        assert_eq!(repo.head().unwrap().name(), Some("refs/heads/feature"));
        assert_ne!(head_sha(&path), feature_before);
        assert_eq!(head_sha(&path), git(&path, &["rev-parse", "main"]), "skipped commit dropped");
    }

    #[test]
    fn test_skip_rebase_step_drops_conflicting_commit_and_continues() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "f.txt", "base\n");
        git(&path, &["checkout", "-b", "topic"]);
        make_commit(&path, "f.txt", "topic\n");
        make_commit(&path, "g.txt", "g\n");
        git(&path, &["checkout", "main"]);
        make_commit(&path, "f.txt", "main\n");
        git(&path, &["checkout", "topic"]);
        assert!(!GitEngine::rebase(&path, "main").unwrap().success);
        let result = GitEngine::skip_rebase_step(&path).unwrap();
        assert!(result.success);
        assert_eq!(read(&path, "f.txt"), "main\n");
        assert_eq!(read(&path, "g.txt"), "g\n");
        assert!(git(&path, &["status", "--porcelain"]).is_empty());
    }

    #[test]
    fn test_rebase_commits_are_signed_when_gpgsign_is_set() {
        let (_dir, path) = init_main_repo();
        let tools = TempDir::new().unwrap();
        let program = fake_gpg(tools.path());
        make_commit(&path, "a.txt", "a");
        git(&path, &["checkout", "-b", "topic"]);
        make_commit(&path, "t.txt", "t");
        make_commit(&path, "u.txt", "u");
        git(&path, &["checkout", "main"]);
        make_commit(&path, "m.txt", "m");
        git(&path, &["checkout", "topic"]);
        {
            let repo = Repository::open(&path).unwrap();
            let mut cfg = repo.config().unwrap();
            cfg.set_str("gpg.program", &program).unwrap();
            cfg.set_str("user.signingkey", "TESTKEY").unwrap();
            cfg.set_bool("commit.gpgsign", true).unwrap();
        }
        assert!(GitEngine::rebase(&path, "main").unwrap().success);
        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.head().unwrap().name(), Some("refs/heads/topic"));
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        let parent = head.parent(0).unwrap();
        assert!(repo.extract_signature(&head.id(), None).is_ok(), "tip signed");
        assert!(repo.extract_signature(&parent.id(), None).is_ok(), "replayed parent signed");
        assert_eq!(parent.parent_id(0).unwrap().to_string(), git(&path, &["rev-parse", "main"]));
    }

    #[test]
    fn test_resolve_conflict_side_applies_crlf_filter() {
        let (_dir, path) = diverged_repo();
        git(&path, &["config", "core.autocrlf", "true"]);
        GitEngine::merge(&path, "feature", None, false).unwrap();
        GitEngine::resolve_conflict(&path, "file.txt", ConflictStrategy::Theirs).unwrap();
        assert_eq!(read(&path, "file.txt"), "feature\r\n", "checked out like git would");
        assert_eq!(git(&path, &["show", ":file.txt"]), "feature");
        let status = GitEngine::get_status(&path).unwrap();
        assert!(status.conflicted.is_empty());
        assert!(!status.unstaged.iter().any(|f| f.path == "file.txt"), "no phantom modification");
    }

    // ── Git hooks ───────────────────────────────────────────────────────────

    use crate::git::hooks::tests::write_hook;

    fn hooks_dir(path: &str) -> std::path::PathBuf {
        std::path::Path::new(path).join(".git").join("hooks")
    }

    #[test]
    fn push_to_an_empty_remote() {
        let (dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a\n");
        let remote = dir.path().join("empty.git").to_string_lossy().to_string();
        git(&path, &["init", "-q", "--bare", &remote]);
        git(&path, &["remote", "add", "origin", &remote]);
        GitEngine::push(&path, None, None, false).unwrap();
        assert_eq!(git(&remote, &["rev-parse", "main"]), head_sha(&path));
        // Force push to a branch the remote does not have yet: the lease expects nothing there.
        git(&path, &["checkout", "-q", "-b", "other"]);
        GitEngine::push(&path, None, None, true).unwrap();
        assert_eq!(git(&remote, &["rev-parse", "other"]), head_sha(&path));
    }

    #[test]
    fn lease_is_checked_before_the_pre_push_hook() {
        let (_root, remote, a, b) = remote_setup();
        make_commit(&a, "x.txt", "x\n");
        GitEngine::push(&a, None, None, false).unwrap();
        make_commit(&b, "y.txt", "y\n");
        write_hook(&hooks_dir(&b), "pre-push", "touch pre-push-ran");
        let err = GitEngine::push(&b, None, None, true).unwrap_err().to_string();
        assert!(err.contains("Force push refused"), "{err}");
        assert!(!std::path::Path::new(&b).join("pre-push-ran").exists(), "refused before running pre-push");
        assert_eq!(git(&remote, &["rev-parse", "main"]), head_sha(&a));
    }

    #[test]
    fn pre_push_hook_is_cancellable() {
        let (_root, remote, a, _b) = remote_setup();
        let before = git(&remote, &["rev-parse", "main"]);
        make_commit(&a, "x.txt", "x\n");
        write_hook(&hooks_dir(&a), "pre-push", "sleep 30");
        let path = a.clone();
        let canceller = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1500));
            network::request_cancel(&path).unwrap();
        });
        let start = std::time::Instant::now();
        let err = GitEngine::push(&a, None, None, false).unwrap_err().to_string();
        canceller.join().unwrap();
        assert!(err.contains("was cancelled"), "{err}");
        assert!(start.elapsed() < std::time::Duration::from_secs(20), "{:?}", start.elapsed());
        assert_eq!(git(&remote, &["rev-parse", "main"]), before, "nothing pushed");
    }

    /// A repository with one commit and `b.txt` staged; hooks are installed by each test
    /// (after the setup commit, which goes through the git CLI).
    fn repo_with_staged_change() -> (TempDir, String) {
        let (dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "a\n");
        std::fs::write(format!("{}/b.txt", path), "b\n").unwrap();
        git(&path, &["add", "b.txt"]);
        (dir, path)
    }

    #[test]
    fn test_failing_pre_commit_blocks_commit_unless_skipped() {
        let (_dir, path) = repo_with_staged_change();
        let before = head_sha(&path);
        write_hook(&hooks_dir(&path), "pre-commit", "echo 'lint: 2 problems' >&2\nexit 1");
        let err = GitEngine::create_commit(&path, "add b", false, false, false).unwrap_err().to_string();
        assert!(err.starts_with("The pre-commit hook failed (exit code 1)"), "{err}");
        assert!(err.contains("lint: 2 problems"), "{err}");
        assert_eq!(head_sha(&path), before, "HEAD unchanged");

        GitEngine::create_commit(&path, "add b", false, false, true).unwrap();
        assert_ne!(head_sha(&path), before, "skip_hooks bypasses the hook");
    }

    #[test]
    fn test_pre_commit_restaged_file_is_committed() {
        let (_dir, path) = repo_with_staged_change();
        write_hook(&hooks_dir(&path), "pre-commit", "echo generated > gen.txt\ngit add gen.txt");
        GitEngine::create_commit(&path, "add b", false, false, false).unwrap();
        let files = git(&path, &["show", "--name-only", "--format=", "HEAD"]);
        assert!(files.lines().any(|l| l == "gen.txt"), "{files}");
        assert!(files.lines().any(|l| l == "b.txt"), "{files}");
    }

    #[test]
    fn test_pre_commit_that_unstages_everything_is_refused() {
        let (_dir, path) = repo_with_staged_change();
        let before = head_sha(&path);
        write_hook(&hooks_dir(&path), "pre-commit", "git reset -q");
        let err = GitEngine::create_commit(&path, "add b", false, false, false).unwrap_err().to_string();
        assert!(err.starts_with("Nothing to commit"), "{err}");
        assert_eq!(head_sha(&path), before);
    }

    #[test]
    fn test_message_hooks_rewrite_and_receive_their_arguments() {
        let (_dir, path) = repo_with_staged_change();
        let dir = hooks_dir(&path);
        write_hook(&dir, "prepare-commit-msg", "echo \"$2 $3\" > .git/source.txt");
        write_hook(&dir, "commit-msg", "printf 'rewritten   \\n\\n\\n\\nbody  \\n' > \"$1\"");
        let sha = GitEngine::create_commit(&path, "add b", false, false, false).unwrap();
        let repo = Repository::open(&path).unwrap();
        let commit = repo.find_commit(Oid::from_str(&sha).unwrap()).unwrap();
        assert_eq!(commit.message(), Some("rewritten\n\nbody\n"), "whitespace cleanup applied");
        assert_eq!(read(&path, ".git/source.txt").trim(), "message");

        GitEngine::create_commit(&path, "amended", true, false, false).unwrap();
        assert_eq!(read(&path, ".git/source.txt").trim(), "message", "like git commit --amend -m");
    }

    #[test]
    fn test_unchanged_message_is_kept_byte_for_byte() {
        let (_dir, path) = repo_with_staged_change();
        write_hook(&hooks_dir(&path), "commit-msg", "test -s \"$1\"");
        let message = "subject  \n\n\nbody with trailing spaces  ";
        let sha = GitEngine::create_commit(&path, message, false, false, false).unwrap();
        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.find_commit(Oid::from_str(&sha).unwrap()).unwrap().message(), Some(message));
        assert_eq!(read(&path, ".git/COMMIT_EDITMSG"), message);
    }

    #[test]
    fn test_failing_post_commit_keeps_the_commit_and_is_logged() {
        let (_dir, path) = repo_with_staged_change();
        let before = head_sha(&path);
        write_hook(&hooks_dir(&path), "post-commit", "echo 'notify failed'\nexit 2");
        let sha = GitEngine::create_commit(&path, "add b", false, false, false).unwrap();
        assert_eq!(head_sha(&path), sha);
        assert_ne!(sha, before);
        let log = hooks::hook_log(&path).unwrap();
        let run = log.iter().find(|r| r.hook == "post-commit").expect("post-commit logged");
        assert_eq!(run.exit_code, Some(2));
        assert!(!run.success && !run.blocking);
        assert_eq!(run.output, "notify failed");
    }

    #[test]
    fn test_amend_runs_post_rewrite_with_old_and_new_sha() {
        let (_dir, path) = repo_with_staged_change();
        let old = head_sha(&path);
        write_hook(&hooks_dir(&path), "post-rewrite", "echo \"$1\" > .git/rewrite-kind.txt\ncat > .git/rewrite.txt");
        let new = GitEngine::create_commit(&path, "amended", true, false, false).unwrap();
        assert_eq!(read(&path, ".git/rewrite-kind.txt").trim(), "amend");
        assert_eq!(read(&path, ".git/rewrite.txt").trim(), format!("{} {}", old, new));
    }

    #[test]
    fn test_no_hook_installed_runs_nothing() {
        let (_dir, path) = repo_with_staged_change();
        GitEngine::create_commit(&path, "add b", false, false, false).unwrap();
        assert!(hooks::hook_log(&path).unwrap().is_empty(), "samples are ignored, nothing spawned");
    }

    #[test]
    fn test_relative_core_hooks_path_is_used() {
        let (_dir, path) = repo_with_staged_change();
        git(&path, &["config", "core.hooksPath", ".githooks"]);
        write_hook(&std::path::Path::new(&path).join(".githooks"), "pre-commit", "exit 7");
        let err = GitEngine::create_commit(&path, "add b", false, false, false).unwrap_err().to_string();
        assert!(err.starts_with("The pre-commit hook failed (exit code 7)"), "{err}");
    }

    #[test]
    fn test_failing_pre_push_blocks_push_and_receives_refs() {
        let (_root, remote, a, _b) = remote_setup();
        let remote_before = git(&remote, &["rev-parse", "main"]);
        make_commit(&a, "x.txt", "x\n");
        write_hook(&hooks_dir(&a), "pre-push", "echo \"$1\" > ../args.txt\ncat > ../refs.txt\nexit 1");
        let err = GitEngine::push(&a, None, None, false).unwrap_err().to_string();
        assert!(err.starts_with("The pre-push hook failed (exit code 1)"), "{err}");
        assert_eq!(git(&remote, &["rev-parse", "main"]), remote_before, "remote unchanged");
        let root = std::path::Path::new(&a).parent().unwrap().to_string_lossy().to_string();
        assert_eq!(read(&root, "args.txt").trim(), "origin");
        assert_eq!(
            read(&root, "refs.txt").trim(),
            format!("refs/heads/main {} refs/heads/main {}", head_sha(&a), remote_before)
        );

        write_hook(&hooks_dir(&a), "pre-push", "cat > ../refs.txt");
        GitEngine::push(&a, None, None, false).unwrap();
        assert_eq!(git(&remote, &["rev-parse", "main"]), head_sha(&a));

        let feature = git(&remote, &["rev-parse", "feature"]);
        GitEngine::delete_remote_branch(&a, "origin", "feature").unwrap();
        assert_eq!(
            read(&root, "refs.txt").trim(),
            format!("(delete) {} refs/heads/feature {}", hooks::zero_oid(), feature)
        );
    }

    #[test]
    fn test_post_checkout_and_post_merge_receive_their_arguments() {
        let (_dir, path) = diverged_repo();
        git(&path, &["checkout", "-b", "behind", "main~1"]);
        let main = git(&path, &["rev-parse", "main"]);
        let behind = head_sha(&path);
        let dir = hooks_dir(&path);
        write_hook(&dir, "post-checkout", "echo \"$1 $2 $3\" > .git/checkout.txt");
        write_hook(&dir, "post-merge", "echo \"$1\" > .git/merge.txt");

        GitEngine::checkout(&path, "main").unwrap();
        assert_eq!(read(&path, ".git/checkout.txt").trim(), format!("{} {} 1", behind, main));

        GitEngine::checkout(&path, "behind").unwrap();
        GitEngine::merge(&path, "main", None, false).unwrap();
        assert_eq!(head_sha(&path), main, "fast-forward");
        assert_eq!(read(&path, ".git/merge.txt").trim(), "0");
    }

    #[test]
    fn test_skip_hooks_matches_no_verify() {
        let (_dir, path) = repo_with_staged_change();
        let dir = hooks_dir(&path);
        write_hook(&dir, "pre-commit", "exit 1");
        write_hook(&dir, "commit-msg", "exit 1");
        write_hook(&dir, "prepare-commit-msg", "echo prepared > .git/prepared.txt");
        write_hook(&dir, "post-commit", "echo done > .git/post.txt");
        GitEngine::create_commit(&path, "add b", false, false, true).unwrap();
        assert_eq!(read(&path, ".git/prepared.txt").trim(), "prepared", "prepare-commit-msg still runs");
        assert_eq!(read(&path, ".git/post.txt").trim(), "done", "post-commit still runs");

        write_hook(&dir, "post-rewrite", "echo \"$1\" > .git/rewrite.txt");
        GitEngine::create_commit(&path, "amended", true, false, true).unwrap();
        assert_eq!(read(&path, ".git/rewrite.txt").trim(), "amend", "post-rewrite still runs");
    }

    #[test]
    fn test_rewritten_message_follows_commit_cleanup() {
        let (_dir, path) = repo_with_staged_change();
        write_hook(
            &hooks_dir(&path),
            "commit-msg",
            "printf 'subject  \\n# note\\n\\nbody  \\n# ------------------------ >8 ------------------------\\ndiff\\n' > \"$1\"",
        );
        let message_of = |sha: &str| {
            let repo = Repository::open(&path).unwrap();
            let msg = repo.find_commit(Oid::from_str(sha).unwrap()).unwrap().message().unwrap().to_string();
            msg
        };
        let sha = GitEngine::create_commit(&path, "x", true, false, false).unwrap();
        assert_eq!(
            message_of(&sha),
            "subject\n# note\n\nbody\n# ------------------------ >8 ------------------------\ndiff\n",
            "default: whitespace"
        );
        git(&path, &["config", "commit.cleanup", "strip"]);
        let sha = GitEngine::create_commit(&path, "x", true, false, false).unwrap();
        assert_eq!(message_of(&sha), "subject\n\nbody\ndiff\n");
        git(&path, &["config", "commit.cleanup", "scissors"]);
        let sha = GitEngine::create_commit(&path, "x", true, false, false).unwrap();
        assert_eq!(message_of(&sha), "subject\n# note\n\nbody\n");
        git(&path, &["config", "commit.cleanup", "verbatim"]);
        let sha = GitEngine::create_commit(&path, "x", true, false, false).unwrap();
        assert!(message_of(&sha).starts_with("subject  \n# note\n\nbody  \n"));
    }

    /// main and feature changed different files since their base.
    fn mergeable_repo() -> (TempDir, String) {
        let (dir, path) = init_main_repo();
        make_commit(&path, "base.txt", "base\n");
        git(&path, &["checkout", "-b", "feature"]);
        make_commit(&path, "f.txt", "f\n");
        git(&path, &["checkout", "main"]);
        make_commit(&path, "m.txt", "m\n");
        (dir, path)
    }

    #[test]
    fn test_non_ff_merge_runs_merge_commit_hooks() {
        let (_dir, path) = mergeable_repo();
        let dir = hooks_dir(&path);
        write_hook(&dir, "pre-merge-commit", "echo ran > .git/pre-merge.txt");
        write_hook(&dir, "prepare-commit-msg", "echo \"$2\" > .git/source.txt");
        write_hook(&dir, "commit-msg", "printf '\nReviewed-by: hook\n' >> \"$1\"");
        write_hook(&dir, "post-merge", "echo \"$1\" > .git/post-merge.txt");
        GitEngine::merge(&path, "feature", None, false).unwrap();
        let repo = Repository::open(&path).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.parent_count(), 2);
        assert_eq!(head.message(), Some("Merge branch 'feature'\nReviewed-by: hook\n"));
        assert_eq!(read(&path, ".git/pre-merge.txt").trim(), "ran");
        assert_eq!(read(&path, ".git/source.txt").trim(), "merge");
        assert_eq!(read(&path, ".git/post-merge.txt").trim(), "0");
    }

    #[test]
    fn test_failing_pre_merge_commit_leaves_the_merge_in_progress_unless_skipped() {
        let (_dir, path) = mergeable_repo();
        let before = head_sha(&path);
        write_hook(&hooks_dir(&path), "pre-merge-commit", "echo 'tests failed' >&2\nexit 1");
        let err = GitEngine::merge(&path, "feature", None, false).unwrap_err().to_string();
        assert!(err.starts_with("The pre-merge-commit hook failed (exit code 1)"), "{err}");
        assert!(err.contains("left in progress"), "{err}");
        assert_eq!(head_sha(&path), before);
        assert_eq!(Repository::open(&path).unwrap().state(), RepositoryState::Merge);
        GitEngine::abort_merge(&path).unwrap();

        GitEngine::merge(&path, "feature", None, true).unwrap();
        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.head().unwrap().peel_to_commit().unwrap().parent_count(), 2);
    }

    #[test]
    fn test_pull_merge_runs_merge_hooks_and_post_merge() {
        let (_root, _remote, a, b) = remote_setup();
        make_commit(&b, "b.txt", "b\n");
        git(&b, &["push", "origin", "main"]);
        make_commit(&a, "x.txt", "x\n");
        let dir = hooks_dir(&a);
        write_hook(&dir, "prepare-commit-msg", "echo \"$2\" > .git/source.txt");
        write_hook(&dir, "post-merge", "echo \"$1\" > .git/post-merge.txt");
        GitEngine::pull(&a, None, false, false).unwrap();
        assert_eq!(read(&a, ".git/source.txt").trim(), "merge");
        assert_eq!(read(&a, ".git/post-merge.txt").trim(), "0");
    }

    #[test]
    fn test_pull_rebase_runs_post_rewrite() {
        let (_root, _remote, a, b) = remote_setup();
        make_commit(&b, "b.txt", "b\n");
        git(&b, &["push", "origin", "main"]);
        make_commit(&a, "x.txt", "x\n");
        let old = head_sha(&a);
        write_hook(&hooks_dir(&a), "post-rewrite", "echo \"$1\" > .git/kind.txt\ncat > .git/pairs.txt");
        GitEngine::pull(&a, None, true, false).unwrap();
        assert_eq!(read(&a, ".git/kind.txt").trim(), "rebase");
        assert_eq!(read(&a, ".git/pairs.txt").trim(), format!("{} {}", old, head_sha(&a)));
    }

    #[test]
    fn test_pre_rebase_hook_gates_rebase_and_pull_rebase_unless_skipped() {
        let (_dir, path) = mergeable_repo();
        git(&path, &["checkout", "feature"]);
        write_hook(&hooks_dir(&path), "pre-rebase", "echo \"$1\" > .git/pre-rebase.txt\necho 'no rebasing today' >&2\nexit 1");
        let before = head_sha(&path);
        let err = GitEngine::rebase(&path, "main").unwrap_err().to_string();
        assert!(err.starts_with("The pre-rebase hook failed (exit code 1)"), "{err}");
        assert!(err.contains("no rebasing today"), "{err}");
        assert_eq!(read(&path, ".git/pre-rebase.txt").trim(), "main", "upstream is the first argument");
        assert_eq!(head_sha(&path), before, "nothing was rebased");
        assert_eq!(Repository::open(&path).unwrap().state(), RepositoryState::Clean);

        assert!(GitEngine::rebase_with(&path, "main", true).unwrap().success, "skip hooks is --no-verify");
        assert_ne!(head_sha(&path), before);

        let (_root, _remote, a, b) = remote_setup();
        make_commit(&b, "b.txt", "b\n");
        git(&b, &["push", "origin", "main"]);
        make_commit(&a, "x.txt", "x\n");
        write_hook(&hooks_dir(&a), "pre-rebase", "echo \"$1\" > .git/pre-rebase.txt\nexit 1");
        let before = head_sha(&a);
        let err = GitEngine::pull(&a, None, true, false).unwrap_err().to_string();
        assert!(err.contains("pre-rebase hook failed"), "{err}");
        assert_eq!(read(&a, ".git/pre-rebase.txt").trim(), "origin/main");
        assert_eq!(head_sha(&a), before);
        GitEngine::pull(&a, None, true, true).unwrap();
        assert_ne!(head_sha(&a), before);
    }

    #[test]
    fn test_clean_cherry_pick_and_revert_run_prepare_commit_msg_and_post_commit() {
        let (_dir, path) = mergeable_repo();
        let dir = hooks_dir(&path);
        write_hook(&dir, "prepare-commit-msg", "echo \"$2\" > .git/source.txt\nprintf '\\nSigned-off-by: hook\\n' >> \"$1\"");
        write_hook(&dir, "post-commit", "git rev-parse HEAD > .git/post-commit.txt");
        write_hook(&dir, "pre-commit", "echo ran > .git/pre-commit.txt");

        GitEngine::cherry_pick(&path, "feature").unwrap();
        let msg = |p: &str| git(p, &["log", "-1", "--format=%B"]);
        assert!(msg(&path).contains("Signed-off-by: hook"), "{}", msg(&path));
        assert_eq!(read(&path, ".git/source.txt").trim(), "message");
        assert_eq!(read(&path, ".git/post-commit.txt").trim(), head_sha(&path));
        assert!(!std::path::Path::new(&path).join(".git/pre-commit.txt").exists(), "git runs no pre-commit for a pick");
        assert_eq!(Repository::open(&path).unwrap().state(), RepositoryState::Clean);

        let picked = head_sha(&path);
        GitEngine::revert(&path, &picked).unwrap();
        assert!(msg(&path).starts_with("Revert"), "{}", msg(&path));
        assert!(msg(&path).contains("Signed-off-by: hook"));
        assert_eq!(read(&path, ".git/post-commit.txt").trim(), head_sha(&path));
    }

    #[test]
    fn test_failing_prepare_commit_msg_leaves_the_cherry_pick_in_progress() {
        let (_dir, path) = mergeable_repo();
        write_hook(&hooks_dir(&path), "prepare-commit-msg", "echo 'rejected' >&2\nexit 1");
        let before = head_sha(&path);
        let err = GitEngine::cherry_pick(&path, "feature").unwrap_err().to_string();
        assert!(err.contains("prepare-commit-msg hook failed") && err.contains("left in progress"), "{err}");
        assert_eq!(head_sha(&path), before);
        assert_eq!(Repository::open(&path).unwrap().state(), RepositoryState::CherryPick);
    }

    #[test]
    fn test_concluding_merge_cherry_pick_and_revert_runs_commit_hooks() {
        let install = |path: &str| {
            let dir = hooks_dir(path);
            write_hook(&dir, "pre-commit", "echo ran > .git/pre-commit.txt");
            write_hook(&dir, "prepare-commit-msg", "echo \"$2\" > .git/source.txt");
            write_hook(&dir, "post-commit", "echo ran > .git/post-commit.txt");
        };
        let check = |path: &str, what: &str| {
            assert_eq!(Repository::open(path).unwrap().state(), RepositoryState::Clean, "{what}");
            assert_eq!(read(path, ".git/pre-commit.txt").trim(), "ran", "{what}");
            assert_eq!(read(path, ".git/source.txt").trim(), "merge", "{what}");
            assert_eq!(read(path, ".git/post-commit.txt").trim(), "ran", "{what}");
        };

        let (_d1, path) = diverged_repo();
        assert!(!GitEngine::merge(&path, "feature", None, false).unwrap().success);
        install(&path);
        GitEngine::resolve_conflict(&path, "file.txt", ConflictStrategy::Theirs).unwrap();
        GitEngine::complete_merge(&path, None, false).unwrap();
        check(&path, "merge");

        let (_d2, path) = diverged_repo();
        assert!(GitEngine::cherry_pick(&path, "feature").is_err());
        install(&path);
        GitEngine::resolve_conflict(&path, "file.txt", ConflictStrategy::Theirs).unwrap();
        GitEngine::complete_merge(&path, None, false).unwrap();
        check(&path, "cherry-pick");

        let (_d3, path) = diverged_repo();
        assert!(GitEngine::revert(&path, "main~1").is_err());
        install(&path);
        GitEngine::resolve_conflict(&path, "file.txt", ConflictStrategy::Ours).unwrap();
        GitEngine::complete_merge(&path, None, false).unwrap();
        check(&path, "revert");
    }

    #[test]
    fn test_post_checkout_after_new_branch_and_clone() {
        let (_root, _remote, a, _b) = remote_setup();
        let head = head_sha(&a);
        write_hook(&hooks_dir(&a), "post-checkout", "echo \"$1 $2 $3\" > .git/checkout.txt");
        GitEngine::create_branch(&a, "topic", None).unwrap();
        GitEngine::checkout(&a, "topic").unwrap();
        assert_eq!(read(&a, ".git/checkout.txt").trim(), format!("{} {} 1", head, head));

        GitEngine::after_clone(&a).unwrap();
        assert_eq!(read(&a, ".git/checkout.txt").trim(), format!("{} {} 1", hooks::zero_oid(), head));
    }

    // ── Branches, remotes and tags (B7) ─────────────────────────────────────

    fn has_ref(path: &str, name: &str) -> bool {
        Repository::open(path).unwrap().find_reference(name).is_ok()
    }

    #[test]
    fn test_fetch_single_remote_all_remotes_and_prune() {
        let (root, remote, a, b) = remote_setup();
        let other = format!("{}/other.git", root.path().to_string_lossy());
        git(&root.path().to_string_lossy(), &["clone", "--bare", &remote, &other]);
        crate::git::remotes::add_remote(&a, "other", &other, None).unwrap();

        GitEngine::fetch_with(&a, Some("other"), false, None).unwrap();
        assert!(has_ref(&a, "refs/remotes/other/feature"));

        // The branch disappears from origin: kept without prune, removed with it.
        GitEngine::delete_remote_branch(&b, "origin", "feature").unwrap();
        GitEngine::fetch_with(&a, Some("origin"), false, Some(false)).unwrap();
        assert!(has_ref(&a, "refs/remotes/origin/feature"));
        git(&a, &["config", "fetch.prune", "true"]);
        GitEngine::fetch_with(&a, Some("origin"), false, None).unwrap();
        assert!(!has_ref(&a, "refs/remotes/origin/feature"), "fetch.prune is followed");
        assert!(has_ref(&a, "refs/remotes/other/feature"), "other remotes are untouched");

        // All remotes: one failing remote does not stop the others.
        crate::git::remotes::add_remote(&a, "broken", &format!("{}/missing.git", root.path().to_string_lossy()), None).unwrap();
        git(&b, &["checkout", "-b", "late"]);
        make_commit(&b, "late.txt", "late\n");
        GitEngine::push(&b, None, None, false).unwrap();
        let err = GitEngine::fetch_with(&a, None, true, Some(false)).unwrap_err().to_string();
        assert!(err.contains("broken"), "{err}");
        assert!(has_ref(&a, "refs/remotes/origin/late"));
    }

    #[test]
    fn test_push_to_chosen_remote_and_all_remotes() {
        let (root, remote, a, _b) = remote_setup();
        let r = root.path().to_string_lossy().to_string();
        let second = format!("{}/second.git", r);
        git(&r, &["clone", "--bare", &remote, &second]);
        crate::git::remotes::add_remote(&a, "second", &second, None).unwrap();
        git(&a, &["checkout", "-b", "topic"]);
        make_commit(&a, "t.txt", "t");

        // Chosen remote and name, upstream set on request.
        GitEngine::push_to(&a, Some("topic"), Some("second"), Some("review/topic"), true, false).unwrap();
        assert_eq!(git(&second, &["rev-parse", "refs/heads/review/topic"]), head_sha(&a));
        assert_eq!(git(&a, &["rev-parse", "--abbrev-ref", "topic@{upstream}"]), "second/review/topic");
        assert!(GitEngine::push_to(&a, Some("topic"), Some("second"), Some("bad..name"), false, false).is_err());

        // All remotes: the branch's own name elsewhere, failures reported per remote.
        crate::git::remotes::add_remote(&a, "broken", &format!("{}/missing.git", r), None).unwrap();
        make_commit(&a, "t.txt", "t2");
        let outcomes = GitEngine::push_all_remotes(&a, None).unwrap();
        let by = |n: &str| outcomes.iter().find(|o| o.remote == n).unwrap().clone();
        assert!(by("origin").error.is_none() && by("second").error.is_none(), "{outcomes:?}");
        assert!(by("broken").error.is_some());
        assert_eq!(git(&remote, &["rev-parse", "refs/heads/topic"]), head_sha(&a));
        assert_eq!(git(&second, &["rev-parse", "refs/heads/review/topic"]), head_sha(&a), "the upstream name on its remote");
        assert_eq!(git(&a, &["rev-parse", "--abbrev-ref", "topic@{upstream}"]), "second/review/topic", "upstream unchanged");
    }

    #[test]
    fn test_squash_merge_stages_changes_without_merge_head() {
        let (_dir, path) = init_main_repo();
        make_commit(&path, "a.txt", "base\n");
        git(&path, &["checkout", "-b", "feature"]);
        make_commit(&path, "b.txt", "one\n");
        make_commit(&path, "c.txt", "two\n");
        git(&path, &["checkout", "main"]);
        make_commit(&path, "a.txt", "main\n");
        let head = head_sha(&path);
        write_hook(&hooks_dir(&path), "post-merge", "echo \"$1\" > .git/post-merge.txt");

        let r = GitEngine::merge_squash(&path, "feature").unwrap();
        assert!(!r.up_to_date && r.conflicts.is_empty());
        assert_eq!(r.commits, 2);
        assert!(r.message.starts_with("Squash commit of 'feature'\n\n* "), "{}", r.message);
        assert!(r.message.contains("add b.txt") && r.message.contains("add c.txt"));
        assert_eq!(head_sha(&path), head, "nothing committed");
        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.state(), RepositoryState::Clean, "no MERGE_HEAD");
        assert!(!repo.path().join("MERGE_HEAD").exists());
        assert_eq!(read(&path, ".git/SQUASH_MSG"), r.message);
        let status = GitEngine::get_status(&path).unwrap();
        assert_eq!(status.staged.len(), 2, "both files staged");
        assert_eq!(read(&path, ".git/post-merge.txt").trim(), "1");

        let sha = GitEngine::create_commit(&path, &r.message, false, false, false).unwrap();
        let commit = repo.find_commit(Oid::from_str(&sha).unwrap()).unwrap();
        assert_eq!(commit.parent_count(), 1, "a squash commit has one parent");
        assert!(!repo.path().join("SQUASH_MSG").exists(), "used up by the commit");
    }

    #[test]
    fn test_squash_merge_conflicts_stay_in_the_index_and_refuses_staged_changes() {
        let (_d, path) = diverged_repo();
        let r = GitEngine::merge_squash(&path, "feature").unwrap();
        assert_eq!(r.conflicts, vec!["file.txt".to_string()]);
        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.state(), RepositoryState::Clean);
        assert!(repo.index().unwrap().has_conflicts());

        let (_d2, path) = diverged_repo();
        std::fs::write(format!("{}/other.txt", path), "staged\n").unwrap();
        GitEngine::stage_file(&path, "other.txt").unwrap();
        assert!(GitEngine::merge_squash(&path, "feature").unwrap_err().to_string().contains("staged"));
    }

    fn pull_setup() -> (TempDir, String, String, String) {
        let (root, remote, a, b) = remote_setup();
        make_commit(&b, "a.txt", "remote\n");
        GitEngine::push(&b, None, None, false).unwrap();
        (root, remote, a, b)
    }

    #[test]
    fn test_pull_modes() {
        // Fast-forward only: a fast-forward goes through, a divergence is refused untouched.
        let (_r, _remote, a, b) = pull_setup();
        let opts = |mode| PullOptions { mode, ..Default::default() };
        GitEngine::pull_with(&a, None, &opts(PullMode::FastForwardOnly)).unwrap();
        assert_eq!(read(&a, "a.txt"), "remote\n");
        make_commit(&a, "mine.txt", "mine\n");
        make_commit(&b, "theirs.txt", "theirs\n");
        GitEngine::push(&b, None, None, false).unwrap();
        let head = head_sha(&a);
        let err = GitEngine::pull_with(&a, None, &opts(PullMode::FastForwardOnly)).unwrap_err().to_string();
        assert!(err.contains("Not possible to fast-forward"), "{err}");
        assert_eq!(head_sha(&a), head);
        // Merge creates a merge commit, rebase replays on top.
        GitEngine::pull_with(&a, None, &opts(PullMode::Merge)).unwrap();
        assert_eq!(git(&a, &["rev-list", "--parents", "-n", "1", "HEAD"]).split(' ').count(), 3);
        make_commit(&a, "mine2.txt", "2\n");
        make_commit(&b, "theirs2.txt", "2\n");
        GitEngine::push(&b, None, None, false).unwrap();
        GitEngine::pull_with(&a, None, &opts(PullMode::Rebase)).unwrap();
        assert_eq!(git(&a, &["rev-list", "--parents", "-n", "1", "HEAD"]).split(' ').count(), 2, "rebased, no merge");
        assert_eq!(PullMode::parse("ff-only"), PullMode::FastForwardOnly);
        assert_eq!(PullMode::parse("rebase"), PullMode::Rebase);
        assert_eq!(PullMode::parse("anything"), PullMode::Merge);
    }

    #[test]
    fn test_pull_autostash_restores_changes() {
        let (_r, _remote, a, _b) = pull_setup();
        std::fs::write(format!("{}/a.txt", a), "local edit\n").unwrap();
        // Without autostash the touched file blocks the pull.
        assert!(GitEngine::pull_with(&a, None, &PullOptions::default()).is_err());
        assert_eq!(read(&a, "a.txt"), "local edit\n");
        // With it: stashed, pulled, popped; the local edit conflicts with the pulled one.
        std::fs::write(format!("{}/a.txt", a), "a\nlocal edit\n").unwrap();
        let opts = PullOptions { autostash: true, ..Default::default() };
        let warning = GitEngine::pull_with(&a, None, &opts).unwrap();
        let repo = Repository::open(&a).unwrap();
        let stash_count = || { let mut r = Repository::open(&a).unwrap(); let mut n = 0; r.stash_foreach(|_, _, _| { n += 1; true }).unwrap(); n };
        match warning {
            None => {
                assert_eq!(stash_count(), 0, "restored cleanly: no stash left");
                assert!(read(&a, "a.txt").contains("local edit"));
            }
            Some(w) => {
                assert!(w.contains(AUTOSTASH_MESSAGE), "{w}");
                assert_eq!(stash_count(), 1, "pop conflict keeps the stash");
            }
        }
        assert_eq!(git(&a, &["log", "-1", "--format=%s", "origin/main"]), git(&a, &["log", "-1", "--format=%s", "HEAD"]));
        drop(repo);
    }

    #[test]
    fn test_pull_autostash_keeps_the_stash_when_restoring_conflicts() {
        let (_r, _remote, a, _b) = pull_setup();
        // Same line changed locally and remotely: the pull fast-forwards, the pop conflicts.
        std::fs::write(format!("{}/a.txt", a), "local\n").unwrap();
        let opts = PullOptions { autostash: true, ..Default::default() };
        let warning = GitEngine::pull_with(&a, None, &opts).unwrap().expect("a warning about the kept stash");
        assert!(warning.contains("kept in the stash"), "{warning}");
        let mut repo = Repository::open(&a).unwrap();
        let mut messages = Vec::new();
        repo.stash_foreach(|_, m, _| { messages.push(m.to_string()); true }).unwrap();
        assert_eq!(messages.len(), 1);
        assert!(messages[0].contains(AUTOSTASH_MESSAGE));
        assert_eq!(head_sha(&a), git(&a, &["rev-parse", "origin/main"]), "the pull itself went through");

        // A pull that fails before integrating restores the changes at once.
        let (_r2, _remote2, c, _d) = pull_setup();
        git(&c, &["remote", "set-url", "origin", "/nonexistent/remote.git"]);
        std::fs::write(format!("{}/a.txt", c), "kept\n").unwrap();
        assert!(GitEngine::pull_with(&c, None, &opts).is_err());
        assert_eq!(read(&c, "a.txt"), "kept\n");
        let mut repo = Repository::open(&c).unwrap();
        let mut n = 0;
        repo.stash_foreach(|_, _, _| { n += 1; true }).unwrap();
        assert_eq!(n, 0, "nothing left in the stash");
    }

    #[test]
    fn test_pull_autostash_keeps_the_stash_when_the_pull_conflicts() {
        for mode in [PullMode::Merge, PullMode::Rebase] {
            let (_r, _remote, a, _b) = pull_setup();
            make_commit(&a, "other.txt", "committed\n");
            make_commit(&a, "a.txt", "mine\n");
            std::fs::write(format!("{}/other.txt", a), "uncommitted\n").unwrap();
            let opts = PullOptions { mode, autostash: true, ..Default::default() };
            let err = GitEngine::pull_with(&a, None, &opts).unwrap_err().to_string();
            assert!(err.contains("kept in the stash"), "{mode:?}: {err}");
            let repo = Repository::open(&a).unwrap();
            assert_ne!(repo.state(), RepositoryState::Clean, "{mode:?}: conflicts to resolve");
            let mut repo = repo;
            let mut messages = Vec::new();
            repo.stash_foreach(|_, m, _| { messages.push(m.to_string()); true }).unwrap();
            assert_eq!(messages.len(), 1, "{mode:?}");
            assert!(messages[0].contains(AUTOSTASH_MESSAGE));
            assert_eq!(read(&a, "other.txt"), "committed\n", "{mode:?}: the local change waits in the stash");
        }
    }

    #[test]
    fn test_pull_fetch_all_remotes_warns_about_the_others() {
        let (root, _remote, a, _b) = pull_setup();
        crate::git::remotes::add_remote(&a, "broken", &format!("{}/missing.git", root.path().to_string_lossy()), None).unwrap();
        let opts = PullOptions { fetch_all: true, ..Default::default() };
        let warning = GitEngine::pull_with(&a, None, &opts).unwrap().unwrap();
        assert!(warning.contains("broken"), "{warning}");
        assert_eq!(read(&a, "a.txt"), "remote\n");
    }

    #[test]
    fn diff_view_ignores_whitespace_and_shows_full_file() {
        let (_dir, path) = init_test_repo();
        make_commit(&path, "a.txt", "fn a() {\n    one();\n}\nkeep\nlast\n");
        make_commit(&path, "a.txt", "fn a() {\n\tone();\n}\nkeep\nlast changed\n");
        let ws = DiffView { ignore_whitespace: true, full_file: false };
        let plain = GitEngine::get_diff(&path, "HEAD~1", "HEAD", Some("a.txt")).unwrap();
        assert!(plain.contains("-    one();"));
        let ignored = GitEngine::get_diff_with(&path, "HEAD~1", "HEAD", Some("a.txt"), ws).unwrap();
        assert!(!ignored.contains("one();\n-") && !ignored.contains("-    one();"), "{ignored}");
        assert!(ignored.contains("+last changed"));

        // Working tree: an indentation-only edit disappears with -w.
        std::fs::write(std::path::Path::new(&path).join("a.txt"), "fn a() {\n        one();\n}\nkeep\nlast changed\n").unwrap();
        let engine = GitEngine::open_repo(&path).unwrap();
        assert_eq!(engine.get_commit_hunks(WIP_SHA, "a.txt").unwrap().len(), 1);
        assert!(engine.get_commit_hunks_with(WIP_SHA, "a.txt", ws).unwrap().is_empty());
        assert!(!GitEngine::get_workdir_diff_with(&path, ws).unwrap().contains("a.txt"));

        let full = DiffView { ignore_whitespace: false, full_file: true };
        let hunks = engine.get_commit_hunks_with(WIP_SHA, "a.txt", full).unwrap();
        assert_eq!(hunks.len(), 1);
        assert_eq!(hunks[0].lines.len(), 6, "every line of the file plus the replaced one");
    }
}
