//! "Repository maintenance": `git maintenance run --task=gc` (Git 2.30+, else `git gc`).

use serde::Serialize;
use std::path::Path;

/// Arguments for the installed Git (`(major, minor)`).
pub fn maintenance_args(version: Option<(u32, u32)>) -> Vec<&'static str> {
    match version {
        Some(v) if v < (2, 30) => vec!["gc"],
        _ => vec!["maintenance", "run", "--task=gc"],
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct MaintenanceResult {
    /// The command that ran, for the result message.
    pub command: String,
    pub size_before: u64,
    pub size_after: u64,
}

/// Total size of the files under `dir` (the object database).
pub fn dir_size(dir: &Path) -> u64 {
    let mut total = 0;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&d) else { continue };
        for e in entries.flatten() {
            match e.file_type() {
                Ok(t) if t.is_dir() => stack.push(e.path()),
                Ok(t) if t.is_file() => total += e.metadata().map(|m| m.len()).unwrap_or(0),
                _ => {}
            }
        }
    }
    total
}

/// Runs the maintenance of the repository at `repo_path`, stopped when `cancelled` returns true.
pub fn run(repo_path: &str, cancelled: &dyn Fn() -> bool) -> Result<MaintenanceResult, String> {
    let repo = git2::Repository::open(repo_path).map_err(crate::error::user_error)?;
    let common = match std::fs::read_to_string(repo.path().join("commondir")) {
        Ok(rel) => repo.path().join(rel.trim()),
        Err(_) => repo.path().to_path_buf(),
    };
    let objects = common.join("objects");
    let cwd = repo.workdir().unwrap_or(repo.path()).to_string_lossy().into_owned();
    let version = crate::util::run_git(&cwd, &["version"]).ok().and_then(|v| super::hooks::parse_git_version(&v));
    let args = maintenance_args(version);
    let size_before = dir_size(&objects);
    let out = crate::util::git_output_limited(&cwd, &args, &[], None, &crate::util::RunLimits::bounded(cancelled))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() { format!("git {} failed ({})", args.join(" "), out.status) } else { stderr });
    }
    Ok(MaintenanceResult { command: format!("git {}", args.join(" ")), size_before, size_after: dir_size(&objects) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_follows_git_version() {
        assert_eq!(maintenance_args(Some((2, 29))), ["gc"]);
        assert_eq!(maintenance_args(Some((2, 30))), ["maintenance", "run", "--task=gc"]);
        assert_eq!(maintenance_args(None), ["maintenance", "run", "--task=gc"]);
    }

    #[test]
    fn gc_packs_loose_objects() {
        let dir = tempfile::tempdir().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        let sig = git2::Signature::now("T", "t@t").unwrap();
        let mut parent: Option<git2::Oid> = None;
        for i in 0..5 {
            std::fs::write(dir.path().join(format!("f{i}.txt")), "x".repeat(2000 + i)).unwrap();
            let mut index = repo.index().unwrap();
            index.add_all(["*"], git2::IndexAddOption::DEFAULT, None).unwrap();
            index.write().unwrap();
            let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
            let parents: Vec<git2::Commit> = parent.iter().map(|p| repo.find_commit(*p).unwrap()).collect();
            let refs: Vec<&git2::Commit> = parents.iter().collect();
            parent = Some(repo.commit(Some("HEAD"), &sig, &sig, "c", &tree, &refs).unwrap());
        }
        let result = run(&dir.path().to_string_lossy(), &|| false).unwrap();
        assert!(result.command.starts_with("git "));
        assert!(result.size_before > 0);
        let packs = std::fs::read_dir(repo.path().join("objects/pack")).unwrap().count();
        assert!(packs > 0, "objects were packed");
    }
}
