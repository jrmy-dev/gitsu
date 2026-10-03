use crate::util::run_git;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubmoduleInfo {
    pub path: String,
    pub url: String,
    pub branch: String,
    pub sha: String,
    pub is_initialized: bool,
    pub has_changes: bool,
}

pub struct SubmoduleEngine;

impl SubmoduleEngine {
    pub fn list_submodules(repo_path: &str) -> Result<Vec<SubmoduleInfo>, String> {
        let repo = git2::Repository::open(repo_path).map_err(crate::error::user_error)?;
        let submodules = repo.submodules().map_err(crate::error::user_error)?;
        let mut result = Vec::with_capacity(submodules.len());

        for sm in &submodules {
            let path = sm.path().to_string_lossy().replace('\\', "/");
            let name = sm.name().unwrap_or(&path).to_string();
            let status = repo
                .submodule_status(&name, git2::SubmoduleIgnore::None)
                .unwrap_or(git2::SubmoduleStatus::empty());

            // Same semantics as the `git submodule status` prefixes: '-' uninitialized, '+' commit differs.
            let is_initialized = !status.contains(git2::SubmoduleStatus::WD_UNINITIALIZED)
                && status.contains(git2::SubmoduleStatus::IN_WD);
            let has_changes = status.intersects(
                git2::SubmoduleStatus::WD_MODIFIED
                    | git2::SubmoduleStatus::WD_INDEX_MODIFIED
                    | git2::SubmoduleStatus::WD_WD_MODIFIED,
            );
            let sha = sm
                .workdir_id()
                .or_else(|| sm.index_id())
                .or_else(|| sm.head_id())
                .map(|id| id.to_string())
                .unwrap_or_default();

            result.push(SubmoduleInfo {
                path,
                // `url()` reads .git/config first and falls back to .gitmodules.
                url: sm.url().unwrap_or_default().to_string(),
                branch: sm.branch().unwrap_or("HEAD").to_string(),
                sha,
                is_initialized,
                has_changes,
            });
        }

        Ok(result)
    }

    pub fn init_submodules(repo_path: &str, path: Option<&str>) -> Result<(), String> {
        run_git(repo_path, &init_args(path))
            .map(|_| ())
            .map_err(|e| format!("Failed to init submodules: {}", e))
    }

    pub fn update_submodules(repo_path: &str, path: Option<&str>, recursive: bool, init: bool) -> Result<(), String> {
        run_git(repo_path, &update_args(path, recursive, init))
            .map(|_| ())
            .map_err(|e| format!("Failed to update submodules: {}", e))
    }

    pub fn sync_submodules(repo_path: &str, recursive: bool) -> Result<(), String> {
        let mut args = vec!["submodule", "sync"];
        if recursive { args.push("--recursive"); }

        run_git(repo_path, &args)
            .map(|_| ())
            .map_err(|e| format!("Failed to sync submodules: {}", e))
    }
}

/// Paths always follow `--` so a path starting with `-` is never parsed as an option.
fn init_args(path: Option<&str>) -> Vec<&str> {
    let mut args = vec!["submodule", "init"];
    if let Some(p) = path {
        args.extend(["--", p]);
    }
    args
}

fn update_args(path: Option<&str>, recursive: bool, init: bool) -> Vec<&str> {
    let mut args = vec!["submodule", "update"];
    if init { args.push("--init"); }
    if recursive { args.push("--recursive"); }
    if let Some(p) = path {
        args.extend(["--", p]);
    }
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_follow_double_dash() {
        assert_eq!(init_args(None), ["submodule", "init"]);
        assert_eq!(init_args(Some("--evil")), ["submodule", "init", "--", "--evil"]);
        assert_eq!(
            update_args(Some("-x"), true, true),
            ["submodule", "update", "--init", "--recursive", "--", "-x"]
        );
        assert_eq!(update_args(None, false, false), ["submodule", "update"]);
    }

    #[test]
    fn option_like_path_is_not_an_option() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_str().unwrap();
        git2::Repository::init(dir.path()).unwrap();
        // Without "--", git would treat this as an (unknown) option; with it, it is a pathspec.
        let err = SubmoduleEngine::init_submodules(cwd, Some("--recursive")).unwrap_err();
        assert!(err.contains("pathspec"), "{err}");
    }
}
