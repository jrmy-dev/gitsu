use std::path::Path;
use git2::{IndexConflict, Repository};
use crate::git::types::{ConflictDetails, ConflictFile, ConflictStrategy, GitError, GitResult};
use crate::git::engine::GitEngine;

impl GitEngine {
    pub fn get_conflicts(repo_path: &str) -> GitResult<Vec<ConflictFile>> {
        let repo = Repository::open(repo_path)?;
        let index = repo.index()?;
        let mut conflicts = Vec::new();
        for conflict in index.conflicts()? {
            let conflict: IndexConflict = conflict?;
            let path = conflict
                .our.as_ref()
                .or(conflict.their.as_ref())
                .or(conflict.ancestor.as_ref())
                .map(|e| String::from_utf8_lossy(&e.path).into_owned())
                .unwrap_or_default();
            let ours = blob_content(&repo, conflict.our.as_ref())?.unwrap_or_default();
            let theirs = blob_content(&repo, conflict.their.as_ref())?.unwrap_or_default();
            let base = conflict.ancestor.as_ref()
                .map(|e| blob_content(&repo, Some(e)))
                .transpose()?
                .flatten();
            conflicts.push(ConflictFile { path, ours, theirs, base });
        }
        Ok(conflicts)
    }

    pub fn get_conflict_details(repo_path: &str, path: &str) -> GitResult<ConflictDetails> {
        let repo = Repository::open(repo_path)?;
        let index = repo.index()?;
        let mut ours = String::new();
        let mut theirs = String::new();
        let mut base = None;
        for conflict in index.conflicts()? {
            let conflict: IndexConflict = conflict?;
            let cpath = conflict
                .our.as_ref()
                .or(conflict.their.as_ref())
                .or(conflict.ancestor.as_ref())
                .map(|e| String::from_utf8_lossy(&e.path).into_owned())
                .unwrap_or_default();
            if cpath == path {
                ours = blob_content(&repo, conflict.our.as_ref())?.unwrap_or_default();
                theirs = blob_content(&repo, conflict.their.as_ref())?.unwrap_or_default();
                base = conflict.ancestor.as_ref()
                    .map(|e| blob_content(&repo, Some(e)))
                    .transpose()?
                    .flatten();
                break;
            }
        }
        let current = std::fs::read_to_string(safe_path(repo_path, path)?)
            .map_err(GitError::Io)?;
        Ok(ConflictDetails { ours, theirs, base, current })
    }

    pub fn is_in_merge_state(repo_path: &str) -> GitResult<bool> {
        let repo = Repository::open(repo_path)?;
        Ok(matches!(
            repo.state(),
            git2::RepositoryState::Merge
                | git2::RepositoryState::RebaseMerge
                | git2::RepositoryState::RebaseInteractive
        ))
    }

    pub fn get_merge_head(repo_path: &str) -> GitResult<Option<String>> {
        let merge_head = Path::new(repo_path).join(".git").join("MERGE_HEAD");
        if merge_head.exists() {
            let sha = std::fs::read_to_string(&merge_head)
                .map_err(GitError::Io)?
                .trim()
                .to_string();
            Ok(Some(sha))
        } else {
            Ok(None)
        }
    }

    pub fn resolve_conflict(repo_path: &str, path: &str, strategy: ConflictStrategy) -> GitResult<()> {
        let details = Self::get_conflict_details(repo_path, path)?;
        let content = match strategy {
            ConflictStrategy::Ours => details.ours,
            ConflictStrategy::Theirs => details.theirs,
            ConflictStrategy::Both => format!("{}\n{}", details.ours, details.theirs),
            ConflictStrategy::Manual(c) => c,
        };
        std::fs::write(safe_path(repo_path, path)?, &content)
            .map_err(GitError::Io)?;
        let repo = Repository::open(repo_path)?;
        let mut index = repo.index()?;
        index.add_path(Path::new(path))?;
        index.write()?;
        Ok(())
    }

    pub fn mark_resolved(repo_path: &str, path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let mut index = repo.index()?;
        index.add_path(Path::new(path))?;
        index.write()?;
        Ok(())
    }

    pub fn abort_merge(repo_path: &str) -> GitResult<()> {
        git_cmd(repo_path, &["merge", "--abort"])
    }

    pub fn complete_merge(repo_path: &str, message: Option<&str>) -> GitResult<String> {
        let repo = Repository::open(repo_path)?;
        let mut index = repo.index()?;
        index.read(true)?;
        if index.has_conflicts() {
            return Err(GitError::Git("Cannot complete merge: unresolved conflicts remain".to_string()));
        }
        let tree_oid = index.write_tree()?;
        let tree = repo.find_tree(tree_oid)?;
        let sig = repo.signature()?;
        let head = repo.head()?.peel_to_commit()?;
        let merge_head_path = Path::new(repo_path).join(".git").join("MERGE_HEAD");
        let merge_sha = std::fs::read_to_string(&merge_head_path)
            .map_err(GitError::Io)?;
        let merge_oid = git2::Oid::from_str(merge_sha.trim())
            .map_err(|e| GitError::Git(e.message().to_string()))?;
        let merge_commit = repo.find_commit(merge_oid)?;
        let msg = message.unwrap_or("Merge branch");
        let oid = repo.commit(Some("HEAD"), &sig, &sig, msg, &tree, &[&head, &merge_commit])?;
        Ok(oid.to_string())
    }

    #[allow(dead_code)]
    pub fn resolve_rebase_conflict(repo_path: &str, path: &str, strategy: ConflictStrategy) -> GitResult<()> {
        Self::resolve_conflict(repo_path, path, strategy)
    }

    pub fn continue_rebase(repo_path: &str) -> GitResult<()> {
        git_cmd(repo_path, &["rebase", "--continue"])
    }

    pub fn abort_rebase(repo_path: &str) -> GitResult<()> {
        git_cmd(repo_path, &["rebase", "--abort"])
    }
}

fn safe_path(repo_path: &str, rel_path: &str) -> GitResult<std::path::PathBuf> {
    let base = std::fs::canonicalize(repo_path).map_err(GitError::Io)?;
    let joined = base.join(rel_path);
    let mut components = Vec::new();
    for c in joined.components() {
        match c {
            std::path::Component::ParentDir => { components.pop(); }
            std::path::Component::CurDir => {}
            _ => { components.push(c); }
        }
    }
    let normalized: std::path::PathBuf = components.iter().collect();
    if !normalized.starts_with(&base) {
        return Err(GitError::Git(format!("Path '{}' escapes repository root", rel_path)));
    }
    Ok(normalized)
}

fn blob_content(repo: &Repository, entry: Option<&git2::IndexEntry>) -> GitResult<Option<String>> {
    match entry {
        None => Ok(None),
        Some(e) => {
            if e.id.is_zero() {
                return Ok(None);
            }
            let blob = repo.find_blob(e.id)?;
            Ok(Some(String::from_utf8_lossy(blob.content()).into_owned()))
        }
    }
}

fn git_cmd(repo_path: &str, args: &[&str]) -> GitResult<()> {
    let out = std::process::Command::new("git")
        .args(args)
        .current_dir(repo_path)
        .output()
        .map_err(GitError::Io)?;
    if !out.status.success() {
        return Err(GitError::Git(String::from_utf8_lossy(&out.stderr).into_owned()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use tempfile::TempDir;

    fn setup_conflict_repo() -> TempDir {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_str().unwrap();
        Command::new("git").args(["init", "--initial-branch=main"]).current_dir(p).output().unwrap();
        Command::new("git").args(["config", "user.email", "test@test.com"]).current_dir(p).output().unwrap();
        Command::new("git").args(["config", "user.name", "Test"]).current_dir(p).output().unwrap();
        std::fs::write(format!("{}/file.txt", p), "base\n").unwrap();
        Command::new("git").args(["add", "."]).current_dir(p).output().unwrap();
        Command::new("git").args(["commit", "-m", "base"]).current_dir(p).output().unwrap();
        // branch-a: "ours content"
        Command::new("git").args(["checkout", "-b", "branch-a"]).current_dir(p).output().unwrap();
        std::fs::write(format!("{}/file.txt", p), "ours content\n").unwrap();
        Command::new("git").args(["add", "."]).current_dir(p).output().unwrap();
        Command::new("git").args(["commit", "-m", "branch-a"]).current_dir(p).output().unwrap();
        // main: "theirs content"
        Command::new("git").args(["checkout", "main"]).current_dir(p).output().unwrap();
        std::fs::write(format!("{}/file.txt", p), "theirs content\n").unwrap();
        Command::new("git").args(["add", "."]).current_dir(p).output().unwrap();
        Command::new("git").args(["commit", "-m", "main"]).current_dir(p).output().unwrap();
        // merge → conflict
        Command::new("git").args(["merge", "branch-a"]).current_dir(p).output().unwrap();
        dir
    }

    #[test]
    fn test_is_in_merge_state() {
        let dir = setup_conflict_repo();
        let p = dir.path().to_str().unwrap();
        assert!(GitEngine::is_in_merge_state(p).unwrap());
    }

    #[test]
    fn test_get_conflicts_lists_file() {
        let dir = setup_conflict_repo();
        let p = dir.path().to_str().unwrap();
        let conflicts = GitEngine::get_conflicts(p).unwrap();
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].path, "file.txt");
    }

    #[test]
    fn test_get_conflict_details_has_content() {
        let dir = setup_conflict_repo();
        let p = dir.path().to_str().unwrap();
        let d = GitEngine::get_conflict_details(p, "file.txt").unwrap();
        assert!(!d.ours.is_empty());
        assert!(!d.theirs.is_empty());
        assert!(d.current.contains("<<<<<<<"), "conflict markers must be in current");
    }

    #[test]
    fn test_resolve_conflict_ours() {
        let dir = setup_conflict_repo();
        let p = dir.path().to_str().unwrap();
        let d = GitEngine::get_conflict_details(p, "file.txt").unwrap();
        let expected = d.ours.clone();
        GitEngine::resolve_conflict(p, "file.txt", ConflictStrategy::Ours).unwrap();
        let written = std::fs::read_to_string(format!("{}/file.txt", p)).unwrap();
        assert_eq!(written, expected);
    }

    #[test]
    fn test_resolve_conflict_theirs() {
        let dir = setup_conflict_repo();
        let p = dir.path().to_str().unwrap();
        let d = GitEngine::get_conflict_details(p, "file.txt").unwrap();
        let expected = d.theirs.clone();
        GitEngine::resolve_conflict(p, "file.txt", ConflictStrategy::Theirs).unwrap();
        let written = std::fs::read_to_string(format!("{}/file.txt", p)).unwrap();
        assert_eq!(written, expected);
    }

    #[test]
    fn test_abort_merge_clears_state() {
        let dir = setup_conflict_repo();
        let p = dir.path().to_str().unwrap();
        assert!(GitEngine::is_in_merge_state(p).unwrap());
        GitEngine::abort_merge(p).unwrap();
        assert!(!GitEngine::is_in_merge_state(p).unwrap());
    }
}
