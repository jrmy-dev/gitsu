use std::path::{Component, Path, PathBuf};
use git2::{IndexConflict, IndexEntry, Repository, RepositoryState};
use crate::git::types::{ConflictDetails, ConflictFile, ConflictStrategy, GitError, GitResult, RebaseResult};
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
        let current = read_workdir_file(&safe_path(&workdir(&repo)?, path)?)
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .unwrap_or_default();
        let (operation, ours_label, theirs_label) = conflict_labels(&repo);
        Ok(ConflictDetails { ours, theirs, base, current, operation, ours_label, theirs_label })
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
                    let current = read_workdir_file(&target)?;
                    let text = String::from_utf8(current).map_err(|_| {
                        GitError::Git(format!("'{}' is binary: choose Ours or Theirs", path))
                    })?;
                    let merged = union_of_conflict_markers(&text).ok_or_else(|| {
                        GitError::Git(format!(
                            "'{}' has no conflict markers to combine; edit it manually",
                            path
                        ))
                    })?;
                    write_workdir_file(&target, merged.as_bytes())?;
                    index.add_path(rel)?;
                }
                (Some(_), None) => take_side(&repo, &mut index, &target, rel, conflict.our.as_ref())?,
                (None, _) => take_side(&repo, &mut index, &target, rel, conflict.their.as_ref())?,
            },
            ConflictStrategy::Manual(content) => {
                write_workdir_file(&target, content.as_bytes())?;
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
            // Conflicts without an operation come from applying a stash: the files hold the
            // user's work (and maybe the only copy of the stash), so never overwrite them.
            RepositoryState::Clean => engine::unconflict_index_keep_workdir(&repo),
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

    /// Drops the commit the current rebase step (or cherry-pick / revert) is applying and
    /// moves on, like `git rebase --skip`. Paths touched by the step go back to HEAD;
    /// unrelated local edits and untracked files are kept.
    pub fn skip_rebase_step(repo_path: &str) -> GitResult<RebaseResult> {
        let repo = Repository::open(repo_path)?;
        let done = |repo: &Repository| RebaseResult {
            success: repo.state() == RepositoryState::Clean,
            conflicts: vec![],
            current_commit: None,
            total_commits: None,
            message: "Commit skipped".to_string(),
        };
        match repo.state() {
            RepositoryState::Rebase | RepositoryState::RebaseInteractive | RepositoryState::RebaseMerge => {
                match repo.open_rebase(None) {
                    Ok(mut rebase) => {
                        engine::restore_touched_paths(&repo)?;
                        engine::clear_rebase_marker(&repo);
                        engine::drive_rebase(&repo, &mut rebase, false)
                    }
                    Err(_) => {
                        git_cmd(repo_path, &["rebase", "--skip"])?;
                        Ok(done(&repo))
                    }
                }
            }
            RepositoryState::CherryPick | RepositoryState::Revert => {
                engine::abort_in_progress(&repo)?;
                Ok(done(&repo))
            }
            RepositoryState::CherryPickSequence => {
                git_cmd(repo_path, &["cherry-pick", "--skip"])?;
                Ok(done(&repo))
            }
            RepositoryState::RevertSequence => {
                git_cmd(repo_path, &["revert", "--skip"])?;
                Ok(done(&repo))
            }
            _ => Err(GitError::Git(
                "Nothing to skip: no rebase, cherry-pick or revert is in progress".to_string(),
            )),
        }
    }

    pub fn abort_rebase(repo_path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        engine::clear_rebase_marker(&repo);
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
/// a missing side means that side deleted the file. The side's blob is staged with its
/// own mode, then checked out, so smudge/CRLF filters, symlinks and the executable bit
/// are honored exactly as git would write them.
fn take_side(
    repo: &Repository,
    index: &mut git2::Index,
    target: &Path,
    rel: &Path,
    side: Option<&IndexEntry>,
) -> GitResult<()> {
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    match side.filter(|e| !e.id.is_zero()) {
        Some(entry) => {
            let size = repo.find_blob(entry.id).map(|b| b.size()).unwrap_or(0);
            index.remove_path(rel)?;
            index.add(&IndexEntry {
                ctime: git2::IndexTime::new(0, 0),
                mtime: git2::IndexTime::new(0, 0),
                dev: 0,
                ino: 0,
                mode: entry.mode,
                uid: 0,
                gid: 0,
                file_size: size as u32,
                id: entry.id,
                flags: 0,
                flags_extended: 0,
                path: rel_str.as_bytes().to_vec(),
            })?;
            index.write()?;
            let mut co = git2::build::CheckoutBuilder::new();
            co.force().path(engine::literal_pathspec(&rel_str));
            repo.checkout_index(Some(index), Some(&mut co))?;
        }
        None => {
            if target.symlink_metadata().is_ok() {
                std::fs::remove_file(target).map_err(GitError::Io)?;
            }
            index.remove_path(rel)?;
        }
    }
    Ok(())
}

/// (operation, ours label, theirs label) for the conflict currently in the index.
fn conflict_labels(repo: &Repository) -> (String, String, String) {
    let read = |name: &str| std::fs::read_to_string(repo.path().join(name)).ok().map(|s| s.trim().to_string());
    let commit_from = |name: &str| {
        read(name)
            .and_then(|s| git2::Oid::from_str(s.lines().next().unwrap_or("")).ok())
            .map(|oid| engine::commit_label(repo, oid))
    };
    let current = || {
        engine::current_branch(repo)
            .map(|(_, b)| format!("Current branch '{}'", b))
            .unwrap_or_else(|_| "Current HEAD".to_string())
    };
    let (op, ours, theirs) = match repo.state() {
        RepositoryState::Merge => (
            "merge",
            current(),
            format!("Incoming {}", commit_from("MERGE_HEAD").unwrap_or_else(|| "changes".to_string())),
        ),
        RepositoryState::CherryPick | RepositoryState::CherryPickSequence => (
            "cherry-pick",
            current(),
            format!("Cherry-picked commit {}", commit_from("CHERRY_PICK_HEAD").unwrap_or_default())
                .trim_end()
                .to_string(),
        ),
        RepositoryState::Revert | RepositoryState::RevertSequence => (
            "revert",
            current(),
            format!("Revert of {}", commit_from("REVERT_HEAD").unwrap_or_default())
                .trim_end()
                .to_string(),
        ),
        RepositoryState::Rebase | RepositoryState::RebaseInteractive | RepositoryState::RebaseMerge => {
            let onto = read("rebase-merge/onto_name")
                .or_else(|| commit_from("rebase-merge/onto"))
                .unwrap_or_else(|| "upstream".to_string());
            let replayed = repo
                .open_rebase(None)
                .ok()
                .and_then(|mut rb| {
                    let i = rb.operation_current()?;
                    rb.nth(i).map(|op| op.id())
                })
                .map(|oid| engine::commit_label(repo, oid))
                .or_else(|| commit_from("REBASE_HEAD"))
                .or_else(|| commit_from("rebase-merge/stopped-sha"))
                .unwrap_or_else(|| "the commit being replayed".to_string());
            (
                "rebase",
                format!("Upstream '{}' (with the commits already rebased)", onto),
                format!("Your commit {}", replayed),
            )
        }
        _ => ("stash", "Current changes".to_string(), "Stashed changes".to_string()),
    };
    (op.to_string(), ours, theirs)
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

/// Resolves a repository-relative path to an absolute path inside the working tree.
/// Rejects `..`, absolute paths and drive prefixes, and any symlinked (or junction) parent
/// directory, which would let a write land outside the repository. The final component may
/// itself be a symlink: `write_workdir_file` replaces the link instead of following it.
fn safe_path(workdir: &Path, rel_path: &str) -> GitResult<PathBuf> {
    let escapes = || GitError::Git(format!("Path '{}' escapes repository root", rel_path));
    let base = std::fs::canonicalize(workdir).map_err(GitError::Io)?;
    let mut target = base.clone();
    for c in Path::new(rel_path).components() {
        match c {
            Component::Normal(part) => target.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return Err(escapes()),
        }
    }
    if target == base {
        return Err(escapes());
    }
    reject_symlinked_ancestors(&target, rel_path)?;
    Ok(target)
}

/// `target` is built on a canonical (symlink-free) base, so any symlink among its existing
/// ancestors was introduced inside the working tree.
fn reject_symlinked_ancestors(target: &Path, rel_path: &str) -> GitResult<()> {
    for dir in target.ancestors().skip(1) {
        let is_link = std::fs::symlink_metadata(dir).is_ok_and(|m| m.file_type().is_symlink());
        if is_link {
            return Err(GitError::Git(format!(
                "Path '{}' goes through a symbolic link; refusing to write outside the repository",
                rel_path
            )));
        }
    }
    Ok(())
}

/// Reads a working-tree file without following a symlink out of the repository.
fn read_workdir_file(target: &Path) -> GitResult<Vec<u8>> {
    let meta = std::fs::symlink_metadata(target).map_err(GitError::Io)?;
    if meta.file_type().is_symlink() {
        return Err(GitError::Git(format!("'{}' is a symbolic link", target.display())));
    }
    std::fs::read(target).map_err(GitError::Io)
}

/// Writes a working-tree file (path from `safe_path`) through a uniquely named temp file
/// renamed over the target: a symlink at the target is replaced, never followed, and a
/// crash never leaves a half-written file.
fn write_workdir_file(target: &Path, content: &[u8]) -> GitResult<()> {
    use std::io::Write;
    let parent = target
        .parent()
        .ok_or_else(|| GitError::Git(format!("Invalid path '{}'", target.display())))?;
    std::fs::create_dir_all(parent).map_err(GitError::Io)?;
    // Re-check after creating directories: one could have been swapped for a link meanwhile.
    reject_symlinked_ancestors(target, &target.to_string_lossy())?;
    std::fs::canonicalize(parent).map_err(GitError::Io)?;

    let tmp = parent.join(format!(".gitsu-{}.tmp", uuid::Uuid::new_v4().simple()));
    let result = (|| -> std::io::Result<()> {
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        file.write_all(content)?;
        file.sync_all()?;
        drop(file);
        if let Ok(meta) = std::fs::symlink_metadata(target) {
            if meta.is_file() {
                // Keeps the executable bit (Unix) / read-only flag of the file being replaced.
                std::fs::set_permissions(&tmp, meta.permissions())?;
            }
        }
        std::fs::rename(&tmp, target)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.map_err(GitError::Io)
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
        Command::new("git").args(["config", "core.autocrlf", "false"]).current_dir(p).output().unwrap();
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

    /// Directory symlink (a junction on Windows without Developer Mode, which needs no
    /// privilege and is just as dangerous); None when neither can be created.
    fn symlink_dir(target: &Path, link: &Path) -> Option<()> {
        #[cfg(windows)]
        {
            if std::os::windows::fs::symlink_dir(target, link).is_ok() {
                return Some(());
            }
            let status = Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .output()
                .ok()?
                .status;
            status.success().then_some(())
        }
        #[cfg(not(windows))]
        std::os::unix::fs::symlink(target, link).ok()
    }

    fn symlink_file(target: &Path, link: &Path) -> Option<()> {
        #[cfg(windows)]
        let r = std::os::windows::fs::symlink_file(target, link);
        #[cfg(not(windows))]
        let r = std::os::unix::fs::symlink(target, link);
        r.ok()
    }

    #[test]
    fn safe_path_rejects_escapes() {
        let dir = tempfile::tempdir().unwrap();
        for bad in ["../x", "a/../../x", "", ".", "a/.."] {
            assert!(safe_path(dir.path(), bad).is_err(), "{bad}");
        }
        let abs = if cfg!(windows) { r"C:\Windows\x" } else { "/etc/x" };
        assert!(safe_path(dir.path(), abs).is_err());
        let ok = safe_path(dir.path(), "sub/dir/file.txt").unwrap();
        assert!(ok.starts_with(std::fs::canonicalize(dir.path()).unwrap()));
    }

    #[test]
    fn writes_never_go_through_symlinked_parent() {
        let repo = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        if symlink_dir(outside.path(), &repo.path().join("link")).is_none() {
            eprintln!("skipped: cannot create symlinks on this system");
            return;
        }
        assert!(safe_path(repo.path(), "link/evil.txt").is_err());
        assert!(safe_path(repo.path(), "link/deeper/evil.txt").is_err());
        assert!(!outside.path().join("evil.txt").exists());
    }

    #[test]
    fn write_replaces_symlinked_file_instead_of_following_it() {
        let repo = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let secret = outside.path().join("secret.txt");
        std::fs::write(&secret, "original").unwrap();
        if symlink_file(&secret, &repo.path().join("f.txt")).is_none() {
            eprintln!("skipped: cannot create symlinks on this system");
            return;
        }
        let target = safe_path(repo.path(), "f.txt").unwrap();
        assert!(read_workdir_file(&target).is_err());
        write_workdir_file(&target, b"resolved").unwrap();
        assert_eq!(std::fs::read_to_string(&secret).unwrap(), "original");
        assert!(std::fs::symlink_metadata(&target).unwrap().is_file());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "resolved");
    }

    #[test]
    fn write_creates_parents_and_leaves_no_temp_files() {
        let repo = tempfile::tempdir().unwrap();
        let target = safe_path(repo.path(), "a/b/c.txt").unwrap();
        write_workdir_file(&target, b"one").unwrap();
        write_workdir_file(&target, b"two").unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "two");
        let entries = std::fs::read_dir(target.parent().unwrap()).unwrap().count();
        assert_eq!(entries, 1);
    }
}
