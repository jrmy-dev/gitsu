//! Stash extras: stash only some paths, rename a stash, list a stash's files, take one file out
//! of a stash, and the check made before applying a stash onto a dirty working tree.

use git2::{Oid, Repository, Status, StatusOptions};
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::Path;

use super::conflicts::safe_path;
use super::engine::{conflicted_paths, literal_pathspec, remove_workdir_file, validate_workdir_path};
use super::types::*;

fn git_err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

const STASH_REF: &str = "refs/stash";

fn workdir(repo: &Repository) -> GitResult<String> {
    repo.workdir()
        .map(|w| w.to_string_lossy().into_owned())
        .ok_or_else(|| git_err("Bare repositories have no working tree"))
}

/// `git stash push` of `paths` only (`--include-untracked` when one of them is untracked), through
/// the Git CLI so filters (Git LFS) apply. Paths go through stdin: no command line limit.
pub fn stash_paths(repo_path: &str, message: Option<&str>, paths: &[String], keep_index: bool) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let rels = paths.iter().map(|p| validate_workdir_path(p)).collect::<GitResult<Vec<_>>>()?;
    if rels.is_empty() {
        return Err(git_err("No file selected"));
    }
    let conflicted = conflicted_paths(&repo)?;
    if let Some(p) = rels.iter().find(|p| conflicted.contains(p)) {
        return Err(git_err(format!("'{}' has unresolved conflicts: resolve them first", p)));
    }
    let untracked = rels.iter().any(|p| {
        repo.status_file(Path::new(p)).is_ok_and(|s| s.is_wt_new() && !s.intersects(Status::INDEX_NEW))
    });
    let msg = message.map(str::trim).filter(|m| !m.is_empty()).unwrap_or("WIP stash");
    let mut args = vec!["--literal-pathspecs", "stash", "push", "-m", msg];
    if untracked {
        args.push("--include-untracked");
    }
    if keep_index {
        args.push("--keep-index");
    }
    args.extend(["--pathspec-from-file=-", "--pathspec-file-nul"]);
    let mut input = Vec::new();
    for p in &rels {
        input.extend_from_slice(p.as_bytes());
        input.push(0);
    }
    let out = crate::util::git_output_with_stdin(&workdir(&repo)?, &args, &[], Some(input)).map_err(git_err)?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(git_err(crate::util::redact_url_credentials(if stderr.is_empty() { stdout.trim() } else { &stderr })));
    }
    if stdout.contains("No local changes to save") {
        return Err(git_err("No local changes to stash in the selected files"));
    }
    Ok(())
}

/// Commit of `stash@{index}`.
fn stash_oid(repo: &Repository, index: usize) -> GitResult<Oid> {
    let reflog = repo.reflog(STASH_REF)?;
    reflog
        .get(index)
        .map(|e| e.id_new())
        .ok_or_else(|| git_err(format!("stash@{{{}}} does not exist", index)))
}

/// "On main: <message>" with `message` in place of the old text, keeping Git's branch prefix.
fn renamed_message(old: &str, message: &str) -> String {
    let prefix = ["WIP on ", "On "]
        .iter()
        .find_map(|p| old.strip_prefix(p).and_then(|rest| rest.split_once(": ").map(|(branch, _)| branch)))
        .map(|branch| format!("On {}: ", branch))
        .unwrap_or_default();
    format!("{}{}", prefix, message)
}

/// Renames `stash@{index}`: its stash commit and position stay, only the message of its reflog
/// entry changes (what `git stash list` shows). The whole reflog is rewritten through Git's
/// lock file, so the change is all or nothing.
pub fn rename_stash(repo_path: &str, index: usize, message: &str) -> GitResult<()> {
    let message = message.split_whitespace().collect::<Vec<_>>().join(" ");
    if message.is_empty() {
        return Err(git_err("Enter a message"));
    }
    let repo = Repository::open(repo_path)?;
    let mut reflog = repo.reflog(STASH_REF)?;
    if index >= reflog.len() {
        return Err(git_err(format!("stash@{{{}}} does not exist", index)));
    }
    // Newest first in the reflog; appended back oldest first.
    let entries: Vec<(Oid, git2::Signature<'static>, String)> = reflog
        .iter()
        .enumerate()
        .map(|(i, e)| {
            let old = e.message().unwrap_or("").to_string();
            let msg = if i == index { renamed_message(&old, &message) } else { old };
            (e.id_new(), e.committer().to_owned(), msg)
        })
        .collect();
    while !reflog.is_empty() {
        reflog.remove(0, false)?;
    }
    for (id, sig, msg) in entries.iter().rev() {
        reflog.append(*id, sig, Some(msg))?;
    }
    reflog.write()?;
    Ok(())
}

/// A file a stash changes: tracked changes (stash commit vs its base) or an untracked file.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StashFile {
    pub path: String,
    /// "added", "modified", "deleted" or "untracked".
    pub status: String,
}

pub fn stash_files(repo_path: &str, index: usize) -> GitResult<Vec<StashFile>> {
    let repo = Repository::open(repo_path)?;
    let commit = repo.find_commit(stash_oid(&repo, index)?)?;
    let base = commit.parent(0)?.tree()?;
    let mut files = Vec::new();
    let diff = repo.diff_tree_to_tree(Some(&base), Some(&commit.tree()?), None)?;
    for d in diff.deltas() {
        let path = d.new_file().path().or_else(|| d.old_file().path()).map(|p| p.to_string_lossy().replace('\\', "/"));
        let status = match d.status() {
            git2::Delta::Added => "added",
            git2::Delta::Deleted => "deleted",
            _ => "modified",
        };
        if let Some(path) = path {
            files.push(StashFile { path, status: status.to_string() });
        }
    }
    if let Ok(untracked) = commit.parent(2) {
        let diff = repo.diff_tree_to_tree(None, Some(&untracked.tree()?), None)?;
        for d in diff.deltas() {
            if let Some(p) = d.new_file().path() {
                files.push(StashFile { path: p.to_string_lossy().replace('\\', "/"), status: "untracked".into() });
            }
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

/// Writes `path` as it is in `stash@{index}` to the working tree (a file the stash deleted is
/// deleted); the index and the stash are left alone.
pub fn take_file_from_stash(repo_path: &str, index: usize, path: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let rel = validate_workdir_path(path)?;
    if conflicted_paths(&repo)?.contains(&rel) {
        return Err(git_err(format!("'{}' has unresolved conflicts: resolve them first", rel)));
    }
    let commit = repo.find_commit(stash_oid(&repo, index)?)?;
    let file = stash_files(repo_path, index)?
        .into_iter()
        .find(|f| f.path == rel)
        .ok_or_else(|| git_err(format!("'{}' is not changed in stash@{{{}}}", rel, index)))?;
    if file.status == "deleted" {
        let wd = repo.workdir().ok_or_else(|| git_err("Bare repositories have no working tree"))?;
        return remove_workdir_file(wd, &rel);
    }
    let source = if file.status == "untracked" { commit.parent(2)? } else { commit };
    let wd = repo.workdir().ok_or_else(|| git_err("Bare repositories have no working tree"))?.to_path_buf();
    safe_path(&wd, &rel)?;
    let mut co = git2::build::CheckoutBuilder::new();
    co.force().update_index(false).path(literal_pathspec(&rel));
    repo.checkout_tree(source.as_object(), Some(&mut co))?;
    Ok(())
}

/// What applying a stash would meet in the working tree.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StashApplyCheck {
    /// Uncommitted changes (untracked files included) exist.
    pub dirty: bool,
    /// Files changed both locally and by the stash.
    pub overlapping: Vec<String>,
}

pub fn stash_apply_check(repo_path: &str, index: usize) -> GitResult<StashApplyCheck> {
    let repo = Repository::open(repo_path)?;
    let mut opts = StatusOptions::new();
    opts.include_untracked(true).recurse_untracked_dirs(true).include_ignored(false);
    let local: BTreeSet<String> = repo
        .statuses(Some(&mut opts))?
        .iter()
        .filter_map(|e| e.path().map(str::to_string))
        .collect();
    if local.is_empty() {
        return Ok(StashApplyCheck { dirty: false, overlapping: Vec::new() });
    }
    let mut stash_paths: BTreeSet<String> = stash_files(repo_path, index)?.into_iter().map(|f| f.path).collect();
    // The stash's index commit may touch paths its working-tree commit restored.
    let commit = repo.find_commit(stash_oid(&repo, index)?)?;
    if let (Ok(base), Ok(staged)) = (commit.parent(0), commit.parent(1)) {
        let diff = repo.diff_tree_to_tree(Some(&base.tree()?), Some(&staged.tree()?), None)?;
        for d in diff.deltas() {
            if let Some(p) = d.new_file().path().or_else(|| d.old_file().path()) {
                stash_paths.insert(p.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    let overlapping = local.intersection(&stash_paths).cloned().collect();
    Ok(StashApplyCheck { dirty: true, overlapping })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::engine::GitEngine;

    fn git(dir: &str, args: &[&str]) -> String {
        let out = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    fn repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().into_owned();
        git(&p, &["init", "-q", "-b", "main"]);
        git(&p, &["config", "user.name", "T"]);
        git(&p, &["config", "user.email", "t@example.com"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        for f in ["a.txt", "b.txt", "c.txt"] {
            write(&p, f, "base\n");
        }
        git(&p, &["add", "."]);
        git(&p, &["commit", "-q", "-m", "base"]);
        (dir, p)
    }

    fn write(dir: &str, f: &str, content: &str) {
        std::fs::write(Path::new(dir).join(f), content).unwrap();
    }

    fn read(dir: &str, f: &str) -> String {
        std::fs::read_to_string(Path::new(dir).join(f)).unwrap()
    }

    #[test]
    fn partial_stash_takes_only_the_selected_files() {
        let (_d, p) = repo();
        write(&p, "a.txt", "a changed\n");
        write(&p, "b.txt", "b changed\n");
        write(&p, "[new].txt", "untracked\n");
        stash_paths(&p, Some("only a"), &["a.txt".into(), "[new].txt".into()], false).unwrap();
        assert_eq!(read(&p, "a.txt"), "base\n");
        assert_eq!(read(&p, "b.txt"), "b changed\n", "not selected: kept");
        assert!(!Path::new(&p).join("[new].txt").exists(), "untracked file stashed");
        assert!(git(&p, &["stash", "list"]).contains("On main: only a"));
        let files: Vec<String> = stash_files(&p, 0).unwrap().into_iter().map(|f| format!("{} {}", f.status, f.path)).collect();
        assert_eq!(files, vec!["untracked [new].txt", "modified a.txt"]);
        assert!(stash_paths(&p, None, &["c.txt".into()], false).is_err(), "nothing to stash there");
    }

    #[test]
    fn rename_keeps_the_stash_commit_and_its_position() {
        let (_d, p) = repo();
        write(&p, "a.txt", "one\n");
        git(&p, &["stash", "push", "-m", "first"]);
        write(&p, "b.txt", "two\n");
        git(&p, &["stash", "push", "-m", "second"]);
        let before = git(&p, &["rev-parse", "stash@{1}", "stash@{0}"]);
        rename_stash(&p, 1, "  renamed\nfirst ").unwrap();
        assert_eq!(git(&p, &["rev-parse", "stash@{1}", "stash@{0}"]), before);
        let list = git(&p, &["stash", "list", "--format=%gs"]);
        assert_eq!(list, "On main: second\nOn main: renamed first\n");
        let mut engine = GitEngine::open_repo(&p).unwrap();
        assert_eq!(engine.list_stashes().unwrap()[1].message, "On main: renamed first");
        git(&p, &["stash", "pop", "stash@{1}"]);
        assert_eq!(read(&p, "a.txt"), "one\n");
        assert!(rename_stash(&p, 5, "x").is_err());
        assert!(rename_stash(&p, 0, "   ").is_err());
        assert_eq!(renamed_message("WIP on feat/x: 1234567 subject", "new"), "On feat/x: new");
        assert_eq!(renamed_message("custom", "new"), "new");
    }

    #[test]
    fn take_one_file_from_a_stash() {
        let (_d, p) = repo();
        write(&p, "a.txt", "stashed a\n");
        write(&p, "b.txt", "stashed b\n");
        write(&p, "new.txt", "stashed new\n");
        git(&p, &["stash", "push", "-u", "-m", "s"]);
        take_file_from_stash(&p, 0, "b.txt").unwrap();
        take_file_from_stash(&p, 0, "new.txt").unwrap();
        assert_eq!(read(&p, "a.txt"), "base\n");
        assert_eq!(read(&p, "b.txt"), "stashed b\n");
        assert_eq!(read(&p, "new.txt"), "stashed new\n");
        assert_eq!(git(&p, &["diff", "--cached", "--name-only"]), "", "the index is untouched");
        assert_eq!(git(&p, &["stash", "list"]).lines().count(), 1, "the stash is kept");
        assert!(take_file_from_stash(&p, 0, "c.txt").is_err());
    }

    #[test]
    fn apply_check_reports_dirty_trees_and_overlaps() {
        let (_d, p) = repo();
        write(&p, "a.txt", "stashed\n");
        git(&p, &["stash", "push", "-m", "s"]);
        assert_eq!(stash_apply_check(&p, 0).unwrap(), StashApplyCheck { dirty: false, overlapping: vec![] });
        write(&p, "b.txt", "local\n");
        assert_eq!(stash_apply_check(&p, 0).unwrap(), StashApplyCheck { dirty: true, overlapping: vec![] });
        write(&p, "a.txt", "local too\n");
        assert_eq!(stash_apply_check(&p, 0).unwrap().overlapping, vec!["a.txt".to_string()]);
    }
}
