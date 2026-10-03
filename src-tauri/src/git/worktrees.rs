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
            } else if line == "locked" {
                if let Some(ref mut wt) = current {
                    wt.is_locked = true;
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
        run_git(repo_path, &["worktree", "add", path, branch])
            .map(|_| ())
            .map_err(|e| format!("Failed to add worktree: {}", e))
    }

    pub fn add_worktree_new_branch(repo_path: &str, path: &str, branch: &str) -> Result<(), String> {
        reject_option_like(&[path, branch])?;
        run_git(repo_path, &["worktree", "add", "-b", branch, path])
            .map(|_| ())
            .map_err(|e| format!("Failed to add worktree with new branch: {}", e))
    }

    pub fn remove_worktree(repo_path: &str, path: &str, force: bool) -> Result<(), String> {
        reject_option_like(&[path])?;
        let mut args = vec!["worktree", "remove"];
        if force { args.push("--force"); }
        args.push(path);

        run_git(repo_path, &args)
            .map(|_| ())
            .map_err(|e| format!("Failed to remove worktree: {}", e))
    }

    pub fn prune_worktrees(repo_path: &str) -> Result<(), String> {
        run_git(repo_path, &["worktree", "prune"])
            .map(|_| ())
            .map_err(|e| format!("Failed to prune worktrees: {}", e))
    }
}

fn reject_option_like(values: &[&str]) -> Result<(), String> {
    match values.iter().find(|v| v.trim().is_empty() || v.starts_with('-')) {
        Some(v) => Err(format!("Invalid worktree argument: '{}'", v)),
        None => Ok(()),
    }
}
