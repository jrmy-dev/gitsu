//! Sparse checkout through `git sparse-checkout` (its settings live in the worktree config,
//! which libgit2 does not read).

use serde::Serialize;

use crate::util::{git_output_with_stdin, run_git};

#[derive(Debug, Clone, Serialize)]
pub struct SparseStatus {
    pub enabled: bool,
    /// Cone mode: patterns are directories.
    pub cone: bool,
    pub patterns: Vec<String>,
}

fn config_bool(repo_path: &str, key: &str) -> bool {
    run_git(repo_path, &["config", "--bool", key]).map(|v| v.trim() == "true").unwrap_or(false)
}

pub fn status(repo_path: &str) -> Result<SparseStatus, String> {
    let enabled = config_bool(repo_path, "core.sparseCheckout");
    let cone = config_bool(repo_path, "core.sparseCheckoutCone");
    let patterns = if enabled {
        run_git(repo_path, &["sparse-checkout", "list"])
            .map(|out| out.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect())
            .unwrap_or_default()
    } else {
        vec![]
    };
    Ok(SparseStatus { enabled, cone, patterns })
}

/// Enables sparse checkout when needed and keeps only `patterns` in the working tree.
/// Patterns go through stdin, so one starting with `-` is never read as an option.
pub fn set(repo_path: &str, patterns: &[String], cone: bool) -> Result<(), String> {
    let list: Vec<&str> = patterns.iter().map(|p| p.trim()).filter(|p| !p.is_empty()).collect();
    let mut input = list.join("\n");
    input.push('\n');
    let mode = if cone { "--cone" } else { "--no-cone" };
    let out = git_output_with_stdin(repo_path, &["sparse-checkout", "set", mode, "--stdin"], &[], Some(input.into_bytes()))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(format!("Sparse checkout failed: {}", stderr));
    }
    Ok(())
}

/// Applies the patterns again (after a merge or checkout brought back files outside them).
pub fn reapply(repo_path: &str) -> Result<(), String> {
    run_git(repo_path, &["sparse-checkout", "reapply"])
        .map(|_| ())
        .map_err(|e| format!("Sparse checkout reapply failed: {}", e))
}

/// Restores every file and turns sparse checkout off.
pub fn disable(repo_path: &str) -> Result<(), String> {
    run_git(repo_path, &["sparse-checkout", "disable"])
        .map(|_| ())
        .map_err(|e| format!("Could not disable sparse checkout: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use std::process::Command;

    fn git(dir: &str, args: &[&str]) {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn set_patterns_then_disable() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_str().unwrap();
        git(p, &["init", "--initial-branch=main"]);
        git(p, &["config", "user.email", "t@t.com"]);
        git(p, &["config", "user.name", "T"]);
        for f in ["root.txt", "a/one.txt", "b/two.txt", "b/deep/three.txt"] {
            let path = dir.path().join(f);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, f).unwrap();
        }
        git(p, &["add", "-A"]);
        git(p, &["commit", "-m", "init"]);

        assert!(!status(p).unwrap().enabled);
        set(p, &["a".to_string()], true).unwrap();
        let st = status(p).unwrap();
        assert!(st.enabled && st.cone);
        assert_eq!(st.patterns, vec!["a".to_string()]);
        assert!(dir.path().join("a/one.txt").exists());
        assert!(dir.path().join("root.txt").exists(), "cone mode keeps top-level files");
        assert!(!dir.path().join("b/two.txt").exists());

        set(p, &["a".to_string(), "b/deep".to_string()], true).unwrap();
        assert!(dir.path().join("b/deep/three.txt").exists());
        // Cone mode also keeps the files directly inside parent directories.
        assert!(dir.path().join("b/two.txt").exists());
        set(p, &["a".to_string()], true).unwrap();
        assert!(!dir.path().join("b/deep/three.txt").exists());
        reapply(p).unwrap();

        disable(p).unwrap();
        assert!(!status(p).unwrap().enabled);
        assert!(Path::new(&dir.path().join("b/two.txt")).exists());
    }
}
