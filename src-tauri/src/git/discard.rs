//! Discarding part of a file's changes (a hunk or selected lines), on the same diffs as hunk and
//! line staging. Unstaged side: the selected index → working tree changes are reverted in the
//! working file. Staged side: the selected HEAD → index changes are removed from the index and
//! from the working file, which must then have no unstaged changes of its own.
//!
//! The working file is edited line by line on its raw bytes, so line endings Git converts
//! (CRLF checkouts of LF blobs) and lines outside the selection are kept byte for byte. Each line
//! the edit relies on must match the diff exactly once its CR is ignored; otherwise (the file
//! changed meanwhile, a filter rewrites it) nothing is written.

use git2::{DiffOptions, Patch, Repository, Status};
use std::path::Path;

use super::conflicts::{read_workdir_file, safe_path, write_workdir_file};
use super::engine::{self, conflicted_paths, index_entry, line_selected, literal_pathspec, partial_index_update, validate_workdir_path, IndexEdit};
use super::lfs;
use super::types::*;

fn git_err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

/// Which changes of the file a discard applies to.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum DiscardSide {
    Unstaged,
    Staged,
}

/// Discards hunk `hunk_idx` (indices of `get_commit_hunks("WIP", path)` for that side).
pub fn discard_hunk(repo_path: &str, path: &str, hunk_idx: usize, side: DiscardSide) -> GitResult<()> {
    let kind = if side == DiscardSide::Staged { "staged" } else { "unstaged" };
    discard_selected(repo_path, path, side, &|h, _| h == hunk_idx)
        .map_err(|e| engine::missing_hunk_error(e, hunk_idx, kind, path))
}

/// Discards the selected lines: for the unstaged side `added` are working-file line numbers and
/// `removed` index line numbers; for the staged side index and HEAD line numbers.
pub fn discard_lines(repo_path: &str, path: &str, selection: &LineSelection, side: DiscardSide) -> GitResult<()> {
    discard_selected(repo_path, path, side, &|_, line| line_selected(selection, line))
}

type Select<'a> = dyn Fn(usize, &git2::DiffLine<'_>) -> bool + 'a;

fn discard_selected(repo_path: &str, path: &str, side: DiscardSide, select: &Select<'_>) -> GitResult<()> {
    super::undo_ops::track_discard(repo_path, &[path.to_string()], || discard_selected_untracked(repo_path, path, side, select))
}

fn discard_selected_untracked(repo_path: &str, path: &str, side: DiscardSide, select: &Select<'_>) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let workdir = repo
        .workdir()
        .ok_or_else(|| git_err("Bare repositories have no working tree"))?
        .to_path_buf();
    let rel = validate_workdir_path(path)?;
    if let Some(driver) = lfs::filter_driver(&repo, &rel) {
        let what = if driver == "lfs" { "a Git LFS file".to_string() } else { format!("stored through the '{}' filter", driver) };
        return Err(git_err(format!("'{}' is {}: discard the whole file", rel, what)));
    }
    if conflicted_paths(&repo)?.contains(&rel) {
        return Err(git_err(format!("'{}' has unresolved conflicts: resolve them first", rel)));
    }
    let target = safe_path(&workdir, &rel)?;
    if target.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(git_err(format!("'{}' is a symbolic link: discard the whole file", rel)));
    }
    if side == DiscardSide::Staged {
        let status = repo.status_file(Path::new(&rel)).unwrap_or(Status::CURRENT);
        if status.intersects(Status::WT_MODIFIED | Status::WT_DELETED | Status::WT_TYPECHANGE | Status::WT_RENAMED) {
            return Err(git_err(format!(
                "'{}' also has unstaged changes: discard or stage them before discarding part of its staged changes",
                rel
            )));
        }
        // After `git rm --cached` the file left on disk is untracked: putting the staged
        // deletion back would append the deleted lines to the file that is still there.
        if status.contains(Status::WT_NEW) || (status.contains(Status::INDEX_DELETED) && target.symlink_metadata().is_ok()) {
            return Err(git_err(format!(
                "'{}' is staged for deletion but still on disk: unstage the deletion instead of discarding part of it",
                rel
            )));
        }
    }

    let index = repo.index()?;
    let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
    let mut opts = DiffOptions::new();
    opts.pathspec(&rel).disable_pathspec_match(true);
    let diff = match side {
        DiscardSide::Unstaged => {
            opts.include_untracked(true).recurse_untracked_dirs(true).show_untracked_content(true);
            repo.diff_index_to_workdir(Some(&index), Some(&mut opts))?
        }
        DiscardSide::Staged => repo.diff_tree_to_index(head_tree.as_ref(), Some(&index), Some(&mut opts))?,
    };
    if diff.deltas().len() == 0 {
        return Err(git_err(format!("No {} changes in '{}'", if side == DiscardSide::Staged { "staged" } else { "unstaged" }, rel)));
    }
    let binary_err = || git_err(format!("Cannot discard part of binary file '{}'; discard the whole file", rel));
    let patch = Patch::from_diff(&diff, 0)?.ok_or_else(binary_err)?;
    if patch.delta().flags().is_binary() {
        return Err(binary_err());
    }

    let on_disk = target.symlink_metadata().is_ok();
    let raw = if on_disk { read_workdir_file(&target)? } else { Vec::new() };
    let edit = revert_selected(&raw, &patch, select)?;
    if !edit.selected_any {
        return Err(git_err("The selection contains no changed lines"));
    }

    if side == DiscardSide::Staged {
        partial_index_update(&repo, &rel, IndexEdit::Unstage, |h, l| select(h, l))?;
        let repo = Repository::open(repo_path)?;
        let index = repo.index()?;
        if index.get_path(Path::new(&rel), 0).is_none() {
            // Back to "not in HEAD, not in the index": the file the staged changes created goes too.
            return engine::remove_workdir_file(&workdir, &rel);
        }
    }
    if on_disk {
        write_workdir_file(&target, &edit.content)
    } else {
        // Nothing on disk to take line endings from: let checkout apply Git's filters.
        let mode = u32::from(patch.delta().old_file().mode()).max(0o100644);
        write_through_checkout(&repo, &rel, &edit.content, mode)
    }
}

struct RevertEdit {
    content: Vec<u8>,
    selected_any: bool,
}

/// `line` of the patch (Git's clean form) and the raw working-file line are the same line, CR
/// before the newline aside.
fn same_line(raw: &[u8], clean: &[u8]) -> bool {
    if raw == clean {
        return true;
    }
    match (raw.strip_suffix(b"\r\n"), clean.strip_suffix(b"\n")) {
        (Some(r), Some(c)) => r == c,
        _ => false,
    }
}

/// The raw lines of the patch's new side with the selected changes reverted: selected
/// additions are dropped, selected deletions put back (with the file's CRLF line ending when
/// it uses one). Lines outside the selection are copied as they are.
fn revert_selected(raw: &[u8], patch: &Patch<'_>, select: &Select<'_>) -> GitResult<RevertEdit> {
    let lines: Vec<&[u8]> = raw.split_inclusive(|b| *b == b'\n').collect();
    let crlf = lines.iter().any(|l| l.ends_with(b"\r\n"));
    let mismatch = || git_err("The file changed since its diff was read (or a Git filter rewrites it): refresh and try again");
    let mut out: Vec<u8> = Vec::with_capacity(raw.len());
    let push = |out: &mut Vec<u8>, bytes: &[u8]| {
        if !out.is_empty() && !out.ends_with(b"\n") {
            out.extend_from_slice(if crlf { b"\r\n" } else { b"\n" });
        }
        out.extend_from_slice(bytes);
    };
    let mut pos = 0usize;
    let mut selected_any = false;
    for h in 0..patch.num_hunks() {
        let (hunk, count) = patch.hunk(h)?;
        let start = hunk.new_start() as usize;
        let copy_until = if hunk.new_lines() == 0 { start } else { start.saturating_sub(1) };
        if copy_until > lines.len() || copy_until < pos {
            return Err(mismatch());
        }
        while pos < copy_until {
            push(&mut out, lines[pos]);
            pos += 1;
        }
        for l in 0..count {
            let line = patch.line_in_hunk(h, l)?;
            match line.origin() {
                ' ' | '+' => {
                    let current = *lines.get(pos).ok_or_else(mismatch)?;
                    if !same_line(current, line.content()) {
                        return Err(mismatch());
                    }
                    pos += 1;
                    let drop = line.origin() == '+' && select(h, &line);
                    selected_any |= drop;
                    if !drop {
                        push(&mut out, current);
                    }
                }
                '-' if select(h, &line) => {
                    selected_any = true;
                    let content = line.content();
                    match content.strip_suffix(b"\n") {
                        Some(body) if crlf && !body.ends_with(b"\r") => {
                            push(&mut out, body);
                            out.extend_from_slice(b"\r\n");
                        }
                        _ => push(&mut out, content),
                    }
                }
                _ => {}
            }
        }
    }
    while pos < lines.len() {
        push(&mut out, lines[pos]);
        pos += 1;
    }
    Ok(RevertEdit { content: out, selected_any })
}

/// Writes `content` (Git's clean form) to the working file the way checkout would (CRLF and
/// smudge filters, file mode), leaving the index untouched.
fn write_through_checkout(repo: &Repository, rel: &str, content: &[u8], mode: u32) -> GitResult<()> {
    let id = repo.blob(content)?;
    let mut tmp = git2::Index::new()?;
    tmp.add(&index_entry(rel, mode, id, content.len()))?;
    let tree = repo.find_tree(tmp.write_tree_to(repo)?)?;
    let mut co = git2::build::CheckoutBuilder::new();
    co.force().update_index(false).path(literal_pathspec(rel));
    repo.checkout_tree(tree.as_object(), Some(&mut co))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn git(dir: &str, args: &[&str]) -> String {
        let out = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    fn repo_with(file: &str, content: &[u8], config: &[(&str, &str)]) -> (TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().into_owned();
        git(&p, &["init", "-q", "-b", "main"]);
        git(&p, &["config", "user.name", "T"]);
        git(&p, &["config", "user.email", "t@example.com"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        for (k, v) in config {
            git(&p, &["config", k, v]);
        }
        std::fs::write(dir.path().join(file), content).unwrap();
        git(&p, &["add", "."]);
        git(&p, &["commit", "-q", "-m", "init"]);
        (dir, p)
    }

    fn read(dir: &str, file: &str) -> Vec<u8> {
        std::fs::read(Path::new(dir).join(file)).unwrap()
    }

    const BASE: &str = "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\n";

    #[test]
    fn discards_one_unstaged_hunk_and_keeps_the_other() {
        let (_d, p) = repo_with("f.txt", BASE.as_bytes(), &[]);
        std::fs::write(Path::new(&p).join("f.txt"), "A\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nL\n").unwrap();
        discard_hunk(&p, "f.txt", 1, DiscardSide::Unstaged).unwrap();
        assert_eq!(String::from_utf8(read(&p, "f.txt")).unwrap(), "A\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\n");
        assert_eq!(git(&p, &["diff", "--cached", "--name-only"]), "", "the index is untouched");
        assert!(discard_hunk(&p, "f.txt", 3, DiscardSide::Unstaged).is_err());
    }

    #[test]
    fn discards_selected_lines_of_a_crlf_checkout_keeping_its_line_endings() {
        let (_d, p) = repo_with("f.txt", BASE.as_bytes(), &[("core.autocrlf", "true")]);
        std::fs::remove_file(Path::new(&p).join("f.txt")).unwrap();
        git(&p, &["checkout", "--", "f.txt"]);
        let crlf = BASE.replace('\n', "\r\n");
        assert_eq!(read(&p, "f.txt"), crlf.as_bytes());
        // Replace b with B and add x after it; discard only the removal of b and the added x.
        let edited = crlf.replace("b\r\n", "B\r\nx\r\n");
        std::fs::write(Path::new(&p).join("f.txt"), &edited).unwrap();
        let sel = LineSelection { added: vec![(3, 3)], removed: vec![(2, 2)] };
        discard_lines(&p, "f.txt", &sel, DiscardSide::Unstaged).unwrap();
        assert_eq!(String::from_utf8(read(&p, "f.txt")).unwrap(), crlf.replace("b\r\n", "b\r\nB\r\n"));
    }

    #[test]
    fn mixed_line_endings_outside_the_selection_are_kept() {
        let (_d, p) = repo_with("f.txt", BASE.as_bytes(), &[]);
        let edited = "a\r\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\nnew\n";
        std::fs::write(Path::new(&p).join("f.txt"), edited).unwrap();
        // Hunk 0 is the CR added to line 1, hunk 1 the new last line.
        discard_hunk(&p, "f.txt", 1, DiscardSide::Unstaged).unwrap();
        assert_eq!(String::from_utf8(read(&p, "f.txt")).unwrap(), "a\r\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\n");
    }

    #[test]
    fn a_file_changed_after_its_diff_is_refused() {
        let (_d, p) = repo_with("f.txt", BASE.as_bytes(), &[]);
        let repo = Repository::open(&p).unwrap();
        std::fs::write(Path::new(&p).join("f.txt"), "a\nB\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\n").unwrap();
        let index = repo.index().unwrap();
        let diff = repo.diff_index_to_workdir(Some(&index), None).unwrap();
        let patch = Patch::from_diff(&diff, 0).unwrap().unwrap();
        let other = b"a\nZ\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\n";
        assert!(revert_selected(other, &patch, &|_, _| true).is_err());
        assert!(revert_selected(b"a\nB\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\n", &patch, &|_, _| true).is_ok());
        assert!(revert_selected(b"a\n", &patch, &|_, _| true).is_err(), "too short");
    }

    #[test]
    fn staged_lines_are_removed_from_the_index_and_the_working_file() {
        let (_d, p) = repo_with("f.txt", BASE.as_bytes(), &[]);
        std::fs::write(Path::new(&p).join("f.txt"), "a\nB\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\nm\n").unwrap();
        git(&p, &["add", "f.txt"]);
        // Discard the staged "m" only (line 13 of the index file).
        let sel = LineSelection { added: vec![(13, 13)], removed: vec![] };
        discard_lines(&p, "f.txt", &sel, DiscardSide::Staged).unwrap();
        let expected = "a\nB\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\n";
        assert_eq!(String::from_utf8(read(&p, "f.txt")).unwrap(), expected);
        assert_eq!(git(&p, &["show", ":f.txt"]), expected);
        assert_eq!(git(&p, &["status", "--porcelain"]), "M  f.txt\n");
    }

    #[test]
    fn staged_discard_is_refused_when_the_file_has_unstaged_changes() {
        let (_d, p) = repo_with("f.txt", BASE.as_bytes(), &[]);
        std::fs::write(Path::new(&p).join("f.txt"), "a\nB\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\n").unwrap();
        git(&p, &["add", "f.txt"]);
        std::fs::write(Path::new(&p).join("f.txt"), "a\nB\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\nz\n").unwrap();
        let e = discard_hunk(&p, "f.txt", 0, DiscardSide::Staged).unwrap_err().to_string();
        assert!(e.contains("unstaged changes"), "{}", e);
    }

    #[test]
    fn staged_deletion_of_a_file_kept_on_disk_is_refused() {
        let (_d, p) = repo_with("f.txt", b"one\ntwo\n", &[]);
        git(&p, &["rm", "-q", "--cached", "f.txt"]);
        let e = discard_hunk(&p, "f.txt", 0, DiscardSide::Staged).unwrap_err().to_string();
        assert!(e.contains("staged for deletion"), "{}", e);
        let sel = LineSelection { added: vec![], removed: vec![(1, 2)] };
        assert!(discard_lines(&p, "f.txt", &sel, DiscardSide::Staged).is_err());
        assert_eq!(read(&p, "f.txt"), b"one\ntwo\n");
        assert_eq!(git(&p, &["status", "--porcelain"]), "D  f.txt\n?? f.txt\n");
    }

    #[test]
    fn discarding_all_staged_lines_of_a_new_file_removes_it() {
        let (_d, p) = repo_with("f.txt", BASE.as_bytes(), &[]);
        std::fs::write(Path::new(&p).join("new.txt"), "one\ntwo\n").unwrap();
        git(&p, &["add", "new.txt"]);
        discard_hunk(&p, "new.txt", 0, DiscardSide::Staged).unwrap();
        assert!(!Path::new(&p).join("new.txt").exists());
        assert_eq!(git(&p, &["status", "--porcelain"]), "");
    }

    #[test]
    fn restoring_lines_of_a_deleted_file_recreates_it() {
        let (_d, p) = repo_with("f.txt", b"one\ntwo\nthree\n", &[]);
        std::fs::remove_file(Path::new(&p).join("f.txt")).unwrap();
        let sel = LineSelection { added: vec![], removed: vec![(2, 2)] };
        discard_lines(&p, "f.txt", &sel, DiscardSide::Unstaged).unwrap();
        assert_eq!(String::from_utf8(read(&p, "f.txt")).unwrap(), "two\n");
    }

    #[test]
    fn lfs_and_filtered_files_are_refused() {
        let (_d, p) = repo_with(".gitattributes", b"*.bin filter=lfs diff=lfs merge=lfs -text\n", &[]);
        std::fs::write(Path::new(&p).join("x.bin"), "data\n").unwrap();
        let e = discard_hunk(&p, "x.bin", 0, DiscardSide::Unstaged).unwrap_err().to_string();
        assert!(e.contains("Git LFS"), "{}", e);
        assert!(discard_hunk(&p, "../x", 0, DiscardSide::Unstaged).is_err());
    }
}
