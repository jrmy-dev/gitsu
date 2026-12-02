//! Branch actions beyond create / rename / delete / checkout: fast-forward without checking
//! out, upstream settings, and which worktree holds a branch.

use git2::{BranchType, Repository};
use serde::Serialize;

use super::engine::{fast_forward, run_post_merge, short_sha};
use super::types::{GitError, GitResult};

fn git_err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

fn same_dir(a: &std::path::Path, b: &std::path::Path) -> bool {
    let key = |p: &std::path::Path| crate::repo_manager::path_key(&p.to_string_lossy());
    key(a) == key(b)
}

/// The git directory shared by every worktree (a linked worktree's `commondir` file).
fn common_dir(repo: &Repository) -> std::path::PathBuf {
    std::fs::read_to_string(repo.path().join("commondir"))
        .ok()
        .map(|c| repo.path().join(c.trim()))
        .unwrap_or_else(|| repo.path().to_path_buf())
}

/// Branches a working tree holds: the one checked out, and the one being rebased (HEAD is
/// detached during a rebase, the branch is in `rebase-merge/head-name` or
/// `rebase-apply/head-name` of that worktree's git directory). Git refuses to delete or
/// check out either elsewhere.
fn held_refs(r: &Repository) -> Vec<String> {
    let mut out: Vec<String> = r.find_reference("HEAD").ok().and_then(|h| h.symbolic_target().map(str::to_string)).into_iter().collect();
    for dir in ["rebase-merge", "rebase-apply"] {
        if let Ok(name) = std::fs::read_to_string(r.path().join(dir).join("head-name")) {
            let name = name.trim();
            if name.starts_with("refs/heads/") {
                out.push(name.to_string());
            }
        }
    }
    out
}

/// Working folder of another worktree (main or linked) that has `refname` checked out or
/// is rebasing it.
pub(crate) fn worktree_holding(repo: &Repository, refname: &str) -> Option<String> {
    let main = Repository::open(common_dir(repo)).ok()?;
    let holds = |r: &Repository| held_refs(r).iter().any(|h| h == refname);
    let mut candidates: Vec<Repository> = Vec::new();
    if let Ok(names) = main.worktrees() {
        for name in names.iter().flatten() {
            if let Ok(wt) = main.find_worktree(name) {
                if let Ok(r) = Repository::open_from_worktree(&wt) {
                    candidates.push(r);
                }
            }
        }
    }
    candidates.push(main);
    candidates
        .into_iter()
        .filter(|r| !same_dir(r.path(), repo.path()))
        .find(|r| holds(r))
        .map(|r| r.workdir().unwrap_or(r.path()).to_string_lossy().trim_end_matches(['/', '\\']).to_string())
}

/// `refs/heads/<branch>` checked out (or being rebased) in this working tree.
fn is_checked_out_here(repo: &Repository, refname: &str) -> bool {
    held_refs(repo).iter().any(|h| h == refname)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FastForwardResult {
    /// False when the branch already contained the target.
    pub moved: bool,
    pub from: String,
    pub to: String,
    /// The branch is checked out here: the working tree was updated too.
    pub checked_out: bool,
}

/// Moves local `branch` to `target` (default: its upstream) only when that is a fast-forward.
/// A branch that is not checked out only has its ref moved (the working tree is never
/// touched); the checked-out branch goes through a safe checkout like a fast-forward pull; a
/// branch checked out in another worktree is refused.
pub fn fast_forward_branch(repo_path: &str, branch: &str, target: Option<&str>) -> GitResult<FastForwardResult> {
    let repo = Repository::open(repo_path)?;
    let local = repo
        .find_branch(branch, BranchType::Local)
        .map_err(|_| git_err(format!("Local branch '{}' not found", branch)))?;
    let refname = local.get().name().ok_or_else(|| git_err("Invalid branch name"))?.to_string();
    let tip = local.get().target().ok_or_else(|| git_err(format!("'{}' has no commits", branch)))?;
    let (target_oid, target_label) = match target.map(str::trim).filter(|t| !t.is_empty()) {
        Some(rev) => (super::engine::resolve_commit(&repo, rev)?.id(), rev.to_string()),
        None => {
            let upstream = local
                .upstream()
                .map_err(|_| git_err(format!("'{}' has no upstream branch, or it was not fetched", branch)))?;
            let label = upstream.name().ok().flatten().unwrap_or("upstream").to_string();
            let oid = upstream.get().target().ok_or_else(|| git_err("The upstream branch has no commit"))?;
            (oid, label)
        }
    };
    let result = |moved| FastForwardResult { moved, from: short_sha(tip), to: short_sha(target_oid), checked_out: is_checked_out_here(&repo, &refname) };
    if tip == target_oid || repo.graph_descendant_of(tip, target_oid).unwrap_or(false) {
        return Ok(result(false));
    }
    if !repo.graph_descendant_of(target_oid, tip).unwrap_or(false) {
        return Err(git_err(format!(
            "Cannot fast-forward '{}' to {}: the branches have diverged. Merge or rebase instead.",
            branch, target_label
        )));
    }
    if let Some(path) = worktree_holding(&repo, &refname) {
        return Err(git_err(format!(
            "'{}' is checked out in the worktree at {}: fast-forward it there.",
            branch, path
        )));
    }
    let reflog = format!("fast-forward: {} to {}", branch, target_label);
    if is_checked_out_here(&repo, &refname) {
        super::engine::ensure_clean_state(&repo, "fast-forward")?;
        fast_forward(&repo, Some(&refname), target_oid, "fast-forward", &reflog)?;
        run_post_merge(&repo);
        return Ok(result(true));
    }
    repo.find_reference(&refname)?.set_target(target_oid, &reflog)?;
    Ok(result(true))
}

/// Sets (`Some("origin/main")`) or removes (`None`) the upstream of local `branch`. The
/// remote branch may not exist yet ("push later"): the remote must, and the branch config is
/// then written directly, as `git branch --set-upstream-to` cannot.
pub fn set_upstream(repo_path: &str, branch: &str, upstream: Option<&str>) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let mut local = repo
        .find_branch(branch, BranchType::Local)
        .map_err(|_| git_err(format!("Local branch '{}' not found", branch)))?;
    let Some(upstream) = upstream.map(str::trim).filter(|u| !u.is_empty()) else {
        if local.upstream().is_ok() || repo.branch_upstream_remote(&format!("refs/heads/{}", branch)).is_ok() {
            local.set_upstream(None)?;
        }
        return Ok(());
    };
    let upstream = upstream.trim_start_matches("refs/remotes/");
    if repo.find_branch(upstream, BranchType::Remote).is_ok() {
        local.set_upstream(Some(upstream))?;
        return Ok(());
    }
    let remotes: Vec<String> = repo.remotes()?.iter().flatten().map(str::to_string).collect();
    let remote = remotes
        .iter()
        .filter(|r| upstream.starts_with(&format!("{}/", r)))
        .max_by_key(|r| r.len())
        .ok_or_else(|| git_err(format!("'{}' is not <remote>/<branch> of a remote of this repository", upstream)))?;
    let remote_branch = &upstream[remote.len() + 1..];
    if !git2::Reference::is_valid_name(&format!("refs/heads/{}", remote_branch)) {
        return Err(git_err(format!("'{}' is not a valid branch name", remote_branch)));
    }
    let mut cfg = repo.config()?;
    cfg.set_str(&format!("branch.{}.remote", branch), remote)?;
    cfg.set_str(&format!("branch.{}.merge", branch), &format!("refs/heads/{}", remote_branch))?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BranchDeleteInfo {
    pub name: String,
    pub exists: bool,
    /// Checked out here: cannot be deleted.
    pub is_head: bool,
    /// Checked out in another worktree (its folder): cannot be deleted.
    pub worktree: Option<String>,
    /// Commits not reachable from HEAD nor from the upstream: needs a force delete.
    pub unmerged: bool,
    /// The tip is reachable from HEAD. Deleting the remote branch too loses the commits of a
    /// branch that is only "merged" into its upstream.
    pub merged_into_head: bool,
    /// The upstream branch when it exists on its remote: `(remote, branch name there)`.
    pub remote_branch: Option<(String, String)>,
    /// The upstream's tip (as last fetched) is reachable from HEAD, or there is no upstream.
    /// Otherwise deleting the remote branch loses commits pushed by someone else.
    pub remote_merged_into_head: bool,
}

/// What deleting each of `names` implies, for the summary shown before deleting several.
pub fn delete_info(repo_path: &str, names: &[String]) -> GitResult<Vec<BranchDeleteInfo>> {
    let repo = Repository::open(repo_path)?;
    Ok(names
        .iter()
        .map(|name| {
            let refname = format!("refs/heads/{}", name);
            let Ok(branch) = repo.find_branch(name, BranchType::Local) else {
                return BranchDeleteInfo {
                    name: name.clone(),
                    exists: false,
                    is_head: false,
                    worktree: None,
                    unmerged: false,
                    merged_into_head: false,
                    remote_branch: None,
                    remote_merged_into_head: true,
                };
            };
            let remote_branch = branch.upstream().ok().and_then(|_| {
                let remote = repo.branch_upstream_remote(&refname).ok()?.as_str()?.to_string();
                let merge = repo.config().ok()?.get_string(&format!("branch.{}.merge", name)).ok()?;
                Some((remote, merge.strip_prefix("refs/heads/").unwrap_or(&merge).to_string()))
            });
            let head = repo.head().ok().and_then(|h| h.target());
            let in_head = |tip: git2::Oid| head.is_some_and(|h| h == tip || repo.graph_descendant_of(h, tip).unwrap_or(false));
            let upstream_tip = branch.upstream().ok().and_then(|u| u.get().target());
            BranchDeleteInfo {
                name: name.clone(),
                exists: true,
                is_head: is_checked_out_here(&repo, &refname),
                worktree: worktree_holding(&repo, &refname),
                unmerged: !super::engine::branch_merged(&repo, &branch),
                merged_into_head: branch.get().target().is_some_and(in_head),
                remote_branch,
                remote_merged_into_head: upstream_tip.is_none_or(in_head),
            }
        })
        .collect())
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RemoteCheckoutStatus {
    /// Local branch name the remote branch maps to (`origin/feature` -> `feature`).
    pub local: String,
    pub local_exists: bool,
    /// Local and remote point at the same commit.
    pub same: bool,
    /// Local commits not on the remote branch: lost by a reset to it.
    pub ahead: usize,
    pub behind: usize,
    /// `<short sha> <subject>` of those commits (at most 20).
    pub unpushed: Vec<String>,
    pub is_head: bool,
}

/// Local name and remote commit of a remote branch (`origin/feature`).
fn remote_branch_parts(repo: &Repository, remote_branch: &str) -> GitResult<(String, git2::Oid)> {
    let short = remote_branch.trim().trim_start_matches("refs/remotes/");
    let b = repo
        .find_branch(short, BranchType::Remote)
        .map_err(|_| git_err(format!("Remote branch '{}' not found", short)))?;
    let full = b.get().name().ok_or_else(|| git_err("Invalid remote branch name"))?.to_string();
    let remote = repo
        .branch_remote_name(&full)
        .ok()
        .and_then(|r| r.as_str().map(str::to_string))
        .ok_or_else(|| git_err(format!("Cannot determine the remote of '{}'", short)))?;
    let local = full.strip_prefix(&format!("refs/remotes/{}/", remote)).unwrap_or(short).to_string();
    let oid = b.get().peel_to_commit()?.id();
    Ok((local, oid))
}

/// How the local branch of `remote_branch` differs from it, before checking it out.
pub fn remote_checkout_status(repo_path: &str, remote_branch: &str) -> GitResult<RemoteCheckoutStatus> {
    let repo = Repository::open(repo_path)?;
    let (local, remote_oid) = remote_branch_parts(&repo, remote_branch)?;
    let refname = format!("refs/heads/{}", local);
    let Ok(local_oid) = repo.refname_to_id(&refname) else {
        return Ok(RemoteCheckoutStatus { local, local_exists: false, same: false, ahead: 0, behind: 0, unpushed: Vec::new(), is_head: false });
    };
    let (ahead, behind) = repo.graph_ahead_behind(local_oid, remote_oid)?;
    let mut unpushed = Vec::new();
    if ahead > 0 {
        let mut walk = repo.revwalk()?;
        walk.push(local_oid)?;
        walk.hide(remote_oid)?;
        for oid in walk.take(20).flatten() {
            unpushed.push(super::engine::commit_label(&repo, oid));
        }
    }
    let is_head = is_checked_out_here(&repo, &refname);
    Ok(RemoteCheckoutStatus { local, local_exists: true, same: local_oid == remote_oid, ahead, behind, unpushed, is_head })
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ResetToRemote {
    pub local: String,
    /// Backup ref keeping the local commits that the reset dropped.
    pub backup: Option<String>,
}

/// Moves the local branch of `remote_branch` to it and makes it the upstream. Local commits
/// not on the remote branch are refused unless `allow_unpushed`, and are then kept under
/// `refs/gitsu-backup/branches/<branch>/<timestamp>`. The checked-out branch is reset through a safe
/// checkout (local changes are never overwritten); a branch checked out in another worktree
/// is refused. Does not check the branch out.
pub fn reset_branch_to_remote(repo_path: &str, remote_branch: &str, allow_unpushed: bool) -> GitResult<ResetToRemote> {
    let status = remote_checkout_status(repo_path, remote_branch)?;
    if !status.local_exists {
        return Err(git_err(format!("There is no local branch '{}'", status.local)));
    }
    let repo = Repository::open(repo_path)?;
    let (local, remote_oid) = remote_branch_parts(&repo, remote_branch)?;
    let refname = format!("refs/heads/{}", local);
    if status.ahead > 0 && !allow_unpushed {
        return Err(git_err(format!(
            "'{}' has {} commit{} not on {}: {}",
            local,
            status.ahead,
            if status.ahead == 1 { "" } else { "s" },
            remote_branch,
            status.unpushed.join(", ")
        )));
    }
    if let Some(path) = worktree_holding(&repo, &refname) {
        return Err(git_err(format!("'{}' is checked out in the worktree at {}: reset it there.", local, path)));
    }
    let local_oid = repo.refname_to_id(&refname)?;
    let backup = if status.ahead > 0 {
        let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string();
        let mut name = format!("refs/gitsu-backup/branches/{}/{}", local, stamp);
        let mut n = 2;
        while repo.find_reference(&name).is_ok() {
            name = format!("refs/gitsu-backup/branches/{}/{}-{}", local, stamp, n);
            n += 1;
        }
        repo.reference(&name, local_oid, false, &format!("backup of {} before reset to {}", local, remote_branch))?;
        Some(name)
    } else {
        None
    };
    let reflog = format!("reset: moving {} to {}", local, remote_branch);
    let moved = if status.is_head {
        super::engine::ensure_clean_state(&repo, "reset the branch").and_then(|_| fast_forward(&repo, Some(&refname), remote_oid, "reset", &reflog))
    } else {
        repo.find_reference(&refname).and_then(|mut r| r.set_target(remote_oid, &reflog).map(|_| ())).map_err(GitError::from)
    };
    if let Err(e) = moved {
        if let Some(b) = &backup {
            let _ = repo.find_reference(b).and_then(|mut r| r.delete());
        }
        return Err(e);
    }
    let short = remote_branch.trim().trim_start_matches("refs/remotes/");
    if let Ok(mut b) = repo.find_branch(&local, BranchType::Local) {
        let _ = b.set_upstream(Some(short));
    }
    Ok(ResetToRemote { local, backup })
}

/// Which of the local branches `candidates` are ancestors of `head` (their tip is strictly behind
/// it), nearest first: the branch a stacked pull request is built on.
pub fn ancestor_branches(repo_path: &str, head: &str, candidates: &[String]) -> GitResult<Vec<String>> {
    let repo = Repository::open(repo_path).map_err(|e| git_err(e.message().to_string()))?;
    let remotes: Vec<String> = repo.remotes().map(|r| r.iter().flatten().map(str::to_string).collect()).unwrap_or_default();
    // A pull request branch of a teammate may only exist as a remote-tracking branch.
    let tip = |name: &str| {
        let peel = |b: git2::Branch| b.get().peel_to_commit().ok().map(|c| c.id());
        repo.find_branch(name, BranchType::Local).ok().and_then(peel).or_else(|| remotes.iter().find_map(|r| repo.find_branch(&format!("{}/{}", r, name), BranchType::Remote).ok().and_then(peel)))
    };
    let Some(head_tip) = tip(head) else { return Ok(Vec::new()) };
    let mut found: Vec<(usize, &String)> = candidates
        .iter()
        .take(500)
        .filter(|c| c.as_str() != head)
        .filter_map(|name| {
            let t = tip(name)?;
            if t == head_tip || !repo.graph_descendant_of(head_tip, t).unwrap_or(false) {
                return None;
            }
            let distance = repo.graph_ahead_behind(head_tip, t).map(|(ahead, _)| ahead).unwrap_or(usize::MAX);
            Some((distance, name))
        })
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(b.1)));
    Ok(found.into_iter().map(|(_, n)| n.clone()).collect())
}

/// Upstream of `branch` as configured ("origin/main"), even when not fetched.
#[cfg(test)]
pub fn upstream_of(repo: &Repository, branch: &str) -> Option<String> {
    let refname = format!("refs/heads/{}", branch);
    let remote = repo.branch_upstream_remote(&refname).ok()?.as_str()?.to_string();
    let merge = repo.config().ok()?.get_string(&format!("branch.{}.merge", branch)).ok()?;
    Some(format!("{}/{}", remote, merge.strip_prefix("refs/heads/").unwrap_or(&merge)))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use tempfile::TempDir;

    pub(crate) fn git(path: &str, args: &[&str]) -> String {
        let out = std::process::Command::new("git").args(args).current_dir(path).output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    pub(crate) fn commit_file(path: &str, file: &str, content: &str) {
        std::fs::write(std::path::Path::new(path).join(file), content).unwrap();
        git(path, &["add", "."]);
        git(path, &["commit", "-q", "-m", &format!("edit {}", file)]);
    }

    /// A bare remote (main, feature) cloned into `a` and `b`.
    pub(crate) fn remote_setup() -> (TempDir, String, String, String) {
        let root = TempDir::new().unwrap();
        let r = root.path().to_string_lossy().to_string();
        let seed = format!("{}/seed", r);
        std::fs::create_dir_all(&seed).unwrap();
        git(&seed, &["init", "-q", "--initial-branch=main"]);
        for c in [&seed] {
            git(c, &["config", "user.email", "s@s.com"]);
            git(c, &["config", "user.name", "Seed"]);
        }
        commit_file(&seed, "a.txt", "a\n");
        git(&seed, &["checkout", "-q", "-b", "feature"]);
        commit_file(&seed, "feat.txt", "feat\n");
        git(&seed, &["checkout", "-q", "main"]);
        let remote = format!("{}/remote.git", r);
        git(&r, &["clone", "-q", "--bare", &seed, &remote]);
        let a = format!("{}/a", r);
        let b = format!("{}/b", r);
        for c in [&a, &b] {
            git(&r, &["-c", "core.autocrlf=false", "clone", "-q", &remote, c]);
            git(c, &["config", "core.autocrlf", "false"]);
            git(c, &["config", "user.email", "c@c.com"]);
            git(c, &["config", "user.name", "Cloner"]);
        }
        (root, remote, a, b)
    }

    fn rev(path: &str, r: &str) -> String {
        git(path, &["rev-parse", r])
    }

    #[test]
    fn ancestor_branches_are_listed_nearest_first() {
        let (_root, _remote, a, _b) = remote_setup();
        git(&a, &["checkout", "-q", "-b", "one"]);
        commit_file(&a, "one.txt", "1\n");
        git(&a, &["checkout", "-q", "-b", "two"]);
        commit_file(&a, "two.txt", "2\n");
        git(&a, &["checkout", "-q", "-b", "three"]);
        commit_file(&a, "three.txt", "3\n");
        git(&a, &["checkout", "-q", "-b", "side", "main"]);
        commit_file(&a, "side.txt", "s\n");
        let candidates: Vec<String> = ["main", "one", "two", "three", "side", "missing"].iter().map(|s| s.to_string()).collect();
        assert_eq!(ancestor_branches(&a, "three", &candidates).unwrap(), vec!["two", "one", "main"]);
        assert_eq!(ancestor_branches(&a, "side", &candidates).unwrap(), vec!["main"]);
        assert!(ancestor_branches(&a, "nope", &candidates).unwrap().is_empty());
        // `feature` exists only as origin/feature here: it is not an ancestor of `side`, but it resolves.
        git(&a, &["checkout", "-q", "-b", "on-feature", "origin/feature"]);
        commit_file(&a, "x.txt", "x\n");
        let with_remote: Vec<String> = ["feature", "main"].iter().map(|s| s.to_string()).collect();
        assert_eq!(ancestor_branches(&a, "on-feature", &with_remote).unwrap(), vec!["feature", "main"]);
    }

    #[test]
    fn fast_forward_without_checkout_moves_only_the_ref() {
        let (_root, _remote, a, b) = remote_setup();
        git(&a, &["branch", "-q", "--track", "feature", "origin/feature"]);
        git(&b, &["checkout", "-q", "feature"]);
        commit_file(&b, "feat.txt", "feat 2\n");
        git(&b, &["push", "-q", "origin", "feature"]);
        git(&a, &["fetch", "-q"]);
        std::fs::write(format!("{}/a.txt", a), "local edit\n").unwrap();

        let r = fast_forward_branch(&a, "feature", None).unwrap();
        assert!(r.moved && !r.checked_out);
        assert_eq!(rev(&a, "feature"), rev(&a, "origin/feature"));
        assert_eq!(std::fs::read_to_string(format!("{}/a.txt", a)).unwrap(), "local edit\n", "work tree untouched");
        assert_eq!(git(&a, &["rev-parse", "--abbrev-ref", "HEAD"]), "main");
        assert!(!fast_forward_branch(&a, "feature", None).unwrap().moved, "already up to date");

        // Diverged: refused, nothing moves.
        git(&a, &["checkout", "-q", "feature"]);
        commit_file(&a, "local.txt", "x\n");
        git(&a, &["checkout", "-q", "main"]);
        commit_file(&b, "feat.txt", "feat 3\n");
        git(&b, &["push", "-q", "origin", "feature"]);
        git(&a, &["fetch", "-q"]);
        let before = rev(&a, "feature");
        let err = fast_forward_branch(&a, "feature", None).unwrap_err().to_string();
        assert!(err.contains("diverged"), "{err}");
        assert_eq!(rev(&a, "feature"), before);

        // A chosen ref works too; no upstream and no target is an error.
        git(&a, &["branch", "-q", "old", "main~0"]);
        git(&a, &["checkout", "-q", "-b", "ahead"]);
        commit_file(&a, "ahead.txt", "1\n");
        git(&a, &["checkout", "-q", "main"]);
        assert!(fast_forward_branch(&a, "old", Some("ahead")).unwrap().moved);
        assert_eq!(rev(&a, "old"), rev(&a, "ahead"));
        assert!(fast_forward_branch(&a, "ahead", None).unwrap_err().to_string().contains("no upstream"));
    }

    #[test]
    fn fast_forward_checked_out_branch_uses_a_safe_checkout_and_refuses_other_worktrees() {
        let (root, _remote, a, b) = remote_setup();
        commit_file(&b, "a.txt", "remote\n");
        git(&b, &["push", "-q", "origin", "main"]);
        git(&a, &["fetch", "-q"]);
        let r = fast_forward_branch(&a, "main", None).unwrap();
        assert!(r.moved && r.checked_out);
        assert_eq!(std::fs::read_to_string(format!("{}/a.txt", a)).unwrap(), "remote\n", "checked-out branch: files follow");

        // Checked out in another worktree: refused.
        let wt = format!("{}/wt", root.path().to_string_lossy());
        git(&a, &["worktree", "add", "-q", "--track", "-b", "feature", &wt, "origin/feature"]);
        commit_file(&b, "x.txt", "x\n");
        git(&b, &["checkout", "-q", "feature"]);
        commit_file(&b, "feat.txt", "more\n");
        git(&b, &["push", "-q", "origin", "feature"]);
        git(&a, &["fetch", "-q"]);
        let err = fast_forward_branch(&a, "feature", None).unwrap_err().to_string();
        assert!(err.contains("worktree") && err.contains("wt"), "{err}");
        // From the linked worktree, the main worktree's branch is refused too.
        git(&b, &["checkout", "-q", "main"]);
        commit_file(&b, "y.txt", "y\n");
        git(&b, &["push", "-q", "origin", "main"]);
        git(&wt, &["fetch", "-q"]);
        let err = fast_forward_branch(&wt, "main", Some("origin/main")).unwrap_err().to_string();
        assert!(err.contains("worktree"), "{err}");
    }

    #[test]
    fn delete_info_and_worktree_refusal() {
        let (root, _remote, a, _b) = remote_setup();
        git(&a, &["branch", "-q", "--track", "feature", "origin/feature"]);
        git(&a, &["branch", "-q", "merged"]);
        git(&a, &["checkout", "-q", "-b", "unmerged"]);
        commit_file(&a, "u.txt", "u\n");
        git(&a, &["checkout", "-q", "main"]);
        let wt = format!("{}/wt", root.path().to_string_lossy());
        git(&a, &["worktree", "add", "-q", "-b", "elsewhere", &wt]);

        let names: Vec<String> = ["main", "feature", "merged", "unmerged", "elsewhere", "ghost"].iter().map(|s| s.to_string()).collect();
        let info = delete_info(&a, &names).unwrap();
        let by = |n: &str| info.iter().find(|i| i.name == n).unwrap().clone();
        assert!(by("main").is_head);
        assert_eq!(by("feature").remote_branch, Some(("origin".to_string(), "feature".to_string())));
        assert!(!by("feature").unmerged, "merged into its upstream");
        assert!(by("merged").merged_into_head);
        assert!(!by("feature").merged_into_head, "pushed but not in HEAD: deleting it everywhere loses commits");
        assert!(!by("merged").unmerged && by("merged").remote_branch.is_none());
        assert!(by("unmerged").unmerged);
        assert!(by("elsewhere").worktree.as_deref().is_some_and(|p| p.ends_with("wt")), "{:?}", by("elsewhere"));
        assert!(!by("ghost").exists);

        let err = crate::git::GitEngine::delete_branch(&a, "elsewhere", true).unwrap_err().to_string();
        assert!(err.contains("worktree") && err.contains("wt"), "{err}");
        assert!(Repository::open(&a).unwrap().find_branch("elsewhere", BranchType::Local).is_ok());

        assert!(by("feature").remote_merged_into_head == by("feature").merged_into_head);

        // Local and remote together: both gone.
        crate::git::GitEngine::delete_branch(&a, "feature", false).unwrap();
        crate::git::GitEngine::delete_remote_branch(&a, "origin", "feature").unwrap();
        assert_eq!(git(&a, &["ls-remote", "--heads", "origin", "feature"]), "");
        assert!(Repository::open(&a).unwrap().find_reference("refs/remotes/origin/feature").is_err());
    }

    #[test]
    fn remote_branch_ahead_of_head_is_unmerged_and_deleted_only_with_a_lease() {
        let (_root, _remote, a, b) = remote_setup();
        // `feature` merged into a's main, so the local branch alone is safe to delete.
        git(&a, &["branch", "-q", "--track", "feature", "origin/feature"]);
        git(&a, &["merge", "-q", "--no-edit", "feature"]);
        let names = vec!["feature".to_string()];
        let info = delete_info(&a, &names).unwrap();
        assert!(info[0].merged_into_head && info[0].remote_merged_into_head);

        // A colleague pushes to origin/feature; once fetched, HEAD lacks that commit.
        git(&b, &["checkout", "-q", "feature"]);
        commit_file(&b, "theirs.txt", "theirs\n");
        git(&b, &["push", "-q", "origin", "feature"]);
        git(&a, &["fetch", "-q"]);
        let info = delete_info(&a, &names).unwrap();
        assert!(info[0].merged_into_head, "the local tip is still in HEAD");
        assert!(!info[0].remote_merged_into_head, "the remote tip is not");

        // Pushed again but not fetched: the lease refuses, the server keeps the branch.
        commit_file(&b, "more.txt", "more\n");
        git(&b, &["push", "-q", "origin", "feature"]);
        let err = crate::git::GitEngine::delete_remote_branch(&a, "origin", "feature").unwrap_err().to_string();
        assert!(err.contains("not fetched"), "{err}");
        assert_eq!(git(&a, &["ls-remote", "--heads", "origin", "feature"]).split_whitespace().next(), Some(rev(&b, "feature").as_str()));

        // Fetched: the deletion goes through.
        git(&a, &["fetch", "-q"]);
        crate::git::GitEngine::delete_remote_branch(&a, "origin", "feature").unwrap();
        assert_eq!(git(&a, &["ls-remote", "--heads", "origin", "feature"]), "");
    }

    #[test]
    fn a_branch_being_rebased_counts_as_checked_out() {
        let (root, _remote, a, _b) = remote_setup();
        // `topic` and main both change the same line: rebasing topic stops on a conflict.
        git(&a, &["checkout", "-q", "-b", "topic"]);
        commit_file(&a, "a.txt", "topic\n");
        git(&a, &["checkout", "-q", "main"]);
        commit_file(&a, "a.txt", "main\n");
        let wt = format!("{}/wt", root.path().to_string_lossy());
        git(&a, &["worktree", "add", "-q", "--detach", &wt, "main"]);
        let _ = std::process::Command::new("git").args(["-C", &wt, "rebase", "main", "topic"]).output().unwrap();
        let state = Repository::open(&wt).unwrap().state();
        assert!(matches!(state, git2::RepositoryState::RebaseMerge | git2::RepositoryState::RebaseInteractive), "the rebase stopped: {:?}", state);

        let names = vec!["topic".to_string()];
        let info = delete_info(&a, &names).unwrap();
        assert!(info[0].worktree.as_deref().is_some_and(|p| p.ends_with("wt")), "{:?}", info[0]);
        assert!(crate::git::GitEngine::delete_branch(&a, "topic", true).is_err());
        // In the worktree itself (HEAD detached by the rebase): the current branch.
        assert!(delete_info(&wt, &names).unwrap()[0].is_head);
    }

    #[test]
    fn diverged_remote_checkout_reset_keeps_a_backup() {
        let (_root, _remote, a, b) = remote_setup();
        git(&a, &["branch", "-q", "--track", "feature", "origin/feature"]);
        let st = remote_checkout_status(&a, "origin/feature").unwrap();
        assert!(st.local_exists && st.same && st.ahead == 0);

        // Local commit + remote commit: diverged.
        git(&a, &["checkout", "-q", "feature"]);
        commit_file(&a, "local.txt", "mine\n");
        let local_tip = rev(&a, "feature");
        git(&a, &["checkout", "-q", "main"]);
        git(&b, &["checkout", "-q", "feature"]);
        commit_file(&b, "feat.txt", "theirs\n");
        git(&b, &["push", "-q", "origin", "feature"]);
        git(&a, &["fetch", "-q"]);
        let st = remote_checkout_status(&a, "origin/feature").unwrap();
        assert_eq!((st.ahead, st.behind, st.same, st.is_head), (1, 1, false, false));
        assert!(st.unpushed[0].ends_with("edit local.txt"), "{:?}", st.unpushed);

        let err = reset_branch_to_remote(&a, "origin/feature", false).unwrap_err().to_string();
        assert!(err.contains("1 commit not on origin/feature") && err.contains("edit local.txt"), "{err}");
        assert_eq!(rev(&a, "feature"), local_tip, "refused: nothing moved");

        let r = reset_branch_to_remote(&a, "origin/feature", true).unwrap();
        assert_eq!(rev(&a, "feature"), rev(&a, "origin/feature"));
        let backup = r.backup.unwrap();
        assert!(backup.starts_with("refs/gitsu-backup/branches/feature/"), "{backup}");
        assert_eq!(rev(&a, &backup), local_tip, "the dropped commit is kept");

        // Checked-out branch only behind: reset without backup, files follow.
        git(&b, &["checkout", "-q", "main"]);
        commit_file(&b, "a.txt", "remote\n");
        git(&b, &["push", "-q", "origin", "main"]);
        git(&a, &["fetch", "-q"]);
        let st = remote_checkout_status(&a, "origin/main").unwrap();
        assert!(st.is_head && st.ahead == 0 && st.behind == 1);
        assert!(reset_branch_to_remote(&a, "origin/main", false).unwrap().backup.is_none());
        assert_eq!(std::fs::read_to_string(format!("{}/a.txt", a)).unwrap(), "remote\n");
        git(&a, &["branch", "-q", "-D", "feature"]);
        assert!(!remote_checkout_status(&a, "origin/feature").unwrap().local_exists);
    }

    #[test]
    fn upstream_set_change_unset_and_unpushed() {
        let (_root, _remote, a, _b) = remote_setup();
        git(&a, &["branch", "-q", "topic"]);
        let repo = Repository::open(&a).unwrap();
        assert_eq!(upstream_of(&repo, "topic"), None);
        set_upstream(&a, "topic", Some("origin/feature")).unwrap();
        assert_eq!(upstream_of(&repo, "topic").as_deref(), Some("origin/feature"));
        set_upstream(&a, "topic", Some("origin/main")).unwrap();
        assert_eq!(upstream_of(&repo, "topic").as_deref(), Some("origin/main"));
        // Not pushed yet: written to the config.
        set_upstream(&a, "topic", Some("origin/topic")).unwrap();
        assert_eq!(upstream_of(&repo, "topic").as_deref(), Some("origin/topic"));
        assert!(set_upstream(&a, "topic", Some("nowhere/topic")).is_err());
        assert!(set_upstream(&a, "topic", Some("origin/bad..name")).is_err());
        set_upstream(&a, "topic", None).unwrap();
        assert_eq!(upstream_of(&repo, "topic"), None);
        set_upstream(&a, "topic", None).unwrap();
        assert!(set_upstream(&a, "missing", None).is_err());
    }
}
