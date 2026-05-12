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
        // Use `git submodule status` for status info
        let status_output = std::process::Command::new("git")
            .args(["submodule", "status"])
            .current_dir(repo_path)
            .output()
            .map_err(|e| format!("Failed to get submodule status: {}", e))?;

        let status_text = String::from_utf8_lossy(&status_output.stdout);

        // Use git2 to get URL and branch from config
        let repo = git2::Repository::open(repo_path).map_err(|e| e.to_string())?;
        let mut result = Vec::new();

        for line in status_text.lines() {
            if line.len() < 42 { continue; }
            let prefix = &line[..1];
            let rest = &line[1..];
            let parts: Vec<&str> = rest.splitn(3, ' ').collect();
            if parts.len() < 2 { continue; }

            let sha = parts[0].to_string();
            let path = parts[1].to_string();
            let is_initialized = prefix != "-";
            let has_changes = prefix == "+";

            // Get URL from git config
            let url_key = format!("submodule.{}.url", path);
            let url = repo.config()
                .and_then(|cfg| cfg.get_string(&url_key))
                .unwrap_or_default();

            let branch_key = format!("submodule.{}.branch", path);
            let branch = repo.config()
                .and_then(|cfg| cfg.get_string(&branch_key))
                .unwrap_or_else(|_| "HEAD".to_string());

            result.push(SubmoduleInfo {
                path,
                url,
                branch,
                sha,
                is_initialized,
                has_changes,
            });
        }

        Ok(result)
    }

    pub fn init_submodules(repo_path: &str, path: Option<&str>) -> Result<(), String> {
        let mut args = vec!["submodule", "init"];
        if let Some(p) = path { args.push(p); }

        let output = std::process::Command::new("git")
            .args(&args)
            .current_dir(repo_path)
            .output()
            .map_err(|e| format!("Failed to init submodules: {}", e))?;

        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string());
        }
        Ok(())
    }

    pub fn update_submodules(repo_path: &str, path: Option<&str>, recursive: bool, init: bool) -> Result<(), String> {
        let mut args = vec!["submodule", "update"];
        if init { args.push("--init"); }
        if recursive { args.push("--recursive"); }
        if let Some(p) = path { args.push(p); }

        let output = std::process::Command::new("git")
            .args(&args)
            .current_dir(repo_path)
            .output()
            .map_err(|e| format!("Failed to update submodules: {}", e))?;

        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string());
        }
        Ok(())
    }

    pub fn sync_submodules(repo_path: &str, recursive: bool) -> Result<(), String> {
        let mut args = vec!["submodule", "sync"];
        if recursive { args.push("--recursive"); }

        let output = std::process::Command::new("git")
            .args(&args)
            .current_dir(repo_path)
            .output()
            .map_err(|e| format!("Failed to sync submodules: {}", e))?;

        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string());
        }
        Ok(())
    }
}
