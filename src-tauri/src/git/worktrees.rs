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
        let output = std::process::Command::new("git")
            .args(["worktree", "list", "--porcelain"])
            .current_dir(repo_path)
            .output()
            .map_err(|e| format!("Failed to list worktrees: {}", e))?;

        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string());
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        let mut worktrees = Vec::new();
        let mut current: Option<WorktreeInfo> = None;

        for line in stdout.lines() {
            if line.starts_with("worktree ") {
                if let Some(wt) = current.take() {
                    worktrees.push(wt);
                }
                current = Some(WorktreeInfo {
                    path: line[9..].to_string(),
                    branch: String::new(),
                    head_sha: String::new(),
                    is_main: worktrees.is_empty(),
                    is_prunable: false,
                    is_detached: false,
                    is_locked: false,
                });
            } else if line.starts_with("HEAD ") {
                if let Some(ref mut wt) = current {
                    wt.head_sha = line[5..].to_string();
                }
            } else if line.starts_with("branch ") {
                if let Some(ref mut wt) = current {
                    wt.branch = line[7..].to_string();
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
        let output = std::process::Command::new("git")
            .args(["worktree", "add", path, branch])
            .current_dir(repo_path)
            .output()
            .map_err(|e| format!("Failed to add worktree: {}", e))?;

        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string());
        }
        Ok(())
    }

    pub fn add_worktree_new_branch(repo_path: &str, path: &str, branch: &str) -> Result<(), String> {
        let output = std::process::Command::new("git")
            .args(["worktree", "add", "-b", branch, path])
            .current_dir(repo_path)
            .output()
            .map_err(|e| format!("Failed to add worktree with new branch: {}", e))?;

        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string());
        }
        Ok(())
    }

    pub fn remove_worktree(repo_path: &str, path: &str, force: bool) -> Result<(), String> {
        let mut args = vec!["worktree", "remove"];
        if force { args.push("--force"); }
        args.push(path);

        let output = std::process::Command::new("git")
            .args(&args)
            .current_dir(repo_path)
            .output()
            .map_err(|e| format!("Failed to remove worktree: {}", e))?;

        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string());
        }
        Ok(())
    }

    pub fn prune_worktrees(repo_path: &str) -> Result<(), String> {
        let output = std::process::Command::new("git")
            .args(["worktree", "prune"])
            .current_dir(repo_path)
            .output()
            .map_err(|e| format!("Failed to prune worktrees: {}", e))?;

        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string());
        }
        Ok(())
    }
}
