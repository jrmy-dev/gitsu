use crate::util::run_git;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeInfo {
    pub path: String,
    pub branch: String,
    pub head_sha: String,
    pub is_main: bool,
    pub is_prunable: bool,
    pub is_detached: bool,
    pub is_locked: bool,
    /// Reason given when the worktree was locked (empty when none).
    #[serde(default)]
    pub lock_reason: String,
}

pub struct WorktreeEngine;

impl WorktreeEngine {
    pub fn list_worktrees(repo_path: &str) -> Result<Vec<WorktreeInfo>, String> {
        let stdout = run_git(repo_path, &["worktree", "list", "--porcelain"])?;
        let mut worktrees = Vec::new();
        let mut current: Option<WorktreeInfo> = None;

        for line in stdout.lines() {
            if let Some(wt_path) = line.strip_prefix("worktree ") {
                if let Some(wt) = current.take() {
                    worktrees.push(wt);
                }
                current = Some(WorktreeInfo {
                    path: wt_path.to_string(),
                    branch: String::new(),
                    head_sha: String::new(),
                    is_main: worktrees.is_empty(),
                    is_prunable: false,
                    is_detached: false,
                    is_locked: false,
                    lock_reason: String::new(),
                });
            } else if let Some(sha) = line.strip_prefix("HEAD ") {
                if let Some(ref mut wt) = current {
                    wt.head_sha = sha.to_string();
                }
            } else if let Some(branch) = line.strip_prefix("branch ") {
                if let Some(ref mut wt) = current {
                    wt.branch = branch.to_string();
                }
            } else if line == "detached" {
                if let Some(ref mut wt) = current {
                    wt.is_detached = true;
                    wt.branch = "detached".to_string();
                }
            } else if line == "locked" || line.starts_with("locked ") {
                if let Some(ref mut wt) = current {
                    wt.is_locked = true;
                    wt.lock_reason = line.strip_prefix("locked ").unwrap_or("").to_string();
                }
            } else if line.starts_with("prunable ") {
                if let Some(ref mut wt) = current {
                    wt.is_prunable = true;
                }
            }
        }
        if let Some(wt) = current {
            worktrees.push(wt);
        }

        Ok(worktrees)
    }

    pub fn add_worktree(repo_path: &str, path: &str, branch: &str) -> Result<(), String> {
        reject_option_like(&[path, branch])?;
        let path = crate::util::git_path_arg(repo_path, path)?;
        run_git(repo_path, &["worktree", "add", &path, branch])
            .map(|_| ())
            .map_err(|e| format!("Failed to add worktree: {}", e))
    }

    pub fn add_worktree_new_branch(repo_path: &str, path: &str, branch: &str) -> Result<(), String> {
        reject_option_like(&[path, branch])?;
        let path = crate::util::git_path_arg(repo_path, path)?;
        run_git(repo_path, &["worktree", "add", "-b", branch, &path])
            .map(|_| ())
            .map_err(|e| format!("Failed to add worktree with new branch: {}", e))
    }

    /// `git worktree add -b <branch> <path> <base>`.
    pub fn add_worktree_from(repo_path: &str, path: &str, branch: &str, base: &str) -> Result<(), String> {
        reject_option_like(&[path, branch, base])?;
        let path = crate::util::git_path_arg(repo_path, path)?;
        run_git(repo_path, &["worktree", "add", "-b", branch, &path, base])
            .map(|_| ())
            .map_err(|e| format!("Failed to add worktree with new branch: {}", e))
    }

    pub fn remove_worktree(repo_path: &str, path: &str, force: bool) -> Result<(), String> {
        reject_option_like(&[path])?;
        let path = crate::util::git_path_arg(repo_path, path)?;
        let mut args = vec!["worktree", "remove"];
        if force { args.push("--force"); }
        args.push(&path);

        run_git(repo_path, &args)
            .map(|_| ())
            .map_err(|e| format!("Failed to remove worktree: {}", e))
    }

    pub fn prune_worktrees(repo_path: &str) -> Result<(), String> {
        run_git(repo_path, &["worktree", "prune"])
            .map(|_| ())
            .map_err(|e| format!("Failed to prune worktrees: {}", e))
    }

    /// New worktree at `path` checking out `start_point` (branch, tag or commit): on a new
    /// branch `new_branch`, or detached when None.
    pub fn add_worktree_at(repo_path: &str, path: &str, new_branch: Option<&str>, start_point: &str) -> Result<(), String> {
        reject_option_like(&[path, start_point])?;
        if let Some(b) = new_branch {
            reject_option_like(&[b])?;
        }
        let path = crate::util::git_path_arg(repo_path, path)?;
        let mut args = vec!["worktree", "add"];
        match new_branch {
            Some(b) => args.extend(["-b", b]),
            None => args.push("--detach"),
        }
        args.extend([path.as_str(), start_point]);
        run_git(repo_path, &args)
            .map(|_| ())
            .map_err(|e| format!("Failed to add worktree: {}", e))
    }

    /// Locked worktrees are never pruned (a removable drive, a network share).
    pub fn lock_worktree(repo_path: &str, path: &str, reason: Option<&str>) -> Result<(), String> {
        reject_option_like(&[path])?;
        let path = crate::util::git_path_arg(repo_path, path)?;
        let mut args = vec!["worktree", "lock"];
        if let Some(r) = reason.map(str::trim).filter(|r| !r.is_empty()) {
            args.extend(["--reason", r]);
        }
        args.push(&path);
        run_git(repo_path, &args)
            .map(|_| ())
            .map_err(|e| format!("Failed to lock worktree: {}", e))
    }

    pub fn unlock_worktree(repo_path: &str, path: &str) -> Result<(), String> {
        reject_option_like(&[path])?;
        let path = crate::util::git_path_arg(repo_path, path)?;
        run_git(repo_path, &["worktree", "unlock", &path])
            .map(|_| ())
            .map_err(|e| format!("Failed to unlock worktree: {}", e))
    }

    /// Reconnects worktrees and the repository after either was moved by hand. `paths`: the
    /// new locations of moved worktrees (none repairs the links git can find itself).
    pub fn repair_worktrees(repo_path: &str, paths: &[String]) -> Result<String, String> {
        let refs: Vec<&str> = paths.iter().map(String::as_str).collect();
        reject_option_like(&refs)?;
        let translated = paths
            .iter()
            .map(|p| crate::util::git_path_arg(repo_path, p))
            .collect::<Result<Vec<_>, _>>()?;
        let mut args = vec!["worktree", "repair"];
        args.extend(translated.iter().map(String::as_str));
        let out = crate::util::git_output(repo_path, &args)?;
        let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        if !out.status.success() {
            return Err(format!("Failed to repair worktrees: {}", text.trim()));
        }
        Ok(text.trim().to_string())
    }

    /// Removes the worktree at `path`, then (with `delete_branch`) the local branch it had
    /// checked out. Once the worktree is gone, a branch that cannot be deleted is reported in
    /// the result, not as an error: the caller must still close the removed folder's tab.
    pub fn remove_worktree_and_branch(
        repo_path: &str,
        path: &str,
        force: bool,
        delete_branch: bool,
        force_branch: bool,
    ) -> Result<WorktreeRemoval, String> {
        let branch = Self::list_worktrees(repo_path)?
            .into_iter()
            .find(|w| same_path(&w.path, path))
            .filter(|w| !w.is_detached)
            .and_then(|w| w.branch.strip_prefix("refs/heads/").map(str::to_string));
        Self::remove_worktree(repo_path, path, force)?;
        let mut result = WorktreeRemoval::default();
        if let Some(b) = branch.filter(|_| delete_branch) {
            match crate::git::GitEngine::delete_branch(repo_path, &b, force_branch) {
                Ok(()) => result.branch_deleted = Some(b),
                Err(e) => result.branch_error = Some(format!("Branch '{}' was kept: {}", b, e)),
            }
        }
        Ok(result)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct WorktreeRemoval {
    pub branch_deleted: Option<String>,
    pub branch_error: Option<String>,
}

/// `git worktree list` prints forward slashes (and Linux paths in WSL); the UI may pass either.
fn same_path(listed: &str, given: &str) -> bool {
    let norm = |p: &str| p.replace('\\', "/").trim_end_matches('/').to_lowercase();
    if norm(listed) == norm(given) || norm(given).ends_with(&norm(listed)) {
        return true;
    }
    // Git prints long names; the caller may hold an 8.3 short one (C:\Users\RUNNER~1) or a link.
    matches!((std::fs::canonicalize(listed), std::fs::canonicalize(given)), (Ok(a), Ok(b)) if a == b)
}

fn reject_option_like(values: &[&str]) -> Result<(), String> {
    match values.iter().find(|v| v.trim().is_empty() || v.starts_with('-')) {
        Some(v) => Err(format!("Invalid worktree argument: '{}'", v)),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(dir: &str, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn setup() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("repo");
        std::fs::create_dir(&p).unwrap();
        let p = p.to_str().unwrap().to_string();
        git(&p, &["init", "--initial-branch=main"]);
        git(&p, &["config", "user.email", "t@t.com"]);
        git(&p, &["config", "user.name", "T"]);
        std::fs::write(format!("{}/a.txt", p), "a\n").unwrap();
        git(&p, &["add", "-A"]);
        git(&p, &["commit", "-m", "c1"]);
        (dir, p)
    }

    #[test]
    fn lock_unlock_reports_reason() {
        let (dir, p) = setup();
        let wt = dir.path().join("wt1");
        let wt = wt.to_str().unwrap();
        WorktreeEngine::add_worktree_at(&p, wt, Some("feat"), "main").unwrap();
        WorktreeEngine::lock_worktree(&p, wt, Some("on a USB drive")).unwrap();
        let listed = WorktreeEngine::list_worktrees(&p).unwrap();
        let entry = listed.iter().find(|w| !w.is_main).unwrap();
        assert!(entry.is_locked);
        assert_eq!(entry.lock_reason, "on a USB drive");
        // A locked worktree cannot be removed without unlocking.
        assert!(WorktreeEngine::remove_worktree(&p, wt, false).is_err());
        WorktreeEngine::unlock_worktree(&p, wt).unwrap();
        assert!(!WorktreeEngine::list_worktrees(&p).unwrap().iter().any(|w| w.is_locked));
        assert_eq!(WorktreeEngine::repair_worktrees(&p, &[]).map(|_| ()), Ok(()));
    }

    #[test]
    fn remove_also_deletes_branch() {
        let (dir, p) = setup();
        let wt = dir.path().join("wt2");
        let wt = wt.to_str().unwrap();
        WorktreeEngine::add_worktree_at(&p, wt, Some("topic"), "HEAD").unwrap();
        let removal = WorktreeEngine::remove_worktree_and_branch(&p, wt, false, true, false).unwrap();
        assert_eq!(removal.branch_deleted.as_deref(), Some("topic"));
        assert!(!std::path::Path::new(wt).exists());
        assert!(git(&p, &["branch", "--list", "topic"]).is_empty());
    }

    #[test]
    fn detached_worktree_from_commit_keeps_no_branch() {
        let (dir, p) = setup();
        let sha = git(&p, &["rev-parse", "HEAD"]);
        let wt = dir.path().join("wt3");
        let wt = wt.to_str().unwrap();
        WorktreeEngine::add_worktree_at(&p, wt, None, &sha).unwrap();
        let entry = WorktreeEngine::list_worktrees(&p).unwrap().into_iter().find(|w| !w.is_main).unwrap();
        assert!(entry.is_detached);
        assert_eq!(entry.head_sha, sha);
        assert_eq!(WorktreeEngine::remove_worktree_and_branch(&p, wt, false, true, false).unwrap(), WorktreeRemoval::default());
    }

    #[test]
    fn branch_that_cannot_be_deleted_does_not_fail_the_removal() {
        let (dir, p) = setup();
        let wt = dir.path().join("wt4");
        let wt = wt.to_str().unwrap();
        WorktreeEngine::add_worktree_at(&p, wt, Some("unmerged"), "HEAD").unwrap();
        std::fs::write(format!("{}/only-here.txt", wt), "x").unwrap();
        git(wt, &["add", "-A"]);
        git(wt, &["commit", "-m", "only on the branch"]);
        let removal = WorktreeEngine::remove_worktree_and_branch(&p, wt, false, true, false).unwrap();
        assert!(!std::path::Path::new(wt).exists(), "worktree removed");
        assert_eq!(removal.branch_deleted, None);
        assert!(removal.branch_error.as_deref().unwrap_or("").contains("not fully merged"), "{removal:?}");
        assert!(!git(&p, &["branch", "--list", "unmerged"]).is_empty());
    }

    #[test]
    fn option_like_arguments_are_refused() {
        let (_dir, p) = setup();
        assert!(WorktreeEngine::add_worktree_at(&p, "-x", None, "HEAD").is_err());
        assert!(WorktreeEngine::lock_worktree(&p, "--all", None).is_err());
    }
}
