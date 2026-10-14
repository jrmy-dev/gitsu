//! Patch files: export commits (`git format-patch`, a series in a folder or one mbox file),
//! working changes and stashes (full diffs, binary and untracked files included), preview a
//! patch file, and apply it to the working tree (`git apply --3way`) or as commits
//! (`git am --3way`). Conflicts go to the resolver; a paused `git am` is continued, skipped
//! or aborted from the banner.

use git2::{Diff, DiffFormat, DiffOptions, Oid, Repository};
use serde::Serialize;
use std::path::{Path, PathBuf};

use super::engine::{ensure_clean_state, resolve_commit, GitEngine};
use super::rebase::{output_text, sequencer_command, sequencer_outcome};
use super::types::*;

fn err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

fn workdir(repo: &Repository) -> GitResult<PathBuf> {
    repo.workdir().map(Path::to_path_buf).ok_or_else(|| err("Bare repositories have no working tree"))
}

/// Runs git in the working tree and returns stdout, or git's error.
/// The patch file as the git process sees it (its Linux path for a WSL repository).
fn patch_arg(repo: &Repository, patch_path: &str) -> GitResult<String> {
    crate::util::git_path_arg(&workdir(repo)?.to_string_lossy(), patch_path).map_err(GitError::Git)
}

fn git(repo: &Repository, args: &[&str]) -> GitResult<Vec<u8>> {
    let cwd = workdir(repo)?;
    let out = crate::util::git_output(&cwd.to_string_lossy(), args).map_err(GitError::Git)?;
    if !out.status.success() {
        let text = output_text(&out);
        return Err(err(text.trim().lines().last().unwrap_or("git failed").to_string()));
    }
    Ok(out.stdout)
}

/// Exports `shas` (applied in this order) with `git format-patch`: numbered files in the
/// folder `dest`, or one mbox file `dest`. Returns the files written.
pub fn export_commits(repo_path: &str, shas: &[String], dest: &str, mbox: bool) -> GitResult<Vec<String>> {
    let repo = Repository::open(repo_path)?;
    if shas.is_empty() {
        return Err(err("No commit to export"));
    }
    let mut oids: Vec<Oid> = Vec::new();
    for s in shas {
        let c = resolve_commit(&repo, s)?;
        if c.parent_count() > 1 {
            return Err(err(format!("{} is a merge commit: it cannot be exported as a patch", super::engine::short_sha(c.id()))));
        }
        oids.push(c.id());
    }
    if mbox {
        let mut out: Vec<u8> = Vec::new();
        for oid in &oids {
            out.extend(git(&repo, &["format-patch", "-1", "--stdout", "--binary", &oid.to_string()])?);
        }
        std::fs::write(dest, out)?;
        return Ok(vec![dest.to_string()]);
    }
    std::fs::create_dir_all(dest)?;
    let mut files = Vec::new();
    for (i, oid) in oids.iter().enumerate() {
        let number = (i + 1).to_string();
        let out = git(&repo, &["format-patch", "-1", "--binary", "--start-number", &number, "-o", dest, &oid.to_string()])?;
        files.extend(String::from_utf8_lossy(&out).lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()));
    }
    Ok(files)
}

/// Full patch text of a diff (binary files as `GIT binary patch`), like `git diff --binary`.
fn diff_text(diff: &Diff<'_>, out: &mut Vec<u8>) -> GitResult<()> {
    diff.print(DiffFormat::Patch, |_d, _h, line| {
        if matches!(line.origin(), '+' | '-' | ' ') {
            out.push(line.origin() as u8);
        }
        out.extend_from_slice(line.content());
        true
    })?;
    Ok(())
}

/// Like `diff_text`, but stops once `out` holds `limit` bytes; true when it stopped early.
fn diff_text_limited(diff: &Diff<'_>, out: &mut Vec<u8>, limit: usize) -> GitResult<bool> {
    let mut cut = false;
    let printed = diff.print(DiffFormat::Patch, |_d, _h, line| {
        if out.len() >= limit {
            cut = true;
            return false;
        }
        if matches!(line.origin(), '+' | '-' | ' ') {
            out.push(line.origin() as u8);
        }
        // One line can be megabytes (minified files): cut inside it.
        let room = limit.saturating_sub(out.len());
        let content = line.content();
        if content.len() > room {
            out.extend_from_slice(&content[..room]);
            out.push(b'\n');
            cut = true;
            return false;
        }
        out.extend_from_slice(content);
        true
    });
    match printed {
        Err(_) if cut => Ok(true),
        Err(e) => Err(e.into()),
        Ok(()) => Ok(false),
    }
}

/// `binary`: binary files as `GIT binary patch` content; otherwise only named.
fn options(untracked: bool, binary: bool) -> DiffOptions {
    let mut o = DiffOptions::new();
    o.show_binary(binary).ignore_submodules(true);
    if untracked {
        o.include_untracked(true).recurse_untracked_dirs(true).show_untracked_content(true);
    }
    o
}

fn working_diff<'r>(repo: &'r Repository, scope: &str, binary: bool) -> GitResult<Diff<'r>> {
    let head = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
    Ok(match scope {
        "staged" => repo.diff_tree_to_index(head.as_ref(), None, Some(&mut options(false, binary)))?,
        "unstaged" => repo.diff_index_to_workdir(None, Some(&mut options(true, binary)))?,
        "all" => repo.diff_tree_to_workdir_with_index(head.as_ref(), Some(&mut options(true, binary)))?,
        other => return Err(err(format!("Unknown scope '{}'", other))),
    })
}

/// Working changes as a patch: "staged" (index vs HEAD), "unstaged" (working tree vs index,
/// untracked files included) or "all" (working tree vs HEAD, untracked included).
pub fn working_patch(repo_path: &str, scope: &str) -> GitResult<Vec<u8>> {
    let repo = Repository::open(repo_path)?;
    let mut out = Vec::new();
    diff_text(&working_diff(&repo, scope, true)?, &mut out)?;
    Ok(out)
}

fn stash_oid(repo: &mut Repository, index: usize) -> GitResult<Oid> {
    let mut found: Option<Oid> = None;
    repo.stash_foreach(|i, _, oid| {
        if i == index {
            found = Some(*oid);
        }
        true
    })?;
    found.ok_or_else(|| err(format!("stash@{{{}}} does not exist", index)))
}

/// A stash's changes against the commit it was made on, then its untracked files.
fn stash_diffs(repo: &Repository, oid: Oid, binary: bool) -> GitResult<Vec<Diff<'_>>> {
    let stash = repo.find_commit(oid)?;
    let base = stash.parent(0)?.tree()?;
    let mut diffs = vec![repo.diff_tree_to_tree(Some(&base), Some(&stash.tree()?), Some(&mut options(false, binary)))?];
    if let Ok(untracked) = stash.parent(2) {
        diffs.push(repo.diff_tree_to_tree(None, Some(&untracked.tree()?), Some(&mut options(false, binary)))?);
    }
    Ok(diffs)
}

/// A stash as a patch: its changes against the commit it was made on, then its untracked files.
pub fn stash_patch(repo_path: &str, index: usize) -> GitResult<Vec<u8>> {
    let mut repo = Repository::open(repo_path)?;
    let oid = stash_oid(&mut repo, index)?;
    let mut out = Vec::new();
    for diff in stash_diffs(&repo, oid, true)? {
        diff_text(&diff, &mut out)?;
    }
    Ok(out)
}

/// Patch text for an AI prompt: binary files are only named ("Binary files … differ"), never
/// sent, and building stops at `limit` bytes. Returns the text and whether it was cut.
pub fn working_patch_for_ai(repo_path: &str, scope: &str, limit: usize) -> GitResult<(String, bool)> {
    let repo = Repository::open(repo_path)?;
    let mut out = Vec::new();
    let cut = diff_text_limited(&working_diff(&repo, scope, false)?, &mut out, limit)?;
    Ok((String::from_utf8_lossy(&out).into_owned(), cut))
}

/// `working_patch_for_ai` for a stash.
pub fn stash_patch_for_ai(repo_path: &str, index: usize, limit: usize) -> GitResult<(String, bool)> {
    let mut repo = Repository::open(repo_path)?;
    let oid = stash_oid(&mut repo, index)?;
    let mut out = Vec::new();
    let mut cut = false;
    for diff in stash_diffs(&repo, oid, false)? {
        cut |= diff_text_limited(&diff, &mut out, limit)?;
    }
    Ok((String::from_utf8_lossy(&out).into_owned(), cut))
}

/// Writes a working-changes or stash patch to `dest`; refuses an empty one.
pub fn write_patch(dest: &str, patch: &[u8]) -> GitResult<()> {
    if patch.is_empty() {
        return Err(err("Nothing to export: there are no changes"));
    }
    std::fs::write(dest, patch)?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PatchFile {
    pub path: String,
    /// None for binary files.
    pub added: Option<usize>,
    pub removed: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PatchPreview {
    pub files: Vec<PatchFile>,
    /// Subjects of the commits in a `format-patch` / mbox file (empty for a plain diff).
    pub commits: Vec<String>,
}

/// Commit subjects of an mbox (`From <sha> …` then `Subject: [PATCH n/m] …`).
pub(crate) fn mbox_subjects(text: &str) -> Vec<String> {
    let mut subjects = Vec::new();
    let mut in_header = false;
    for line in text.lines() {
        if line.starts_with("From ") && line.split_whitespace().nth(1).is_some_and(|s| s.len() >= 40 && s.chars().all(|c| c.is_ascii_hexdigit())) {
            in_header = true;
            continue;
        }
        if in_header {
            if let Some(s) = line.strip_prefix("Subject: ") {
                let s = s.trim();
                let s = if s.starts_with("[PATCH") { s.split_once("] ").map(|(_, r)| r).unwrap_or(s) } else { s };
                subjects.push(s.to_string());
                in_header = false;
            } else if line.is_empty() {
                in_header = false;
            }
        }
    }
    subjects
}

/// Files a patch touches (`git apply --numstat`) and the commits of an mbox.
pub fn preview_patch(repo_path: &str, patch_path: &str) -> GitResult<PatchPreview> {
    let repo = Repository::open(repo_path)?;
    let bytes = std::fs::read(patch_path)?;
    let arg = patch_arg(&repo, patch_path)?;
    let out = git(&repo, &["apply", "--numstat", &arg])?;
    let files = String::from_utf8_lossy(&out)
        .lines()
        .filter_map(|l| {
            let mut parts = l.splitn(3, '\t');
            let added = parts.next()?;
            let removed = parts.next()?;
            let path = parts.next()?.to_string();
            Some(PatchFile { path, added: added.parse().ok(), removed: removed.parse().ok() })
        })
        .collect::<Vec<_>>();
    if files.is_empty() {
        return Err(err("This file contains no patch"));
    }
    Ok(PatchPreview { files, commits: mbox_subjects(&String::from_utf8_lossy(&bytes)) })
}

/// Applies a patch file: `as_commits` runs `git am --3way` (one commit per patch, paused on
/// conflicts), otherwise `git apply --3way` changes the working tree and the index (conflicted
/// files are left for the resolver). `success: false` when conflicts or a pause remain.
pub fn apply_patch(repo_path: &str, patch_path: &str, as_commits: bool) -> GitResult<RebaseResult> {
    let repo = Repository::open(repo_path)?;
    ensure_clean_state(&repo, "apply a patch")?;
    let patch_path = patch_arg(&repo, patch_path)?;
    let patch_path = patch_path.as_str();
    let mut cmd = sequencer_command(&repo, false)?;
    if as_commits {
        cmd.args(["am", "--3way", patch_path]);
        let out = crate::util::command_output(cmd, None).map_err(GitError::Git)?;
        return sequencer_outcome(repo_path, &out);
    }
    cmd.args(["apply", "--3way", patch_path]);
    let out = crate::util::command_output(cmd, None).map_err(GitError::Git)?;
    let repo = Repository::open(repo_path)?;
    let conflicts = GitEngine::collect_conflicts(&repo)?;
    if !conflicts.is_empty() {
        let n = conflicts.len();
        return Ok(RebaseResult {
            success: false,
            conflicts,
            current_commit: None,
            total_commits: None,
            message: format!("The patch applied with conflicts in {} file{}: resolve them.", n, if n == 1 { "" } else { "s" }),
        });
    }
    if !out.status.success() {
        let text = output_text(&out);
        let detail: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        return Err(err(detail[detail.len().saturating_sub(3)..].join("\n")));
    }
    Ok(RebaseResult { success: true, conflicts: vec![], current_commit: None, total_commits: None, message: String::new() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn g(dir: &str, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("repo").to_string_lossy().to_string();
        std::fs::create_dir_all(&p).unwrap();
        g(&p, &["init", "--initial-branch=main"]);
        g(&p, &["config", "user.email", "me@x.com"]);
        g(&p, &["config", "user.name", "Me"]);
        g(&p, &["config", "core.autocrlf", "false"]);
        std::fs::write(format!("{}/a.txt", p), "one\ntwo\nthree\n").unwrap();
        g(&p, &["add", "-A"]);
        g(&p, &["commit", "-m", "base"]);
        (dir, p)
    }

    fn commit(p: &str, file: &str, content: &[u8], msg: &str) -> String {
        std::fs::write(format!("{}/{}", p, file), content).unwrap();
        g(p, &["add", "-A"]);
        g(p, &["-c", "user.name=Author", "commit", "-m", msg]);
        g(p, &["rev-parse", "HEAD"])
    }

    #[test]
    fn commits_round_trip_through_a_series_and_an_mbox() {
        let (d, p) = repo();
        let c1 = commit(&p, "b.txt", b"b\n", "add b");
        let c2 = commit(&p, "bin.dat", &[0u8, 1, 2, 255, 0, 7], "add binary");
        let folder = d.path().join("series").to_string_lossy().to_string();
        let files = export_commits(&p, &[c1.clone(), c2.clone()], &folder, false).unwrap();
        assert_eq!(files.len(), 2);
        assert!(files[0].contains("0001-add-b") && files[1].contains("0002-add-binary"), "{:?}", files);
        let mbox = d.path().join("all.mbox").to_string_lossy().to_string();
        export_commits(&p, &[c1, c2], &mbox, true).unwrap();

        let preview = preview_patch(&p, &mbox).unwrap();
        assert_eq!(preview.commits, vec!["add b".to_string(), "add binary".to_string()]);
        assert!(preview.files.iter().any(|f| f.path == "bin.dat" && f.added.is_none()));

        g(&p, &["reset", "--hard", "HEAD~2"]);
        let res = apply_patch(&p, &mbox, true).unwrap();
        assert!(res.success, "{:?}", res);
        assert_eq!(g(&p, &["log", "--format=%s|%an", "-2"]), "add binary|Author\nadd b|Author");
        assert_eq!(std::fs::read(format!("{}/bin.dat", p)).unwrap(), vec![0u8, 1, 2, 255, 0, 7]);
    }

    #[test]
    fn working_changes_and_stash_round_trip() {
        let (d, p) = repo();
        std::fs::write(format!("{}/a.txt", p), "one\nTWO\nthree\n").unwrap();
        g(&p, &["add", "a.txt"]);
        std::fs::write(format!("{}/new.txt", p), "untracked\n").unwrap();
        std::fs::write(format!("{}/img.bin", p), [9u8, 0, 9]).unwrap();
        let staged = working_patch(&p, "staged").unwrap();
        assert!(String::from_utf8_lossy(&staged).contains("+TWO") && !String::from_utf8_lossy(&staged).contains("new.txt"));
        let all = working_patch(&p, "all").unwrap();
        let path = d.path().join("wip.patch").to_string_lossy().to_string();
        write_patch(&path, &all).unwrap();

        g(&p, &["reset", "--hard"]);
        g(&p, &["clean", "-fd"]);
        assert!(write_patch(&path, &working_patch(&p, "all").unwrap()).is_err(), "nothing to export");
        write_patch(&path, &all).unwrap();
        let res = apply_patch(&p, &path, false).unwrap();
        assert!(res.success, "{:?}", res);
        assert_eq!(std::fs::read_to_string(format!("{}/a.txt", p)).unwrap(), "one\nTWO\nthree\n");
        assert_eq!(std::fs::read_to_string(format!("{}/new.txt", p)).unwrap(), "untracked\n");
        assert_eq!(std::fs::read(format!("{}/img.bin", p)).unwrap(), vec![9u8, 0, 9]);

        // Stash with an untracked file.
        g(&p, &["stash", "push", "-u", "-m", "wip"]);
        let stash = stash_patch(&p, 0).unwrap();
        let text = String::from_utf8_lossy(&stash);
        assert!(text.contains("+TWO") && text.contains("new.txt"), "{}", text);
        assert!(stash_patch(&p, 3).is_err());
    }

    #[test]
    fn ai_patches_name_binary_files_without_their_content_and_stop_at_the_limit() {
        let (_d, p) = repo();
        let binary: Vec<u8> = (0..4096u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(format!("{}/key.bin", p), &binary).unwrap();
        std::fs::write(format!("{}/a.txt", p), "one\nTWO\nthree\n").unwrap();
        let (text, cut) = working_patch_for_ai(&p, "all", 100_000).unwrap();
        assert!(!cut);
        assert!(text.contains("+TWO"), "{text}");
        assert!(text.contains("key.bin") && !text.contains("GIT binary patch"), "{text}");
        assert!(String::from_utf8_lossy(&working_patch(&p, "all").unwrap()).contains("GIT binary patch"));

        let many: String = (0..2000).map(|i| format!("line {i}\n")).collect();
        std::fs::write(format!("{}/big.txt", p), &many).unwrap();
        let (text, cut) = working_patch_for_ai(&p, "all", 1000).unwrap();
        assert!(cut);
        assert!(text.len() < 1200, "{}", text.len());

        // A single 3 MB line is cut inside the line.
        std::fs::remove_file(format!("{}/big.txt", p)).unwrap();
        std::fs::write(format!("{}/min.js", p), "x".repeat(3 << 20)).unwrap();
        let (text, cut) = working_patch_for_ai(&p, "all", 5000).unwrap();
        assert!(cut);
        assert!(text.len() <= 5001, "{}", text.len());

        g(&p, &["stash", "push", "-u", "-m", "wip"]);
        let (text, _) = stash_patch_for_ai(&p, 0, 100_000).unwrap();
        assert!(text.contains("+TWO") && text.contains("key.bin") && !text.contains("GIT binary patch"), "{text}");
    }

    #[test]
    fn apply_and_am_stop_on_conflicts() {
        let (d, p) = repo();
        let c = commit(&p, "a.txt", b"one\nfrom patch\nthree\n", "change two");
        let path = d.path().join("c.patch").to_string_lossy().to_string();
        export_commits(&p, &[c], &path, true).unwrap();
        g(&p, &["reset", "--hard", "HEAD~1"]);
        commit(&p, "a.txt", b"one\nlocal\nthree\n", "local two");

        // Working tree: conflicted file left for the resolver.
        let res = apply_patch(&p, &path, false).unwrap();
        assert!(!res.success && res.conflicts.len() == 1, "{:?}", res);
        g(&p, &["reset", "--hard"]);

        // As commits: git am pauses; abort through the banner path.
        let res = apply_patch(&p, &path, true).unwrap();
        assert!(!res.success && res.conflicts.len() == 1, "{:?}", res);
        assert_eq!(GitEngine::operation_state(&p).unwrap(), "am");
        GitEngine::resolve_conflict(&p, "a.txt", ConflictStrategy::Theirs).unwrap();
        let res = GitEngine::continue_rebase(&p).unwrap();
        assert!(res.success, "{:?}", res);
        assert_eq!(g(&p, &["log", "-1", "--format=%s"]), "change two");

        // Skip and abort.
        g(&p, &["reset", "--hard", "HEAD~1"]);
        assert!(!apply_patch(&p, &path, true).unwrap().success);
        assert!(GitEngine::skip_rebase_step(&p).unwrap().success);
        assert_eq!(g(&p, &["log", "-1", "--format=%s"]), "local two");
        assert!(!apply_patch(&p, &path, true).unwrap().success);
        GitEngine::abort_rebase(&p).unwrap();
        assert_eq!(GitEngine::operation_state(&p).unwrap(), "clean");
    }

    #[test]
    fn mbox_subjects_parse_numbered_patches() {
        let text = "From 0123456789012345678901234567890123456789 Mon Sep 17 00:00:00 2001\nFrom: A <a@x>\nSubject: [PATCH 1/2] first\n\nbody\nFrom 1123456789012345678901234567890123456789 Mon Sep 17 00:00:00 2001\nSubject: second\n";
        assert_eq!(mbox_subjects(text), vec!["first".to_string(), "second".to_string()]);
        assert!(mbox_subjects("diff --git a/x b/x\n").is_empty());
    }
}
