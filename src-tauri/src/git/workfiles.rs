//! Working-tree file operations beyond staging: executable-bit (mode) changes, ignore rules,
//! creating / renaming / deleting files and restoring files from a commit. Every path coming
//! from the UI goes through `validate_workdir_path`, and every write through `safe_path`.

use git2::{DiffOptions, Repository, Status};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use super::conflicts::safe_path;
use super::engine::{conflicted_paths, index_entry, list_paths, literal_pathspec, resolve_commit, validate_workdir_path};
use super::types::*;

fn git_err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

fn workdir(repo: &Repository) -> GitResult<PathBuf> {
    repo.workdir()
        .map(Path::to_path_buf)
        .ok_or_else(|| git_err("Bare repositories have no working tree"))
}

// ── Mode changes ─────────────────────────────────────────────────────────────

const REGULAR: u32 = 0o100644;
const EXECUTABLE: u32 = 0o100755;

fn is_regular(mode: u32) -> bool {
    mode == REGULAR || mode == EXECUTABLE
}

/// Above this many changed files, unstaged mode changes are not looked for (one more diff).
const MODE_SCAN_LIMIT: usize = 2000;

/// Executable-bit changes among the listed modified files: HEAD → index for staged ones,
/// index → working tree (as libgit2 sees it, honoring `core.fileMode`) for unstaged ones.
pub(crate) fn mode_changes(repo: &Repository, staged: &[FileChange], unstaged: &[FileChange]) -> Vec<ModeChange> {
    let mut out = Vec::new();
    let Ok(index) = repo.index() else { return out };
    let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
    if let Some(tree) = &head_tree {
        for f in staged.iter().filter(|f| f.status == FileStatus::Modified) {
            let old = tree.get_path(Path::new(&f.path)).ok().map(|e| e.filemode() as u32);
            let new = index.get_path(Path::new(&f.path), 0).map(|e| e.mode);
            if let (Some(old), Some(new)) = (old, new) {
                if old != new && is_regular(old) && is_regular(new) {
                    out.push(ModeChange { path: f.path.clone(), staged: true, old_mode: old, new_mode: new });
                }
            }
        }
    }
    let candidates: Vec<&str> = unstaged
        .iter()
        .filter(|f| f.status == FileStatus::Modified)
        .map(|f| f.path.as_str())
        .collect();
    if candidates.is_empty() || candidates.len() > MODE_SCAN_LIMIT {
        return out;
    }
    let mut opts = DiffOptions::new();
    opts.disable_pathspec_match(true);
    for p in &candidates {
        opts.pathspec(p);
    }
    if let Ok(diff) = repo.diff_index_to_workdir(Some(&index), Some(&mut opts)) {
        for d in diff.deltas() {
            let (old, new) = (u32::from(d.old_file().mode()), u32::from(d.new_file().mode()));
            if old != new && is_regular(old) && is_regular(new) {
                if let Some(p) = d.new_file().path() {
                    let path = p.to_string_lossy().replace('\\', "/");
                    out.push(ModeChange { path, staged: false, old_mode: old, new_mode: new });
                }
            }
        }
    }
    out
}

/// On Windows the file system has no executable bit: with `core.fileMode` on (Git's default when
/// the setting is missing), every file committed as executable shows as changed.
pub(crate) fn spurious_filemode_likely(repo: &Repository) -> bool {
    cfg!(windows) && repo.config().ok().and_then(|c| c.get_bool("core.fileMode").ok()).unwrap_or(true)
}

/// Stages only the executable-bit change of `path`: the index entry keeps its content.
pub fn stage_mode_change(repo_path: &str, path: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let rel = validate_workdir_path(path)?;
    let mut index = repo.index()?;
    let mut entry = index
        .get_path(Path::new(&rel), 0)
        .ok_or_else(|| git_err(format!("'{}' is not tracked", rel)))?;
    let mut opts = DiffOptions::new();
    opts.pathspec(&rel).disable_pathspec_match(true);
    let diff = repo.diff_index_to_workdir(Some(&index), Some(&mut opts))?;
    let new_mode = diff
        .deltas()
        .map(|d| u32::from(d.new_file().mode()))
        .find(|m| is_regular(*m) && *m != entry.mode)
        .ok_or_else(|| git_err(format!("'{}' has no unstaged mode change", rel)))?;
    entry.mode = new_mode;
    index.add(&entry)?;
    index.write()?;
    Ok(())
}

/// Puts the index entry's mode back to HEAD's, keeping the staged content.
pub fn unstage_mode_change(repo_path: &str, path: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let rel = validate_workdir_path(path)?;
    let head_mode = repo
        .head()
        .ok()
        .and_then(|h| h.peel_to_tree().ok())
        .and_then(|t| t.get_path(Path::new(&rel)).ok())
        .map(|e| e.filemode() as u32)
        .ok_or_else(|| git_err(format!("'{}' is not in the last commit", rel)))?;
    let mut index = repo.index()?;
    let mut entry = index
        .get_path(Path::new(&rel), 0)
        .ok_or_else(|| git_err(format!("'{}' is not in the index", rel)))?;
    if entry.mode == head_mode || !is_regular(entry.mode) || !is_regular(head_mode) {
        return Err(git_err(format!("'{}' has no staged mode change", rel)));
    }
    entry.mode = head_mode;
    index.add(&entry)?;
    index.write()?;
    Ok(())
}

/// `core.fileMode = false` in the repository's own config (`.git/config`).
pub fn disable_filemode(repo_path: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let mut local = repo.config()?.open_level(git2::ConfigLevel::Local)?;
    local.set_bool("core.fileMode", false)?;
    Ok(())
}

// ── Ignore rules ─────────────────────────────────────────────────────────────

/// What an ignore rule made from a path covers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IgnoreTarget {
    /// This file only.
    File,
    /// Every file with the same extension.
    Extension,
    /// The folder holding the file.
    Folder,
    /// The path is itself a folder (tree view).
    Dir,
}

/// The rule to add and where, plus the tracked files it would stop tracking.
#[derive(Debug, Clone, Serialize)]
pub struct IgnorePlan {
    pub pattern: String,
    /// Repository-relative path of the file the rule goes to (`.git/info/exclude` when local).
    pub file: String,
    pub tracked: Vec<String>,
}

/// Escapes the characters `.gitignore` gives a meaning to, so the path matches literally.
pub(crate) fn escape_ignore(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for (i, c) in text.chars().enumerate() {
        match c {
            '*' | '?' | '[' | ']' | '\\' => {
                out.push('\\');
                out.push(c);
            }
            '#' | '!' if i == 0 => {
                out.push('\\');
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    // Trailing spaces are dropped by Git unless escaped.
    let trimmed = out.trim_end_matches(' ').len();
    let spaces = out.len() - trimmed;
    if spaces > 0 {
        out.truncate(trimmed);
        out.push_str(&"\\ ".repeat(spaces));
    }
    out
}

fn parent_dir(rel: &str) -> &str {
    rel.rsplit_once('/').map(|(d, _)| d).unwrap_or("")
}

/// The `.gitignore` the rule goes to: the nearest existing one from `dir` up to the root, else
/// the root's. Returns its folder (repository-relative, "" for the root).
fn nearest_gitignore(workdir: &Path, dir: &str) -> String {
    let mut current = dir.to_string();
    loop {
        if current.is_empty() || workdir.join(&current).join(".gitignore").is_file() {
            return current;
        }
        current = parent_dir(&current).to_string();
    }
}

fn plan_ignore(repo: &Repository, path: &str, target: IgnoreTarget, local_only: bool) -> GitResult<IgnorePlan> {
    let wd = workdir(repo)?;
    let rel = validate_workdir_path(path)?;
    let (target, dir) = match target {
        IgnoreTarget::Dir => (IgnoreTarget::Folder, rel.as_str()),
        t => (t, parent_dir(&rel)),
    };
    // A folder rule must live above that folder.
    let search_from = if target == IgnoreTarget::Folder { parent_dir(dir) } else { dir };
    if target == IgnoreTarget::Folder && dir.is_empty() {
        return Err(git_err(format!("'{}' is at the root of the repository: ignore the file instead", rel)));
    }
    let base = if local_only { String::new() } else { nearest_gitignore(&wd, search_from) };
    let relative_to_base = |p: &str| -> String {
        if base.is_empty() { p.to_string() } else { p[base.len() + 1..].to_string() }
    };
    let name = rel.rsplit('/').next().unwrap_or(&rel);
    let ext = name
        .rsplit_once('.')
        .filter(|(stem, ext)| !stem.is_empty() && !ext.is_empty())
        .map(|(_, ext)| format!(".{}", ext));
    let pattern = match target {
        IgnoreTarget::File => format!("/{}", escape_ignore(&relative_to_base(&rel))),
        IgnoreTarget::Folder | IgnoreTarget::Dir => format!("/{}/", escape_ignore(&relative_to_base(dir))),
        IgnoreTarget::Extension => {
            let ext = ext.as_deref().ok_or_else(|| git_err(format!("'{}' has no extension", name)))?;
            format!("*{}", escape_ignore(ext))
        }
    };
    let file = if local_only {
        ".git/info/exclude".to_string()
    } else if base.is_empty() {
        ".gitignore".to_string()
    } else {
        format!("{}/.gitignore", base)
    };
    let index = repo.index()?;
    let in_scope = |p: &str| -> bool {
        match target {
            IgnoreTarget::File => p == rel,
            IgnoreTarget::Folder | IgnoreTarget::Dir => p.starts_with(&format!("{}/", dir)),
            IgnoreTarget::Extension => {
                let under_base = base.is_empty() || p.starts_with(&format!("{}/", base));
                let ext = ext.as_deref().unwrap_or_default();
                under_base && p.rsplit('/').next().is_some_and(|n| n.len() > ext.len() && n.ends_with(ext))
            }
        }
    };
    let tracked = index
        .iter()
        .filter(|e| e.flags & 0x3000 == 0)
        .map(|e| String::from_utf8_lossy(&e.path).into_owned())
        .filter(|p| in_scope(p))
        .collect();
    Ok(IgnorePlan { pattern, file, tracked })
}

/// The rule "Ignore" would add for `path` and the tracked files it covers.
pub fn ignore_plan(repo_path: &str, path: &str, target: IgnoreTarget, local_only: bool) -> GitResult<IgnorePlan> {
    let repo = Repository::open(repo_path)?;
    plan_ignore(&repo, path, target, local_only)
}

/// Adds the ignore rule for `path` (once) and, with `untrack`, removes the files it covers from
/// the index (`git rm --cached`: they stay on disk). Returns the plan that was applied.
pub fn ignore(repo_path: &str, path: &str, target: IgnoreTarget, local_only: bool, untrack: bool) -> GitResult<IgnorePlan> {
    let repo = Repository::open(repo_path)?;
    let plan = plan_ignore(&repo, path, target, local_only)?;
    let file = if local_only {
        repo.path().join("info").join("exclude")
    } else {
        safe_path(&workdir(&repo)?, &plan.file)?
    };
    let untrack = untrack && !plan.tracked.is_empty();
    // Checked before the rule is written, so a refusal leaves nothing half done.
    if untrack {
        let conflicted = conflicted_paths(&repo)?;
        if let Some(p) = plan.tracked.iter().find(|p| conflicted.contains(p)) {
            return Err(git_err(format!("'{}' has unresolved conflicts: resolve them first", p)));
        }
        // Like `git rm --cached`: staged content that is neither in HEAD nor on disk would be lost.
        let staged = Status::INDEX_NEW | Status::INDEX_MODIFIED | Status::INDEX_TYPECHANGE | Status::INDEX_RENAMED;
        let local = Status::WT_MODIFIED | Status::WT_TYPECHANGE;
        let at_risk: Vec<String> = plan
            .tracked
            .iter()
            .filter(|p| {
                let s = repo.status_file(Path::new(p.as_str())).unwrap_or(Status::CURRENT);
                s.intersects(staged) && s.intersects(local)
            })
            .cloned()
            .collect();
        if !at_risk.is_empty() {
            return Err(git_err(format!(
                "Staged content different from both the file and HEAD would be lost in {}: stage or unstage it first",
                list_paths(&at_risk)
            )));
        }
    }
    append_rule(&file, &plan.pattern)?;
    if untrack {
        let mut index = repo.index()?;
        for p in &plan.tracked {
            index.remove_path(Path::new(p))?;
        }
        index.write()?;
    }
    Ok(plan)
}

fn append_rule(file: &Path, pattern: &str) -> GitResult<()> {
    let existing = std::fs::read(file).unwrap_or_default();
    let text = String::from_utf8_lossy(&existing);
    if text.lines().any(|l| l.trim_end_matches('\r') == pattern) {
        return Ok(());
    }
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let mut out = existing.clone();
    if !out.is_empty() && !out.ends_with(b"\n") {
        out.extend_from_slice(newline.as_bytes());
    }
    out.extend_from_slice(pattern.as_bytes());
    out.extend_from_slice(newline.as_bytes());
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(file, out)?;
    Ok(())
}

// ── Create, rename, delete ───────────────────────────────────────────────────

/// Creates an empty file (and its folders). Refuses an existing path.
pub fn create_file(repo_path: &str, path: &str) -> GitResult<String> {
    let repo = Repository::open(repo_path)?;
    let rel = validate_workdir_path(path)?;
    let target = safe_path(&workdir(&repo)?, &rel)?;
    if target.symlink_metadata().is_ok() {
        return Err(git_err(format!("'{}' already exists", rel)));
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::OpenOptions::new().write(true).create_new(true).open(&target)?;
    Ok(rel)
}

/// Moves a file or folder inside the working tree. Tracked entries move in the index too (same
/// content and mode), so Git shows a rename instead of a deletion and a new file.
pub fn rename_path(repo_path: &str, from: &str, to: &str) -> GitResult<String> {
    let repo = Repository::open(repo_path)?;
    let wd = workdir(&repo)?;
    let from_rel = validate_workdir_path(from)?;
    let to_rel = validate_workdir_path(to)?;
    if from_rel == to_rel {
        return Err(git_err("The new path is the same as the old one"));
    }
    if to_rel.starts_with(&format!("{}/", from_rel)) {
        return Err(git_err(format!("Cannot move '{}' into itself", from_rel)));
    }
    let source = safe_path(&wd, &from_rel)?;
    let dest = safe_path(&wd, &to_rel)?;
    if source.symlink_metadata().is_err() {
        return Err(git_err(format!("'{}' does not exist", from_rel)));
    }
    // A case-only rename on a case-insensitive file system finds the source at the destination;
    // on a case-sensitive one (Linux, WSL) the destination may be another file.
    let case_only = from_rel.eq_ignore_ascii_case(&to_rel) && same_file(&source, &dest);
    if dest.symlink_metadata().is_ok() && !case_only {
        return Err(git_err(format!("'{}' already exists", to_rel)));
    }
    let prefix = format!("{}/", from_rel);
    let conflicted = conflicted_paths(&repo)?;
    if conflicted.iter().any(|p| *p == from_rel || p.starts_with(&prefix)) {
        return Err(git_err(format!("'{}' has unresolved conflicts: resolve them first", from_rel)));
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if case_only {
        let tmp = source.with_file_name(format!(".gitsu-rename-{}", uuid::Uuid::new_v4().simple()));
        std::fs::rename(&source, &tmp)?;
        std::fs::rename(&tmp, &dest)?;
    } else {
        std::fs::rename(&source, &dest)?;
    }

    let mut index = repo.index()?;
    let moved: Vec<git2::IndexEntry> = index
        .iter()
        .filter(|e| e.flags & 0x3000 == 0)
        .filter(|e| {
            let p = String::from_utf8_lossy(&e.path);
            p == from_rel.as_str() || p.starts_with(&prefix)
        })
        .collect();
    for e in &moved {
        let old = String::from_utf8_lossy(&e.path).into_owned();
        let new = format!("{}{}", to_rel, &old[from_rel.len()..]);
        index.remove_path(Path::new(&old))?;
        index.add(&index_entry(&new, e.mode, e.id, e.file_size as usize))?;
    }
    if !moved.is_empty() {
        index.write()?;
    }
    Ok(to_rel)
}

/// Both paths name the same file (one is the other with a different case on a case-insensitive
/// file system).
fn same_file(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (a.symlink_metadata(), b.symlink_metadata()) {
            (Ok(x), Ok(y)) => x.dev() == y.dev() && x.ino() == y.ino(),
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
        // canonicalize returns the name stored on disk, whatever case was asked for.
        match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
            (Ok(x), Ok(y)) => x == y,
            _ => false,
        }
    }
}

/// How a path was deleted.
#[derive(Debug, Clone, Serialize)]
pub struct DeleteOutcome {
    /// Moved to the OS trash (false: deleted permanently).
    pub trashed: bool,
}

/// Error prefix the UI recognizes to offer a permanent delete instead.
pub const TRASH_UNAVAILABLE: &str = "Cannot move to the trash";

/// Deletes a file or folder of the working tree: to the OS trash, or permanently when
/// `permanent` (asked again by the UI after the trash failed). The index is left alone, so a
/// tracked file shows as deleted.
pub fn delete_path(repo_path: &str, path: &str, permanent: bool) -> GitResult<DeleteOutcome> {
    delete_path_with(repo_path, path, permanent, &|p| trash::delete(p).map_err(|e| e.to_string()))
}

pub(crate) fn delete_path_with(
    repo_path: &str,
    path: &str,
    permanent: bool,
    to_trash: &dyn Fn(&Path) -> Result<(), String>,
) -> GitResult<DeleteOutcome> {
    let repo = Repository::open(repo_path)?;
    let rel = validate_workdir_path(path)?;
    let target = safe_path(&workdir(&repo)?, &rel)?;
    let meta = target
        .symlink_metadata()
        .map_err(|_| git_err(format!("'{}' does not exist", rel)))?;
    if !permanent {
        return match to_trash(&target) {
            Ok(()) => Ok(DeleteOutcome { trashed: true }),
            Err(e) => Err(git_err(format!("{} '{}': {}", TRASH_UNAVAILABLE, rel, e))),
        };
    }
    if meta.is_dir() {
        std::fs::remove_dir_all(&target)?;
    } else {
        std::fs::remove_file(&target)?;
    }
    Ok(DeleteOutcome { trashed: false })
}

// ── Restore from a commit ────────────────────────────────────────────────────

/// Of `paths`, those whose uncommitted changes (staged, unstaged, or an untracked or ignored
/// file in the way) a restore would overwrite.
pub fn restore_conflicts(repo_path: &str, paths: &[String]) -> GitResult<Vec<String>> {
    let repo = Repository::open(repo_path)?;
    let wd = workdir(&repo)?;
    let mut dirty = Vec::new();
    for p in paths {
        let rel = validate_workdir_path(p)?;
        let status = repo.status_file(Path::new(&rel)).unwrap_or(Status::CURRENT);
        // An ignored file (`.env`…) exists only on this machine: overwriting it loses it for good.
        let in_the_way = if status == Status::IGNORED {
            safe_path(&wd, &rel)?.symlink_metadata().is_ok()
        } else {
            !status.is_empty()
        };
        if in_the_way {
            dirty.push(rel);
        }
    }
    Ok(dirty)
}

/// Writes `paths` as they are in `rev` to the index and the working tree, like
/// `git restore --source=<rev> --staged --worktree`; a path absent from `rev` is removed from
/// both. Without `force`, refuses when that would overwrite uncommitted changes. `sources`, when
/// given, are the paths to read in `rev` for each of `paths` (a file renamed since then).
pub fn restore_from_commit(repo_path: &str, rev: &str, paths: &[String], sources: Option<&[String]>, force: bool) -> GitResult<()> {
    if paths.is_empty() {
        return Err(git_err("No file to restore"));
    }
    let repo = Repository::open(repo_path)?;
    let wd = workdir(&repo)?;
    let commit = resolve_commit(&repo, rev)?;
    let tree = commit.tree()?;
    let rels = paths.iter().map(|p| validate_workdir_path(p)).collect::<GitResult<Vec<_>>>()?;
    let sources = match sources {
        Some(s) if s.len() != rels.len() => return Err(git_err("Each restored file needs one source path")),
        Some(s) => s.iter().map(|p| validate_workdir_path(p)).collect::<GitResult<Vec<_>>>()?,
        None => rels.clone(),
    };
    let conflicted = conflicted_paths(&repo)?;
    if let Some(p) = rels.iter().find(|p| conflicted.contains(p)) {
        return Err(git_err(format!("'{}' has unresolved conflicts: resolve them first", p)));
    }
    if !force {
        let dirty = restore_conflicts(repo_path, &rels)?;
        if !dirty.is_empty() {
            return Err(git_err(format!("Uncommitted changes would be overwritten in {}", list_paths(&dirty))));
        }
    }
    let mut index = repo.index()?;
    let mut checkout = Vec::new();
    for (rel, source) in rels.iter().zip(&sources) {
        match tree.get_path(Path::new(source)) {
            Ok(entry) if entry.kind() == Some(git2::ObjectType::Blob) => {
                let size = repo.find_blob(entry.id()).map(|b| b.size()).unwrap_or(0);
                index.add(&index_entry(rel, entry.filemode() as u32, entry.id(), size))?;
                checkout.push(rel.clone());
            }
            Ok(_) => return Err(git_err(format!("'{}' is not a file in that commit", source))),
            Err(_) => {
                if index.get_path(Path::new(rel), 0).is_some() {
                    index.remove_path(Path::new(rel))?;
                }
                let target = safe_path(&wd, rel)?;
                if target.symlink_metadata().is_ok_and(|m| !m.is_dir()) {
                    std::fs::remove_file(&target)?;
                }
            }
        }
    }
    index.write()?;
    if !checkout.is_empty() {
        let mut co = git2::build::CheckoutBuilder::new();
        co.force();
        for rel in &checkout {
            co.path(literal_pathspec(rel));
        }
        repo.checkout_index(Some(&mut index), Some(&mut co))?;
    }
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

    fn repo() -> (TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().into_owned();
        git(&p, &["init", "-q", "-b", "main"]);
        git(&p, &["config", "user.name", "T"]);
        git(&p, &["config", "user.email", "t@example.com"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        (dir, p)
    }

    fn write(dir: &str, file: &str, content: &str) {
        let path = Path::new(dir).join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }

    fn commit_all(dir: &str, msg: &str) {
        git(dir, &["add", "-A"]);
        git(dir, &["commit", "-q", "-m", msg]);
    }

    fn read(dir: &str, file: &str) -> String {
        std::fs::read_to_string(Path::new(dir).join(file)).unwrap()
    }

    #[test]
    fn staged_mode_change_is_reported_and_unstaged_without_its_content() {
        let (_d, p) = repo();
        git(&p, &["config", "core.fileMode", "false"]);
        write(&p, "run.sh", "echo 1\n");
        commit_all(&p, "init");
        write(&p, "run.sh", "echo 2\n");
        git(&p, &["add", "run.sh"]);
        git(&p, &["update-index", "--chmod=+x", "run.sh"]);
        let status = super::super::engine::GitEngine::get_status(&p).unwrap();
        assert_eq!(status.mode_changes, vec![ModeChange { path: "run.sh".into(), staged: true, old_mode: REGULAR, new_mode: EXECUTABLE }]);
        assert!(!status.filemode_warning, "core.fileMode is off");
        unstage_mode_change(&p, "run.sh").unwrap();
        assert!(git(&p, &["ls-files", "-s", "run.sh"]).starts_with("100644"));
        assert_eq!(git(&p, &["show", ":run.sh"]), "echo 2\n", "the staged content is kept");
        assert!(unstage_mode_change(&p, "run.sh").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn unstaged_mode_change_is_staged_alone() {
        use std::os::unix::fs::PermissionsExt;
        let (_d, p) = repo();
        write(&p, "run.sh", "echo 1\n");
        commit_all(&p, "init");
        write(&p, "run.sh", "echo 2\n");
        std::fs::set_permissions(Path::new(&p).join("run.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
        let status = super::super::engine::GitEngine::get_status(&p).unwrap();
        assert!(status.mode_changes.iter().any(|m| !m.staged && m.new_mode == EXECUTABLE));
        stage_mode_change(&p, "run.sh").unwrap();
        assert!(git(&p, &["ls-files", "-s", "run.sh"]).starts_with("100755"));
        assert_eq!(git(&p, &["show", ":run.sh"]), "echo 1\n", "content stays unstaged");
    }

    #[cfg(windows)]
    #[test]
    fn executable_files_on_windows_with_filemode_on_warn_and_can_be_fixed() {
        let (_d, p) = repo();
        git(&p, &["config", "core.fileMode", "false"]);
        write(&p, "run.sh", "echo 1\n");
        git(&p, &["add", "run.sh"]);
        git(&p, &["update-index", "--chmod=+x", "run.sh"]);
        git(&p, &["commit", "-q", "-m", "init"]);
        git(&p, &["config", "core.fileMode", "true"]);
        write(&p, "run.sh", "echo 2\n");
        let status = super::super::engine::GitEngine::get_status(&p).unwrap();
        if status.mode_changes.is_empty() {
            return; // This libgit2 build ignores the executable bit on Windows.
        }
        assert!(status.filemode_warning);
        stage_mode_change(&p, "run.sh").unwrap();
        assert!(git(&p, &["ls-files", "-s", "run.sh"]).starts_with("100644"));
        disable_filemode(&p).unwrap();
        assert_eq!(git(&p, &["config", "--local", "core.fileMode"]).trim(), "false");
    }

    #[test]
    fn ignore_patterns_escape_special_characters() {
        assert_eq!(escape_ignore("a[1]*?.txt"), "a\\[1\\]\\*\\?.txt");
        assert_eq!(escape_ignore("#notes"), "\\#notes");
        assert_eq!(escape_ignore("!important"), "\\!important");
        assert_eq!(escape_ignore("x#y!"), "x#y!");
        assert_eq!(escape_ignore("trail  "), "trail\\ \\ ");
        assert_eq!(escape_ignore(r"back\slash"), r"back\\slash");
    }

    #[test]
    fn ignore_file_extension_and_folder_rules_match_like_git() {
        let (_d, p) = repo();
        write(&p, "keep.txt", "k\n");
        commit_all(&p, "init");
        write(&p, "logs/[x] debug.log", "1\n");
        write(&p, "logs/other.log", "1\n");
        write(&p, "src/gen/out.js", "1\n");

        let plan = ignore(&p, "logs/[x] debug.log", IgnoreTarget::File, false, false).unwrap();
        assert_eq!((plan.pattern.as_str(), plan.file.as_str()), ("/logs/\\[x\\] debug.log", ".gitignore"));
        let untracked = git(&p, &["status", "--porcelain", "-uall"]);
        assert!(untracked.contains("logs/other.log") && !untracked.contains("debug"), "{}", untracked);

        ignore(&p, "logs/other.log", IgnoreTarget::Extension, false, false).unwrap();
        ignore(&p, "src/gen/out.js", IgnoreTarget::Folder, false, false).unwrap();
        // The same rule is never added twice.
        ignore(&p, "src/gen/out.js", IgnoreTarget::Folder, false, false).unwrap();
        assert_eq!(read(&p, ".gitignore"), "/logs/\\[x\\] debug.log\n*.log\n/src/gen/\n");
        assert_eq!(git(&p, &["status", "--porcelain", "-uall"]), "?? .gitignore\n");
        assert!(ignore(&p, "keep.txt", IgnoreTarget::Folder, false, false).is_err(), "no folder at the root");
        let plan = ignore_plan(&p, "src/gen", IgnoreTarget::Dir, false).unwrap();
        assert_eq!(plan.pattern, "/src/gen/", "a folder of the tree view is the folder itself");
        assert!(ignore(&p, "Makefile", IgnoreTarget::Extension, false, false).is_err());
    }

    #[test]
    fn nearest_gitignore_and_local_exclude() {
        let (_d, p) = repo();
        write(&p, "web/.gitignore", "node_modules/\n");
        write(&p, "web/app/cache.tmp", "x");
        write(&p, "secret.env", "x");
        let plan = ignore(&p, "web/app/cache.tmp", IgnoreTarget::File, false, false).unwrap();
        assert_eq!((plan.pattern.as_str(), plan.file.as_str()), ("/app/cache.tmp", "web/.gitignore"));
        assert_eq!(read(&p, "web/.gitignore"), "node_modules/\n/app/cache.tmp\n");
        let plan = ignore(&p, "secret.env", IgnoreTarget::File, true, false).unwrap();
        assert_eq!(plan.file, ".git/info/exclude");
        assert!(read(&p, ".git/info/exclude").ends_with("/secret.env\n"));
        let status = git(&p, &["status", "--porcelain", "-uall"]);
        assert!(!status.contains("cache.tmp") && !status.contains("secret.env"), "{}", status);
    }

    #[test]
    fn ignore_and_stop_tracking_keeps_the_files_on_disk() {
        let (_d, p) = repo();
        write(&p, "build/a.o", "1");
        write(&p, "build/b.o", "2");
        write(&p, "main.c", "int main;\n");
        commit_all(&p, "init");
        let plan = ignore_plan(&p, "build/a.o", IgnoreTarget::Folder, false).unwrap();
        assert_eq!(plan.tracked, vec!["build/a.o".to_string(), "build/b.o".to_string()]);
        ignore(&p, "build/a.o", IgnoreTarget::Folder, false, true).unwrap();
        assert_eq!(git(&p, &["status", "--porcelain"]), "D  build/a.o\nD  build/b.o\n?? .gitignore\n");
        assert!(Path::new(&p).join("build/a.o").exists());
    }

    #[test]
    fn stop_tracking_refuses_staged_content_found_nowhere_else() {
        let (_d, p) = repo();
        write(&p, "secret.txt", "v1\n");
        commit_all(&p, "init");
        write(&p, "secret.txt", "staged\n");
        git(&p, &["add", "secret.txt"]);
        write(&p, "secret.txt", "on disk\n");
        let e = ignore(&p, "secret.txt", IgnoreTarget::File, false, true).unwrap_err().to_string();
        assert!(e.contains("secret.txt") && e.contains("different from both"), "{}", e);
        assert!(!Path::new(&p).join(".gitignore").exists(), "no rule added on refusal");
        assert_eq!(git(&p, &["show", ":secret.txt"]), "staged\n");
        // Staged content equal to the file on disk is not lost: allowed, like git rm --cached.
        git(&p, &["add", "secret.txt"]);
        ignore(&p, "secret.txt", IgnoreTarget::File, false, true).unwrap();
        assert_eq!(git(&p, &["status", "--porcelain"]), "D  secret.txt\n?? .gitignore\n");
    }

    #[test]
    fn restore_counts_an_ignored_file_in_the_way_as_a_local_change() {
        let (_d, p) = repo();
        write(&p, ".env", "committed\n");
        commit_all(&p, "env");
        let first = git(&p, &["rev-parse", "HEAD"]).trim().to_string();
        git(&p, &["rm", "-q", "--cached", ".env"]);
        write(&p, ".gitignore", ".env\n");
        commit_all(&p, "ignore env");
        write(&p, ".env", "local secret\n");
        assert_eq!(restore_conflicts(&p, &[".env".into()]).unwrap(), vec![".env".to_string()]);
        assert!(restore_from_commit(&p, &first, &[".env".into()], None, false).is_err());
        assert_eq!(read(&p, ".env"), "local secret\n");
        std::fs::remove_file(Path::new(&p).join(".env")).unwrap();
        assert!(restore_conflicts(&p, &[".env".into()]).unwrap().is_empty(), "nothing on disk to lose");
    }

    #[test]
    fn case_only_rename_never_overwrites_another_file() {
        let (_d, p) = repo();
        write(&p, "readme", "lower\n");
        commit_all(&p, "init");
        let upper = Path::new(&p).join("README");
        let case_insensitive = upper.exists();
        if case_insensitive {
            rename_path(&p, "readme", "README").unwrap();
            let names: Vec<String> = std::fs::read_dir(&p).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
            assert!(names.contains(&"README".to_string()), "{:?}", names);
            assert_eq!(read(&p, "README"), "lower\n");
        } else {
            write(&p, "README", "upper\n");
            let e = rename_path(&p, "readme", "README").unwrap_err().to_string();
            assert!(e.contains("already exists"), "{}", e);
            assert_eq!(read(&p, "README"), "upper\n");
            assert_eq!(read(&p, "readme"), "lower\n");
        }
        assert!(!same_file(&Path::new(&p).join("readme"), &Path::new(&p).join("missing")));
    }

    #[test]
    fn create_and_rename_files_show_as_a_rename() {
        let (_d, p) = repo();
        write(&p, "old name.txt", "same content\nline 2\nline 3\n");
        write(&p, "dir/x.txt", "x\n");
        commit_all(&p, "init");
        assert_eq!(create_file(&p, "new/deep/file.md").unwrap(), "new/deep/file.md");
        assert!(create_file(&p, "new/deep/file.md").is_err(), "existing");
        assert!(create_file(&p, "../escape.txt").is_err());
        assert!(create_file(&p, ".git/config").is_err());

        rename_path(&p, "old name.txt", "moved/new name.txt").unwrap();
        rename_path(&p, "dir", "folder").unwrap();
        let status = git(&p, &["status", "--porcelain"]);
        assert!(status.contains("R  \"old name.txt\" -> \"moved/new name.txt\""), "{}", status);
        assert!(status.contains("R  dir/x.txt -> folder/x.txt"), "{}", status);
        assert!(rename_path(&p, "missing.txt", "x.txt").is_err());
        assert!(rename_path(&p, "folder", "folder/inner").is_err());
        assert!(rename_path(&p, "folder/x.txt", "moved/new name.txt").is_err(), "destination exists");
    }

    #[test]
    fn delete_falls_back_to_permanent_only_when_asked() {
        let (_d, p) = repo();
        write(&p, "a.txt", "a");
        write(&p, "dir/b.txt", "b");
        let failing = |_: &Path| -> Result<(), String> { Err("no trash here".into()) };
        let e = delete_path_with(&p, "a.txt", false, &failing).unwrap_err().to_string();
        assert!(e.starts_with(TRASH_UNAVAILABLE), "{}", e);
        assert!(Path::new(&p).join("a.txt").exists(), "nothing deleted when the trash fails");
        let trashed = std::cell::RefCell::new(Vec::new());
        let ok = |t: &Path| -> Result<(), String> {
            trashed.borrow_mut().push(t.to_path_buf());
            Ok(())
        };
        assert!(delete_path_with(&p, "a.txt", false, &ok).unwrap().trashed);
        assert_eq!(trashed.borrow().len(), 1);
        assert!(!delete_path_with(&p, "a.txt", true, &failing).unwrap().trashed);
        assert!(!Path::new(&p).join("a.txt").exists());
        delete_path_with(&p, "dir", true, &failing).unwrap();
        assert!(!Path::new(&p).join("dir").exists());
        assert!(delete_path_with(&p, "missing", true, &failing).is_err());
        assert!(delete_path_with(&p, "../x", true, &failing).is_err());
    }

    #[test]
    fn restore_from_commit_refuses_to_overwrite_unless_forced() {
        let (_d, p) = repo();
        write(&p, "a.txt", "v1\n");
        write(&p, "b.txt", "b1\n");
        commit_all(&p, "one");
        let first = git(&p, &["rev-parse", "HEAD"]).trim().to_string();
        write(&p, "a.txt", "v2\n");
        write(&p, "c.txt", "new\n");
        commit_all(&p, "two");

        restore_from_commit(&p, &first, &["a.txt".into(), "c.txt".into()], None, false).unwrap();
        assert_eq!(read(&p, "a.txt"), "v1\n");
        assert!(!Path::new(&p).join("c.txt").exists(), "absent from the source: removed");
        assert_eq!(git(&p, &["status", "--porcelain"]), "M  a.txt\nD  c.txt\n");

        git(&p, &["reset", "-q", "--hard"]);
        write(&p, "a.txt", "local edit\n");
        assert_eq!(restore_conflicts(&p, &["a.txt".into(), "b.txt".into()]).unwrap(), vec!["a.txt".to_string()]);
        let e = restore_from_commit(&p, &first, &["a.txt".into()], None, false).unwrap_err().to_string();
        assert!(e.contains("a.txt"), "{}", e);
        assert_eq!(read(&p, "a.txt"), "local edit\n");
        restore_from_commit(&p, &format!("{}^", git(&p, &["rev-parse", "HEAD"]).trim()), &["a.txt".into()], None, true).unwrap();
        assert_eq!(read(&p, "a.txt"), "v1\n");
        assert!(restore_from_commit(&p, "HEAD", &["../x".into()], None, true).is_err());
        // A file renamed since: its old path in the commit, written at the current path.
        git(&p, &["mv", "b.txt", "renamed.txt"]);
        write(&p, "renamed.txt", "b2\n");
        commit_all(&p, "rename");
        restore_from_commit(&p, &first, &["renamed.txt".into()], Some(&["b.txt".into()]), true).unwrap();
        assert_eq!(read(&p, "renamed.txt"), "b1\n");
    }
}
