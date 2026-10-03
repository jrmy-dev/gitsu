use std::path::{Path, PathBuf};
use git2::{IndexConflict, IndexEntry, Repository, RepositoryState};
use crate::git::types::{ConflictDetails, ConflictFile, ConflictStrategy, GitError, GitResult};
use crate::git::engine::{self, GitEngine};

impl GitEngine {
    pub fn get_conflicts(repo_path: &str) -> GitResult<Vec<ConflictFile>> {
        let repo = Repository::open(repo_path)?;
        let index = repo.index()?;
        let mut conflicts = Vec::new();
        for conflict in index.conflicts()? {
            let conflict: IndexConflict = conflict?;
            let path = conflict_path(&conflict);
            let ours = blob_text(&repo, conflict.our.as_ref())?.unwrap_or_default();
            let theirs = blob_text(&repo, conflict.their.as_ref())?.unwrap_or_default();
            let base = blob_text(&repo, conflict.ancestor.as_ref())?;
            conflicts.push(ConflictFile { path, ours, theirs, base });
        }
        Ok(conflicts)
    }

    pub fn get_conflict_details(repo_path: &str, path: &str) -> GitResult<ConflictDetails> {
        let repo = Repository::open(repo_path)?;
        let conflict = find_conflict(&repo, path)?;
        let (ours, theirs, base) = match &conflict {
            Some(c) => (
                blob_text(&repo, c.our.as_ref())?.unwrap_or_default(),
                blob_text(&repo, c.their.as_ref())?.unwrap_or_default(),
                blob_text(&repo, c.ancestor.as_ref())?,
            ),
            None => (String::new(), String::new(), None),
        };
        // The file may be absent (modify/delete conflict).
        let current = std::fs::read(safe_path(&workdir(&repo)?, path)?)
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .unwrap_or_default();
        Ok(ConflictDetails { ours, theirs, base, current })
    }

    /// True while a merge, cherry-pick or revert waits for conflict resolution
    /// (states finished by `complete_merge`). A rebase is reported separately.
    pub fn is_in_merge_state(repo_path: &str) -> GitResult<bool> {
        let repo = Repository::open(repo_path)?;
        Ok(matches!(
            repo.state(),
            RepositoryState::Merge
                | RepositoryState::CherryPick
                | RepositoryState::CherryPickSequence
                | RepositoryState::Revert
                | RepositoryState::RevertSequence
        ))
    }

    pub fn get_merge_head(repo_path: &str) -> GitResult<Option<String>> {
        let repo = Repository::open(repo_path)?;
        Ok(engine::merge_heads(&repo)?.first().map(|o| o.to_string()))
    }

    /// Resolves a conflicted file. `Ours`/`Theirs` take that whole side (a side that
    /// deleted the file deletes it), `Both` keeps both sides of every conflict hunk,
    /// `Manual` writes the given content. Binary content is preserved byte for byte.
    pub fn resolve_conflict(repo_path: &str, path: &str, strategy: ConflictStrategy) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let conflict = find_conflict(&repo, path)?
            .ok_or_else(|| GitError::Git(format!("'{}' is not in conflict", path)))?;
        let target = safe_path(&workdir(&repo)?, path)?;
        let rel = Path::new(path);
        let mut index = repo.index()?;

        match strategy {
            ConflictStrategy::Ours => take_side(&repo, &mut index, &target, rel, conflict.our.as_ref())?,
            ConflictStrategy::Theirs => take_side(&repo, &mut index, &target, rel, conflict.their.as_ref())?,
            ConflictStrategy::Both => match (&conflict.our, &conflict.their) {
                (Some(_), Some(_)) => {
                    let current = std::fs::read(&target).map_err(GitError::Io)?;
                    let text = String::from_utf8(current).map_err(|_| {
                        GitError::Git(format!("'{}' is binary: choose Ours or Theirs", path))
                    })?;
                    let merged = union_of_conflict_markers(&text).ok_or_else(|| {
                        GitError::Git(format!(
                            "'{}' has no conflict markers to combine; edit it manually",
                            path
                        ))
                    })?;
                    std::fs::write(&target, merged).map_err(GitError::Io)?;
                    index.add_path(rel)?;
                }
                (Some(_), None) => take_side(&repo, &mut index, &target, rel, conflict.our.as_ref())?,
                (None, _) => take_side(&repo, &mut index, &target, rel, conflict.their.as_ref())?,
            },
            ConflictStrategy::Manual(content) => {
                std::fs::write(&target, content).map_err(GitError::Io)?;
                index.add_path(rel)?;
            }
        }
        index.write()?;
        Ok(())
    }

    pub fn mark_resolved(repo_path: &str, path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let target = safe_path(&workdir(&repo)?, path)?;
        let mut index = repo.index()?;
        if target.symlink_metadata().is_ok() {
            index.add_path(Path::new(path))?;
        } else {
            index.remove_path(Path::new(path))?;
        }
        index.write()?;
        Ok(())
    }

    /// Aborts an unfinished merge / cherry-pick / revert (or rebase), restoring the
    /// pre-operation state while keeping unrelated local edits.
    pub fn abort_merge(repo_path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        match repo.state() {
            RepositoryState::Rebase | RepositoryState::RebaseInteractive | RepositoryState::RebaseMerge => {
                Self::abort_rebase(repo_path)
            }
            RepositoryState::Clean if !repo.index()?.has_conflicts() => Ok(()),
            _ => engine::abort_in_progress(&repo),
        }
    }

    /// Creates the commit concluding a merge (MERGE_HEAD parents), cherry-pick
    /// (original author) or revert, then clears the operation state.
    pub fn complete_merge(repo_path: &str, message: Option<&str>) -> GitResult<String> {
        let repo = Repository::open(repo_path)?;
        engine::finish_in_progress(&repo, message, false)
    }

    #[allow(dead_code)]
    pub fn resolve_rebase_conflict(repo_path: &str, path: &str, strategy: ConflictStrategy) -> GitResult<()> {
        Self::resolve_conflict(repo_path, path, strategy)
    }

    /// Commits the resolved step and replays the remaining commits.
    pub fn continue_rebase(repo_path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let result = match repo.open_rebase(None) {
            Ok(mut rebase) => {
                let result = engine::drive_rebase(&repo, &mut rebase, true)?;
                if result.success {
                    Ok(())
                } else {
                    Err(GitError::Git(result.message))
                }
            }
            // Rebase started by the git CLI (sequencer format): let git drive it.
            Err(_) if is_rebasing(&repo) => git_cmd(repo_path, &["rebase", "--continue"]),
            Err(_) => Err(GitError::Git("No rebase in progress".to_string())),
        };
        result
    }

    pub fn abort_rebase(repo_path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        let result = match repo.open_rebase(None) {
            Ok(mut rebase) => {
                rebase.abort()?;
                Ok(())
            }
            Err(_) if is_rebasing(&repo) => git_cmd(repo_path, &["rebase", "--abort"]),
            Err(_) => Err(GitError::Git("No rebase in progress".to_string())),
        };
        result
    }
}

fn is_rebasing(repo: &Repository) -> bool {
    matches!(
        repo.state(),
        RepositoryState::Rebase | RepositoryState::RebaseInteractive | RepositoryState::RebaseMerge
    )
}

fn workdir(repo: &Repository) -> GitResult<PathBuf> {
    repo.workdir()
        .map(Path::to_path_buf)
        .ok_or_else(|| GitError::Git("Bare repositories have no working tree".to_string()))
}

fn conflict_path(c: &IndexConflict) -> String {
    c.our
        .as_ref()
        .or(c.their.as_ref())
        .or(c.ancestor.as_ref())
        .map(|e| String::from_utf8_lossy(&e.path).into_owned())
        .unwrap_or_default()
}

fn find_conflict(repo: &Repository, path: &str) -> GitResult<Option<IndexConflict>> {
    let wanted = path.replace('\\', "/");
    let index = repo.index()?;
    for conflict in index.conflicts()? {
        let conflict = conflict?;
        if conflict_path(&conflict) == wanted {
            return Ok(Some(conflict));
        }
    }
    Ok(None)
}

/// Replaces the working file and index entry with one side of the conflict;
/// a missing side means that side deleted the file.
fn take_side(
    repo: &Repository,
    index: &mut git2::Index,
    target: &Path,
    rel: &Path,
    side: Option<&IndexEntry>,
) -> GitResult<()> {
    match side.filter(|e| !e.id.is_zero()) {
        Some(entry) => {
            let blob = repo.find_blob(entry.id)?;
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent).map_err(GitError::Io)?;
            }
            std::fs::write(target, blob.content()).map_err(GitError::Io)?;
            index.add_path(rel)?;
        }
        None => {
            if target.exists() {
                std::fs::remove_file(target).map_err(GitError::Io)?;
            }
            index.remove_path(rel)?;
        }
    }
    Ok(())
}

/// Keeps "ours" then "theirs" for every conflict hunk (diff3 base sections dropped).
/// Returns None when the text has no complete conflict markers.
fn union_of_conflict_markers(text: &str) -> Option<String> {
    #[derive(PartialEq)]
    enum Section { Normal, Ours, Base, Theirs }
    let mut section = Section::Normal;
    let mut found = false;
    let mut out = String::with_capacity(text.len());
    for line in text.split_inclusive('\n') {
        match section {
            Section::Normal if line.starts_with("<<<<<<<") => {
                section = Section::Ours;
                found = true;
                continue;
            }
            Section::Ours if line.starts_with("|||||||") => {
                section = Section::Base;
                continue;
            }
            Section::Ours | Section::Base if line.starts_with("=======") => {
                section = Section::Theirs;
                continue;
            }
            Section::Theirs if line.starts_with(">>>>>>>") => {
                section = Section::Normal;
                continue;
            }
            _ => {}
        }
        if section != Section::Base {
            out.push_str(line);
        }
    }
    (found && section == Section::Normal).then_some(out)
}

fn safe_path(workdir: &Path, rel_path: &str) -> GitResult<PathBuf> {
    let base = std::fs::canonicalize(workdir).map_err(GitError::Io)?;
    let joined = base.join(rel_path);
    let mut components = Vec::new();
    for c in joined.components() {
        match c {
            std::path::Component::ParentDir => { components.pop(); }
            std::path::Component::CurDir => {}
            _ => { components.push(c); }
        }
    }
    let normalized: PathBuf = components.iter().collect();
    if !normalized.starts_with(&base) {
        return Err(GitError::Git(format!("Path '{}' escapes repository root", rel_path)));
    }
    Ok(normalized)
}

/// Blob content for display (lossy for binary files).
fn blob_text(repo: &Repository, entry: Option<&IndexEntry>) -> GitResult<Option<String>> {
    match entry {
        Some(e) if !e.id.is_zero() => {
            let blob = repo.find_blob(e.id)?;
            Ok(Some(String::from_utf8_lossy(blob.content()).into_owned()))
        }
        _ => Ok(None),
    }
}

fn git_cmd(repo_path: &str, args: &[&str]) -> GitResult<()> {
    let out = crate::util::git_command()
        .args(args)
        .current_dir(repo_path)
        // Never block on an editor waiting for a commit message.
        .env("GIT_EDITOR", "true")
        .output()
        .map_err(GitError::Io)?;
    if !out.status.success() {
        return Err(GitError::Git(String::from_utf8_lossy(&out.stderr).trim().to_string()));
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
