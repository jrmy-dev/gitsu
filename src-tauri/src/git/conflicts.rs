use std::path::{Component, Path, PathBuf};
use git2::{IndexConflict, IndexEntry, Repository, RepositoryState};
use crate::git::types::{ConflictDetails, ConflictFile, ConflictStrategy, GitError, GitResult, RebaseResult};
use crate::git::engine::{self, GitEngine};
use crate::git::rebase;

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
        let lfs = crate::git::lfs::is_lfs_path(&repo, path);
        let (our, their, anc) = match &conflict {
            Some(c) => (present(c.our.as_ref()), present(c.their.as_ref()), present(c.ancestor.as_ref())),
            None => (None, None, None),
        };
        let binary = [our, their, anc]
            .into_iter()
            .flatten()
            .any(|e| repo.find_blob(e.id).map(|b| !is_utf8_text(b.content())).unwrap_or(true));
        Ok(ConflictDetails {
            ours,
            theirs,
            base,
            current,
            operation,
            ours_label,
            theirs_label,
            lfs,
            binary,
            ours_missing: conflict.is_some() && our.is_none(),
            theirs_missing: conflict.is_some() && their.is_none(),
            ours_mode: our.map(|e| e.mode).unwrap_or(0),
            theirs_mode: their.map(|e| e.mode).unwrap_or(0),
        })
    }

    /// True while a merge, cherry-pick or revert waits for conflict resolution
    /// (states finished by `complete_merge`). A rebase is reported separately.
    #[cfg(test)]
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
        // Both sides are pointers: a text merge or an edit would only produce a broken pointer.
        if crate::git::lfs::is_lfs_path(&repo, path)
            && matches!(strategy, ConflictStrategy::Both | ConflictStrategy::Manual(_))
        {
            return Err(GitError::Git(format!("'{}' is a Git LFS file: choose Ours or Theirs", path)));
        }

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
        if target.symlink_metadata().is_ok() && super::lfs::filter_driver(&repo, path).is_some() {
            // `index.add_path` would store the raw content of an LFS file, not its pointer.
            if super::lfs::is_lfs_path(&repo, path) && lfs_pointer_with_markers(&target) {
                return Err(GitError::Git(format!(
                    "'{}' is a Git LFS file whose pointer still contains conflict markers. Resolve it with Ours or Theirs.",
                    path
                )));
            }
            return super::lfs::git_add(&repo, &[path.to_string()]);
        }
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
            RepositoryState::Rebase
            | RepositoryState::RebaseInteractive
            | RepositoryState::RebaseMerge
            | RepositoryState::ApplyMailbox
            | RepositoryState::ApplyMailboxOrRebase => Self::abort_rebase(repo_path),
            RepositoryState::Clean if !repo.index()?.has_conflicts() => Ok(()),
            // Conflicts without an operation come from applying a stash: the files hold the
            // user's work (and maybe the only copy of the stash), so never overwrite them.
            RepositoryState::Clean => engine::unconflict_index_keep_workdir(&repo),
            _ => engine::abort_in_progress(&repo),
        }
    }

    /// Creates the commit concluding a merge (MERGE_HEAD parents), cherry-pick
    /// (original author) or revert, then clears the operation state.
    #[cfg(test)]
    pub fn complete_merge(repo_path: &str, message: Option<&str>, skip_hooks: bool) -> GitResult<String> {
        Self::complete_merge_signed(repo_path, message, skip_hooks, false)
    }

    /// Same as `complete_merge`, signing the commit when `sign` is set (the composer follows the repository's signing setting).
    pub fn complete_merge_signed(repo_path: &str, message: Option<&str>, skip_hooks: bool, sign: bool) -> GitResult<String> {
        let repo = Repository::open(repo_path)?;
        engine::finish_in_progress(&repo, message, sign, !skip_hooks)
    }

    #[allow(dead_code)]
    pub fn resolve_rebase_conflict(repo_path: &str, path: &str, strategy: ConflictStrategy) -> GitResult<()> {
        Self::resolve_conflict(repo_path, path, strategy)
    }

    /// Commits the resolved (or edited) step and replays the remaining commits. Returns
    /// `success: false` when the rebase (or `git am`) stopped again.
    pub fn continue_rebase(repo_path: &str) -> GitResult<RebaseResult> {
        let repo = Repository::open(repo_path)?;
        if is_applying_mailbox(&repo) {
            return cli_step(&repo, repo_path, &["am", "--continue"]);
        }
        if rebase::cli_rebase_in_progress(&repo) {
            return cli_step(&repo, repo_path, &["rebase", "--continue"]);
        }
        let result = match repo.open_rebase(None) {
            Ok(mut rebase) => engine::drive_rebase(&repo, &mut rebase, true),
            Err(_) => Err(GitError::Git("No rebase in progress".to_string())),
        };
        result
    }

    /// Drops the commit the current rebase step (or cherry-pick / revert / `git am` patch) is
    /// applying and moves on, like `git rebase --skip`. Paths touched by the step go back to
    /// HEAD; unrelated local edits and untracked files are kept.
    pub fn skip_rebase_step(repo_path: &str) -> GitResult<RebaseResult> {
        let repo = Repository::open(repo_path)?;
        let done = |repo: &Repository| RebaseResult {
            success: repo.state() == RepositoryState::Clean,
            conflicts: vec![],
            current_commit: None,
            total_commits: None,
            message: "Commit skipped".to_string(),
        };
        if is_applying_mailbox(&repo) {
            return cli_step(&repo, repo_path, &["am", "--skip"]);
        }
        match repo.state() {
            RepositoryState::Rebase | RepositoryState::RebaseInteractive | RepositoryState::RebaseMerge => {
                if rebase::cli_rebase_in_progress(&repo) {
                    return cli_step(&repo, repo_path, &["rebase", "--skip"]);
                }
                let mut rebase = repo.open_rebase(None)?;
                engine::restore_touched_paths(&repo)?;
                engine::clear_rebase_marker(&repo);
                engine::drive_rebase(&repo, &mut rebase, false)
            }
            RepositoryState::CherryPick | RepositoryState::Revert => {
                engine::abort_in_progress(&repo)?;
                Ok(done(&repo))
            }
            RepositoryState::CherryPickSequence => cli_step(&repo, repo_path, &["cherry-pick", "--skip"]),
            RepositoryState::RevertSequence => cli_step(&repo, repo_path, &["revert", "--skip"]),
            _ => Err(GitError::Git(
                "Nothing to skip: no rebase, cherry-pick or revert is in progress".to_string(),
            )),
        }
    }

    pub fn abort_rebase(repo_path: &str) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        engine::clear_rebase_marker(&repo);
        let result = if is_applying_mailbox(&repo) {
            engine::git_cli(&repo, &["am", "--abort"])
        } else if rebase::cli_rebase_in_progress(&repo) {
            engine::git_cli(&repo, &["rebase", "--abort"])
        } else {
            match repo.open_rebase(None) {
                Ok(mut rebase) => rebase.abort().map_err(GitError::from),
                Err(_) => Err(GitError::Git("No rebase in progress".to_string())),
            }
        };
        rebase::clear_state_dir_if_done(&Repository::open(repo_path)?);
        result
    }
}

fn is_applying_mailbox(repo: &Repository) -> bool {
    matches!(repo.state(), RepositoryState::ApplyMailbox | RepositoryState::ApplyMailboxOrRebase)
        && !repo.path().join("rebase-apply").join("rebasing").exists()
}

/// Runs a sequencer step (`git rebase|am|cherry-pick|revert --continue|--skip`) and reports
/// whether the operation finished or stopped again. A rebase started with signing keeps signing.
fn cli_step(repo: &Repository, repo_path: &str, args: &[&str]) -> GitResult<RebaseResult> {
    let mut cmd = rebase::sequencer_command(repo, rebase::sign_requested(repo))?;
    cmd.args(args);
    let out = crate::util::command_output(cmd, None).map_err(GitError::Git)?;
    rebase::sequencer_outcome(repo_path, &out)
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
pub(crate) fn safe_path(workdir: &Path, rel_path: &str) -> GitResult<PathBuf> {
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
pub(crate) fn read_workdir_file(target: &Path) -> GitResult<Vec<u8>> {
    let meta = std::fs::symlink_metadata(target).map_err(GitError::Io)?;
    if meta.file_type().is_symlink() {
        return Err(GitError::Git(format!("'{}' is a symbolic link", target.display())));
    }
    std::fs::read(target).map_err(GitError::Io)
}

/// Writes a working-tree file (path from `safe_path`) through a uniquely named temp file
/// renamed over the target: a symlink at the target is replaced, never followed, and a
/// crash never leaves a half-written file.
pub(crate) fn write_workdir_file(target: &Path, content: &[u8]) -> GitResult<()> {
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

/// Mode of a submodule entry: its id is a commit of the submodule, not a blob.
const GITLINK_MODE: u32 = 0o160000;

/// Blob content for display (lossy for binary files).
fn blob_text(repo: &Repository, entry: Option<&IndexEntry>) -> GitResult<Option<String>> {
    match entry {
        Some(e) if !e.id.is_zero() && e.mode == GITLINK_MODE => Ok(Some(format!("Subproject commit {}\n", e.id))),
        Some(e) if !e.id.is_zero() => {
            let blob = repo.find_blob(e.id)?;
            Ok(Some(String::from_utf8_lossy(blob.content()).into_owned()))
        }
        _ => Ok(None),
    }
}

/// A side of a conflict, None when that side has no file.
fn present(entry: Option<&IndexEntry>) -> Option<&IndexEntry> {
    entry.filter(|e| !e.id.is_zero())
}

/// Text the merge tool can edit: valid UTF-8 without NUL bytes (Git's binary heuristic).
fn is_utf8_text(data: &[u8]) -> bool {
    !data[..data.len().min(8000)].contains(&0) && std::str::from_utf8(data).is_ok()
}

/// A merged LFS pointer: a small pointer text with conflict markers instead of an object.
fn lfs_pointer_with_markers(path: &Path) -> bool {
    path.metadata().is_ok_and(|m| m.len() <= 4096)
        && std::fs::read(path).is_ok_and(|data| {
            let text = String::from_utf8_lossy(&data);
            text.contains("git-lfs.github.com/spec") && text.lines().any(|l| l.starts_with("<<<<<<<"))
        })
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
    fn details_flag_binary_and_missing_sides() {
        let dir = setup_conflict_repo();
        let p = dir.path().to_str().unwrap();
        let d = GitEngine::get_conflict_details(p, "file.txt").unwrap();
        assert!(!d.binary && !d.ours_missing && !d.theirs_missing);
        assert!(is_utf8_text("caf\u{e9}\n".as_bytes()));
        assert!(!is_utf8_text(b"a\0b"));
        assert!(!is_utf8_text(b"caf\xe9\n"));

        // modify (main) / delete (branch-b)
        let run = |args: &[&str]| { Command::new("git").args(args).current_dir(p).output().unwrap(); };
        run(&["merge", "--abort"]);
        run(&["checkout", "-b", "branch-b", "HEAD~1"]);
        run(&["rm", "-q", "file.txt"]);
        run(&["commit", "-qm", "delete"]);
        run(&["checkout", "-q", "main"]);
        run(&["merge", "branch-b"]);
        let d = GitEngine::get_conflict_details(p, "file.txt").unwrap();
        assert!(!d.ours_missing && d.theirs_missing);
    }

    #[test]
    fn details_report_symlink_and_submodule_modes() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_str().unwrap();
        let run = |args: &[&str]| -> String {
            let out = Command::new("git").args(args).current_dir(p).output().unwrap();
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        };
        run(&["init", "-q", "-b", "main"]);
        run(&["config", "user.email", "t@t"]);
        run(&["config", "user.name", "T"]);
        // Entries written straight to the index: no symlink or submodule needed on disk.
        let blob = |content: &str| {
            let path = dir.path().join("blob.tmp");
            std::fs::write(&path, content).unwrap();
            run(&["hash-object", "-w", "blob.tmp"])
        };
        let set = |mode: &str, id: &str, name: &str| {
            run(&["update-index", "--add", "--cacheinfo", &format!("{},{},{}", mode, id, name)]);
        };
        set("120000", &blob("target-base"), "link");
        run(&["commit", "-qm", "base"]);
        let c1 = run(&["rev-parse", "HEAD"]);
        set("160000", &c1, "sub");
        run(&["commit", "-qm", "sub"]);
        let c2 = run(&["rev-parse", "HEAD"]);
        run(&["checkout", "-q", "-b", "other"]);
        set("120000", &blob("target-theirs"), "link");
        set("160000", &c2, "sub");
        run(&["commit", "-qm", "theirs"]);
        run(&["checkout", "-q", "main"]);
        set("120000", &blob("target-ours"), "link");
        set("160000", &c1.chars().rev().collect::<String>(), "sub");
        run(&["commit", "-qm", "ours"]);
        run(&["merge", "other"]);

        let link = GitEngine::get_conflict_details(p, "link").unwrap();
        assert_eq!((link.ours_mode, link.theirs_mode), (0o120000, 0o120000));
        let sub = GitEngine::get_conflict_details(p, "sub").unwrap();
        assert_eq!(sub.theirs_mode, 0o160000);
        assert!(sub.theirs.starts_with("Subproject commit "), "{}", sub.theirs);
        assert!(GitEngine::get_conflicts(p).unwrap().iter().any(|c| c.path == "sub"), "listing does not fail on a submodule");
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
