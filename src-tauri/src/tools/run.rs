//! Starting external tools: editors, terminals and the file manager are started and left
//! running; diff and merge tools are watched on a thread and report their exit through a
//! callback (the `external-tool-exit` event), with temporary files removed afterwards.

use git2::Repository;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use super::{editor_launch, from_template, named_tool_path, resolve_program, terminal_launch, Launch, SearchPath, Vars};
use crate::git::engine::validate_workdir_path;
use crate::settings::Settings;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;

/// The repository-relative `rel` as an absolute path with the platform's separators.
pub fn absolute(repo: &str, rel: &str) -> String {
    let sep = if cfg!(windows) { '\\' } else { '/' };
    let rel = if cfg!(windows) { rel.replace('/', "\\") } else { rel.to_string() };
    format!("{}{}{}", repo.trim_end_matches(['/', '\\']), sep, rel)
}

fn command_for(launch: &Launch, cwd: &Path, console: bool) -> Command {
    let program = resolve_program(&launch.program, &SearchPath::from_env());
    let mut cmd = Command::new(&program);
    cmd.args(&launch.args).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let script = program.to_ascii_lowercase().ends_with(".cmd") || program.to_ascii_lowercase().ends_with(".bat");
        if console {
            cmd.creation_flags(CREATE_NEW_CONSOLE);
        } else if script {
            // `code.cmd`, Toolbox scripts: no console window flashing behind the editor.
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
    }
    #[cfg(not(windows))]
    let _ = console;
    cmd
}

/// Starts a program and lets it run; its exit is collected on a thread (no zombie process).
pub fn spawn_detached(launch: &Launch, cwd: &Path, console: bool) -> Result<(), String> {
    let mut child = command_for(launch, cwd, console)
        .spawn()
        .map_err(|e| format!("Cannot start {}: {}", launch.program, e))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn vars_for(repo: &str, file_rel: Option<&str>, line: Option<u32>) -> Result<Vars, String> {
    let file = file_rel
        .map(|r| validate_workdir_path(r).map(|rel| absolute(repo, &rel)).map_err(|e| e.to_string()))
        .transpose()?;
    Ok(Vars { repo: repo.to_string(), file, line, ..Default::default() })
}

/// Opens the repository, or one of its files at `line`, in `editor` (else the configured one).
pub fn open_in_editor(settings: &Settings, repo: &str, file_rel: Option<&str>, line: Option<u32>, editor: Option<&str>) -> Result<(), String> {
    let vars = vars_for(repo, file_rel, line)?;
    let id = editor
        .map(str::to_string)
        .or_else(|| settings.external_editor.clone())
        .filter(|e| !e.is_empty())
        .ok_or("Choose an external editor in Settings › Tools")?;
    let launch = if id == "custom" {
        from_template(&settings.external_editor_command, &vars)?
    } else {
        let tool = super::detect_editors(&SearchPath::from_env())
            .into_iter()
            .find(|t| t.id == id)
            .ok_or_else(|| format!("The editor '{}' was not found on this computer", id))?;
        editor_launch(&id, &tool.program, &vars)
    };
    spawn_detached(&launch, Path::new(repo), false)
}

/// Opens the configured terminal in `dir` (the repository, or a folder of it).
pub fn open_terminal(settings: &Settings, repo: &str, dir_rel: Option<&str>) -> Result<(), String> {
    let dir = match dir_rel {
        Some(r) => absolute(repo, &validate_workdir_path(r).map_err(|e| e.to_string())?),
        None => repo.to_string(),
    };
    let vars = Vars { repo: dir.clone(), ..Default::default() };
    let id = settings.external_terminal.clone().filter(|t| !t.is_empty());
    let (launch, console) = match id.as_deref() {
        Some("custom") => (super::escape_for_windows_terminal(from_template(&settings.external_terminal_command, &vars)?), false),
        Some(id) => {
            let tool = super::detect_terminals(&SearchPath::from_env())
                .into_iter()
                .find(|t| t.id == id)
                .ok_or_else(|| format!("The terminal '{}' was not found on this computer", id))?;
            terminal_launch(id, &tool.program, &vars)
        }
        None => {
            let tool = super::detect_terminals(&SearchPath::from_env())
                .into_iter()
                .next()
                .ok_or("No terminal found: choose one in Settings › Tools")?;
            terminal_launch(&tool.id, &tool.program, &vars)
        }
    };
    spawn_detached(&launch, Path::new(&dir), console)
}

/// Shows `path` selected in the system file manager (its folder on Linux).
pub fn reveal(path: &Path) -> Result<(), String> {
    if path.symlink_metadata().is_err() {
        return Err(format!("Not found: {}", path.display()));
    }
    let mut cmd;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd = Command::new("explorer");
        if path.is_dir() {
            cmd.arg(path);
        } else {
            // Explorer parses `/select,"<path>"` itself: the quotes must not be escaped.
            cmd.raw_arg(format!("/select,\"{}\"", path.display()));
        }
    }
    #[cfg(target_os = "macos")]
    {
        cmd = Command::new("open");
        cmd.arg("-R").arg(path);
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        cmd = Command::new("xdg-open");
        cmd.arg(if path.is_dir() { path } else { path.parent().unwrap_or(path) });
    }
    let mut child = cmd.spawn().map_err(|e| format!("Cannot open the file manager: {}", e))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

// ── Diff and merge tools ─────────────────────────────────────────────────────

/// Which two versions of a file the diff tool compares.
#[derive(Debug, Clone, PartialEq)]
pub enum DiffSource {
    /// Index → working tree.
    Unstaged,
    /// HEAD → index.
    Staged,
    /// First parent → `sha`.
    Commit(String),
}

/// A prepared tool run: the command and the temporary folder to remove once it exits.
pub struct Prepared {
    pub command: Command,
    pub temp: Option<PathBuf>,
    /// `git mergetool` runs on this copy of the index: what it stages is applied to the real
    /// index under the repository lock once it exits (see `adopt_resolution`).
    pub index_copy: Option<PathBuf>,
    /// `conflict_fingerprint` when the tool started: a resolution is only adopted for that conflict.
    pub fingerprint: Option<String>,
    /// Merge: delete the `.orig` backup the tool leaves once the file is resolved (Settings).
    pub delete_backup: bool,
}

const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

fn temp_dir() -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join(format!("gitsu-tool-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create a temporary folder: {}", e))?;
    Ok(dir)
}

/// `<stem>.<LABEL>.<ext>` in `dir`, so tools pick the right syntax and show which side is which.
fn temp_name(dir: &Path, rel: &str, label: &str) -> PathBuf {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    let file = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => format!("{}.{}.{}", stem, label, ext),
        _ => format!("{}.{}", name, label),
    };
    dir.join(file)
}

fn write_temp(path: &Path, content: &[u8]) -> Result<String, String> {
    std::fs::write(path, content).map_err(|e| format!("Cannot write {}: {}", path.display(), e))?;
    Ok(path.to_string_lossy().into_owned())
}

fn blob_at(repo: &Repository, tree: Option<&git2::Tree<'_>>, rel: &str) -> Vec<u8> {
    tree.and_then(|t| t.get_path(Path::new(rel)).ok())
        .and_then(|e| repo.find_blob(e.id()).ok())
        .map(|b| b.content().to_vec())
        .unwrap_or_default()
}

fn index_blob(repo: &Repository, rel: &str, stage: i32) -> Option<Vec<u8>> {
    let index = repo.index().ok()?;
    let entry = index.get_path(Path::new(rel), stage)?;
    repo.find_blob(entry.id).ok().map(|b| b.content().to_vec())
}

fn git_tool_command(repo_path: &str, tool: &str, subcommand: &str, search: &SearchPath) -> Command {
    let mut cmd = crate::util::git_command_in(repo_path, &[]);
    let named = tool != "git-config";
    if named {
        if let Some(path) = named_tool_path(tool, search) {
            cmd.arg("-c").arg(format!("{}.{}.path={}", subcommand, tool, path.to_string_lossy()));
        }
    }
    cmd.arg(subcommand).arg("--no-prompt");
    if named {
        cmd.arg(format!("--tool={}", tool));
    }
    cmd
}

/// The diff tool run for `rel`: Git's `difftool` with the chosen (or configured) tool, or the
/// custom command with `$LOCAL` / `$REMOTE` written to temporary files.
pub fn prepare_diff(settings: &Settings, repo_path: &str, rel: &str, source: &DiffSource) -> Result<Prepared, String> {
    let rel = validate_workdir_path(rel).map_err(|e| e.to_string())?;
    let tool = settings.diff_tool.clone().filter(|t| !t.is_empty()).ok_or("Choose a diff tool in Settings › Tools")?;
    if tool != "custom" {
        refuse_git_tool_in_wsl(repo_path, "diff")?;
    }
    let repo = Repository::open(repo_path).map_err(|e| e.message().to_string())?;
    let in_index = repo.index().ok().is_some_and(|i| i.get_path(Path::new(&rel), 0).is_some());
    if *source == DiffSource::Unstaged && !in_index {
        return Err(format!("'{}' is untracked: there is no other version to compare it with", rel));
    }
    let resolve_sha = |sha: &str| -> Result<(Option<git2::Commit<'_>>, git2::Commit<'_>), String> {
        let commit = crate::git::engine::resolve_commit(&repo, sha).map_err(|e| e.to_string())?;
        Ok((commit.parent(0).ok(), commit))
    };
    if tool != "custom" {
        let search = SearchPath::from_env();
        let mut cmd = git_tool_command(repo_path, &tool, "difftool", &search);
        match source {
            DiffSource::Unstaged => {}
            DiffSource::Staged => {
                cmd.arg("--cached");
            }
            DiffSource::Commit(sha) => {
                let (parent, commit) = resolve_sha(sha)?;
                cmd.arg(parent.map(|p| p.id().to_string()).unwrap_or_else(|| EMPTY_TREE.to_string()));
                cmd.arg(commit.id().to_string());
            }
        }
        cmd.arg("--").arg(&rel);
        return Ok(Prepared { command: cmd, temp: None, index_copy: None, fingerprint: None, delete_backup: false });
    }
    let dir = temp_dir()?;
    let head = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
    let file = absolute(repo_path, &rel);
    let (local, remote) = match source {
        DiffSource::Unstaged => {
            let local = write_temp(&temp_name(&dir, &rel, "INDEX"), &index_blob(&repo, &rel, 0).unwrap_or_default())?;
            let remote = if Path::new(&file).is_file() { file.clone() } else { write_temp(&temp_name(&dir, &rel, "DELETED"), b"")? };
            (local, remote)
        }
        DiffSource::Staged => (
            write_temp(&temp_name(&dir, &rel, "HEAD"), &blob_at(&repo, head.as_ref(), &rel))?,
            write_temp(&temp_name(&dir, &rel, "INDEX"), &index_blob(&repo, &rel, 0).unwrap_or_default())?,
        ),
        DiffSource::Commit(sha) => {
            let (parent, commit) = resolve_sha(sha)?;
            let parent_tree = parent.and_then(|p| p.tree().ok());
            let short = &commit.id().to_string()[..7];
            (
                write_temp(&temp_name(&dir, &rel, "BEFORE"), &blob_at(&repo, parent_tree.as_ref(), &rel))?,
                write_temp(&temp_name(&dir, &rel, short), &blob_at(&repo, commit.tree().ok().as_ref(), &rel))?,
            )
        }
    };
    let vars = Vars {
        repo: repo_path.to_string(),
        file: Some(file.clone()),
        local: Some(local),
        remote: Some(remote),
        merged: Some(file),
        ..Default::default()
    };
    let launch = from_template(&settings.diff_tool_command, &vars)?;
    let mut command = command_for(&launch, Path::new(repo_path), false);
    command.stdout(Stdio::null()).stderr(Stdio::piped());
    Ok(Prepared { command, temp: Some(dir), index_copy: None, fingerprint: None, delete_backup: false })
}

/// The merge tool run for conflicted `rel`: Git's `mergetool` (which stages the file when the
/// tool reports success), or the custom command with the base, ours and theirs versions written
/// to temporary files and `$MERGED` the working file.
pub fn prepare_merge(settings: &Settings, repo_path: &str, rel: &str) -> Result<Prepared, String> {
    let rel = validate_workdir_path(rel).map_err(|e| e.to_string())?;
    let tool = settings.merge_tool.clone().filter(|t| !t.is_empty()).ok_or("Choose a merge tool in Settings › Tools")?;
    if tool != "custom" {
        refuse_git_tool_in_wsl(repo_path, "merge")?;
    }
    let repo = Repository::open(repo_path).map_err(|e| e.message().to_string())?;
    if !is_conflicted(&repo, &rel) {
        return Err(format!("'{}' is not conflicted", rel));
    }
    if tool != "custom" {
        // The tool may stay open for minutes: Git stages into a copy of the index, so the
        // repository stays usable (and an abort meanwhile is not undone by a late `git add`).
        let dir = temp_dir()?;
        let index_copy = dir.join("index");
        std::fs::copy(repo.path().join("index"), &index_copy).map_err(|e| format!("Cannot copy the index: {}", e))?;
        let mut cmd = git_tool_command(repo_path, &tool, "mergetool", &SearchPath::from_env());
        cmd.env("GIT_INDEX_FILE", &index_copy);
        cmd.arg("--").arg(&rel);
        let fingerprint = Some(conflict_fingerprint(&repo, &rel));
        return Ok(Prepared { command: cmd, temp: Some(dir), index_copy: Some(index_copy), fingerprint, delete_backup: settings.delete_orig_after_merge });
    }
    let (dir, vars) = materialize_merge(&repo, repo_path, &rel)?;
    let launch = from_template(&settings.merge_tool_command, &vars)?;
    let mut command = command_for(&launch, Path::new(repo_path), false);
    command.stdout(Stdio::null()).stderr(Stdio::piped());
    Ok(Prepared { command, temp: Some(dir), index_copy: None, fingerprint: None, delete_backup: settings.delete_orig_after_merge })
}

/// Git inside WSL would get Windows tool paths and run Linux tools without a display.
fn refuse_git_tool_in_wsl(repo_path: &str, kind: &str) -> Result<(), String> {
    if crate::wsl::is_wsl_path(repo_path) {
        return Err(format!(
            "Git's {} tools are not supported for repositories inside WSL: choose \"Custom command\" in Settings › Tools",
            kind
        ));
    }
    Ok(())
}

/// Identifies the conflict of `rel`: its base / ours / theirs blobs and the operation's heads.
/// An abort followed by another merge, or the next rebase step, gives another fingerprint.
pub fn conflict_fingerprint(repo: &Repository, rel: &str) -> String {
    let index = repo.index().ok();
    let stage = |n: i32| {
        index
            .as_ref()
            .and_then(|i| i.get_path(Path::new(rel), n))
            .map(|e| e.id.to_string())
            .unwrap_or_default()
    };
    let head = |name: &str| std::fs::read_to_string(repo.path().join(name)).unwrap_or_default().trim().to_string();
    let heads = ["MERGE_HEAD", "REBASE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge/stopped-sha", "rebase-apply/next"]
        .map(head)
        .join(",");
    format!("{}:{}:{}|{}", stage(1), stage(2), stage(3), heads)
}

/// After `git mergetool` ran on `index_copy`: when it staged `rel` there and the real index
/// still has the very conflict the tool was started on (`fingerprint`), the working file is
/// staged in the real index. Returns whether it was. Run under the repository lock.
pub fn adopt_resolution(repo_path: &str, rel: &str, index_copy: &Path, fingerprint: &str) -> Result<bool, String> {
    let copy = git2::Index::open(index_copy).map_err(|e| e.message().to_string())?;
    let staged_in_copy = copy.get_path(Path::new(rel), 0).is_some()
        || (copy.get_path(Path::new(rel), 2).is_none() && copy.get_path(Path::new(rel), 3).is_none() && copy.get_path(Path::new(rel), 1).is_none());
    if !staged_in_copy {
        return Ok(false);
    }
    let repo = Repository::open(repo_path).map_err(|e| e.message().to_string())?;
    if !is_conflicted(&repo, rel) || conflict_fingerprint(&repo, rel) != fingerprint {
        return Ok(false);
    }
    crate::git::engine::GitEngine::mark_resolved(repo_path, rel).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Writes the base (stage 1), ours (2) and theirs (3) versions of `rel` to a temporary folder;
/// a missing side is an empty file. `$MERGED` is the working file.
pub fn materialize_merge(repo: &Repository, repo_path: &str, rel: &str) -> Result<(PathBuf, Vars), String> {
    let dir = temp_dir()?;
    let side = |stage: i32, label: &str| write_temp(&temp_name(&dir, rel, label), &index_blob(repo, rel, stage).unwrap_or_default());
    let vars = Vars {
        repo: repo_path.to_string(),
        file: Some(absolute(repo_path, rel)),
        base: Some(side(1, "BASE")?),
        local: Some(side(2, "LOCAL")?),
        remote: Some(side(3, "REMOTE")?),
        merged: Some(absolute(repo_path, rel)),
        line: None,
    };
    Ok((dir, vars))
}

fn is_conflicted(repo: &Repository, rel: &str) -> bool {
    crate::git::engine::conflicted_paths(repo).is_ok_and(|c| c.iter().any(|p| p == rel))
}

/// How a diff or merge tool run ended.
#[derive(Debug, Clone, Serialize)]
pub struct ToolExit {
    pub id: String,
    /// "diff" or "merge".
    pub kind: String,
    pub path: String,
    pub success: bool,
    pub error: Option<String>,
    /// Merge: the file is still conflicted in the index.
    pub conflicted: bool,
    /// Merge: the working file still has conflict markers.
    pub markers: bool,
}

/// After a merge tool: (still conflicted in the index, conflict markers left in the file).
pub fn merge_state(repo_path: &str, rel: &str) -> (bool, bool) {
    let conflicted = Repository::open(repo_path).is_ok_and(|r| is_conflicted(&r, rel));
    let markers = std::fs::read(absolute(repo_path, rel))
        .map(|b| super::has_conflict_markers(&String::from_utf8_lossy(&b)))
        .unwrap_or(false);
    (conflicted, markers)
}

/// `mergetool.keepBackup` set to true in the Git config: the user asked Git to keep the backups.
fn keep_backup_configured(repo_path: &str) -> bool {
    Repository::open(repo_path).and_then(|r| r.config()).and_then(|c| c.get_bool("mergetool.keepBackup")).unwrap_or(false)
}

/// The `.orig` backup is deleted only when the setting is on, this run created it, Git was not
/// told to keep backups, and the tool succeeded with the file fully resolved.
fn should_remove_backup(setting: bool, existed_before: bool, keep_configured: bool, success: bool, conflicted: bool, markers: bool) -> bool {
    setting && !existed_before && !keep_configured && success && !conflicted && !markers
}

/// Deletes `<rel>.orig`, the backup `git mergetool` and some tools leave next to a resolved file.
/// A file Git tracks under that name is the user's own and stays.
pub fn remove_merge_backup(repo_path: &str, rel: &str) -> bool {
    let backup = format!("{}.orig", rel);
    let Ok(repo) = Repository::open(repo_path) else { return false };
    let tracked = repo.index().ok().is_some_and(|i| i.get_path(Path::new(&backup), 0).is_some())
        || repo.head().ok().and_then(|h| h.peel_to_tree().ok()).is_some_and(|t| t.get_path(Path::new(&backup)).is_ok());
    if tracked {
        return false;
    }
    let path = absolute(repo_path, &backup);
    std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_file()) && std::fs::remove_file(path).is_ok()
}

/// Starts the prepared tool and returns at once; `done` gets the outcome when it exits.
pub fn start(
    mut prepared: Prepared,
    kind: &'static str,
    repo_path: String,
    rel: String,
    done: Box<dyn Fn(ToolExit) + Send>,
) -> Result<String, String> {
    let id = uuid::Uuid::new_v4().simple().to_string();
    prepared.command.stdin(Stdio::null());
    // Only a backup created by this run is ours to delete: one that was already there is the user's.
    let backup_existed = std::fs::symlink_metadata(absolute(&repo_path, &format!("{}.orig", rel))).is_ok();
    let keep_configured = keep_backup_configured(&repo_path);
    let child = prepared.command.spawn().map_err(|e| format!("Cannot start the {} tool: {}", kind, e))?;
    let run_id = id.clone();
    std::thread::spawn(move || {
        let output = child.wait_with_output();
        let mut adopt_error = None;
        if let (Some(copy), Some(fingerprint)) = (&prepared.index_copy, &prepared.fingerprint) {
            let lock = crate::commands::write_lock(&repo_path);
            if let Err(e) = lock.run(|| adopt_resolution(&repo_path, &rel, copy, fingerprint)) {
                adopt_error = Some(format!("Could not stage the merged file: {}", e));
            }
        }
        if let Some(dir) = &prepared.temp {
            let _ = std::fs::remove_dir_all(dir);
        }
        let (success, error) = match output {
            Ok(o) if o.status.success() => (true, None),
            Ok(o) => {
                let text = String::from_utf8_lossy(&o.stderr).trim().to_string();
                (false, Some(if text.is_empty() { format!("The {} tool exited with {}", kind, o.status) } else { crate::util::truncate_str(&text, 2000).to_string() }))
            }
            Err(e) => (false, Some(e.to_string())),
        };
        let (success, error) = match adopt_error {
            Some(e) => (false, Some(e)),
            None => (success, error),
        };
        let (conflicted, markers) = if kind == "merge" { merge_state(&repo_path, &rel) } else { (false, false) };
        if kind == "merge" && should_remove_backup(prepared.delete_backup, backup_existed, keep_configured, success, conflicted, markers) {
            remove_merge_backup(&repo_path, &rel);
        }
        done(ToolExit { id: run_id, kind: kind.to_string(), path: rel, success, error, conflicted, markers });
    });
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(dir: &str, args: &[&str]) {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success() || args[0] == "merge", "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
    }

    fn conflicted_repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().into_owned();
        git(&p, &["init", "-q", "-b", "main"]);
        git(&p, &["config", "user.name", "T"]);
        git(&p, &["config", "user.email", "t@example.com"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        std::fs::write(dir.path().join("f.txt"), "base\n").unwrap();
        git(&p, &["add", "."]);
        git(&p, &["commit", "-q", "-m", "base"]);
        git(&p, &["checkout", "-q", "-b", "topic"]);
        std::fs::write(dir.path().join("f.txt"), "theirs\n").unwrap();
        git(&p, &["commit", "-q", "-am", "theirs"]);
        git(&p, &["checkout", "-q", "main"]);
        std::fs::write(dir.path().join("f.txt"), "ours\n").unwrap();
        git(&p, &["commit", "-q", "-am", "ours"]);
        git(&p, &["merge", "-q", "topic"]);
        (dir, p)
    }

    #[test]
    fn the_orig_backup_of_a_resolved_file_is_deleted_unless_git_tracks_it() {
        let (_d, p) = conflicted_repo();
        let backup = Path::new(&p).join("f.txt.orig");
        std::fs::write(&backup, "backup").unwrap();
        assert!(remove_merge_backup(&p, "f.txt"));
        assert!(!backup.exists());
        assert!(!remove_merge_backup(&p, "f.txt"), "nothing left to delete");

        std::fs::write(&backup, "the user's own file").unwrap();
        git(&p, &["add", "f.txt.orig"]);
        assert!(!remove_merge_backup(&p, "f.txt"));
        assert!(backup.exists(), "a tracked file with that name stays");
    }

    #[test]
    fn the_backup_is_deleted_only_after_a_clean_successful_run() {
        // (setting, existed before, keepBackup, success, conflicted, markers)
        assert!(should_remove_backup(true, false, false, true, false, false));
        assert!(!should_remove_backup(false, false, false, true, false, false), "setting off");
        assert!(!should_remove_backup(true, true, false, true, false, false), "the user's own file");
        assert!(!should_remove_backup(true, false, true, true, false, false), "mergetool.keepBackup=true");
        assert!(!should_remove_backup(true, false, false, false, false, false), "the tool failed or was closed");
        assert!(!should_remove_backup(true, false, false, true, true, false), "still conflicted");
        assert!(!should_remove_backup(true, false, false, true, false, true), "conflict markers left");
    }

    #[test]
    fn an_explicit_keep_backup_setting_is_detected() {
        let (_d, p) = conflicted_repo();
        assert!(!keep_backup_configured(&p), "unset: Gitsu's setting decides");
        git(&p, &["config", "mergetool.keepBackup", "true"]);
        assert!(keep_backup_configured(&p));
        git(&p, &["config", "mergetool.keepBackup", "false"]);
        assert!(!keep_backup_configured(&p));
    }

    #[test]
    fn the_backup_cleanup_follows_the_setting() {
        let (_d, p) = conflicted_repo();
        let custom = |on: bool| Settings {
            merge_tool: Some("custom".into()),
            merge_tool_command: "git --no-pager status".into(),
            delete_orig_after_merge: on,
            ..Settings::default()
        };
        assert!(prepare_merge(&custom(true), &p, "f.txt").unwrap().delete_backup);
        assert!(!prepare_merge(&custom(false), &p, "f.txt").unwrap().delete_backup);
        assert!(Settings::default().delete_orig_after_merge, "on by default");
    }

    #[test]
    fn absolute_paths_use_the_platform_separator() {
        if cfg!(windows) {
            assert_eq!(absolute(r"C:\r\", "a/b.txt"), r"C:\r\a\b.txt");
        } else {
            assert_eq!(absolute("/r/", "a/b.txt"), "/r/a/b.txt");
        }
    }

    #[test]
    fn temp_names_keep_the_extension() {
        let d = Path::new("t");
        assert_eq!(temp_name(d, "src/app.ts", "LOCAL"), d.join("app.LOCAL.ts"));
        assert_eq!(temp_name(d, "Makefile", "BASE"), d.join("Makefile.BASE"));
        assert_eq!(temp_name(d, ".env", "REMOTE"), d.join(".env.REMOTE"));
    }

    #[test]
    fn merge_sides_are_written_to_temporary_files() {
        let (_d, p) = conflicted_repo();
        let repo = Repository::open(&p).unwrap();
        let (dir, vars) = materialize_merge(&repo, &p, "f.txt").unwrap();
        let read = |s: &Option<String>| std::fs::read_to_string(s.as_ref().unwrap()).unwrap();
        assert_eq!((read(&vars.base).as_str(), read(&vars.local).as_str(), read(&vars.remote).as_str()), ("base\n", "ours\n", "theirs\n"));
        assert_eq!(vars.merged.as_deref(), Some(absolute(&p, "f.txt").as_str()));
        assert!(vars.local.as_ref().unwrap().ends_with("f.LOCAL.txt"));
        std::fs::remove_dir_all(dir).unwrap();
        let (conflicted, markers) = merge_state(&p, "f.txt");
        assert!(conflicted && markers);
        std::fs::write(Path::new(&p).join("f.txt"), "merged by hand\n").unwrap();
        assert_eq!(merge_state(&p, "f.txt"), (true, false), "markers gone: the UI offers Mark resolved");
    }

    #[test]
    fn custom_merge_tool_runs_without_a_shell_and_reports_its_exit() {
        let (_d, p) = conflicted_repo();
        // The "tool" copies LOCAL over MERGED: git itself, so the test needs no other program.
        let settings = Settings {
            merge_tool: Some("custom".into()),
            merge_tool_command: r#"git --no-pager -c core.quotepath=off hash-object "$LOCAL""#.into(),
            ..Settings::default()
        };
        let prepared = prepare_merge(&settings, &p, "f.txt").unwrap();
        let temp = prepared.temp.clone().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        start(prepared, "merge", p.clone(), "f.txt".into(), Box::new(move |exit| { let _ = tx.send(exit); })).unwrap();
        let exit = rx.recv_timeout(std::time::Duration::from_secs(30)).unwrap();
        assert!(exit.success, "{:?}", exit.error);
        assert!(exit.conflicted && exit.markers);
        assert!(!temp.exists(), "temporary files removed");
        assert!(prepare_merge(&Settings { merge_tool: None, ..Settings::default() }, &p, "f.txt").is_err());
        assert!(prepare_merge(&settings, &p, "missing.txt").is_err());
    }

    #[test]
    fn git_mergetool_stages_into_a_copy_then_the_real_index_under_the_lock() {
        let (_d, p) = conflicted_repo();
        // A Git merge tool defined in the repository config: copies REMOTE over MERGED.
        git(&p, &["config", "mergetool.fake.cmd", "cp \"$REMOTE\" \"$MERGED\""]);
        git(&p, &["config", "mergetool.fake.trustExitCode", "true"]);
        let settings = Settings { merge_tool: Some("fake".into()), ..Settings::default() };
        let prepared = prepare_merge(&settings, &p, "f.txt").unwrap();
        let copy = prepared.index_copy.clone().unwrap();
        let envs: Vec<_> = prepared.command.get_envs().map(|(k, _)| k.to_string_lossy().into_owned()).collect();
        assert!(envs.contains(&"GIT_INDEX_FILE".to_string()));
        let (tx, rx) = std::sync::mpsc::channel();
        start(prepared, "merge", p.clone(), "f.txt".into(), Box::new(move |exit| { let _ = tx.send(exit); })).unwrap();
        let exit = rx.recv_timeout(std::time::Duration::from_secs(60)).unwrap();
        assert!(exit.success, "{:?}", exit.error);
        assert!(!exit.conflicted, "staged in the real index after the tool exited");
        assert_eq!(std::fs::read_to_string(Path::new(&p).join("f.txt")).unwrap(), "theirs\n");
        assert!(!copy.exists(), "index copy removed with the temporary folder");
    }

    #[test]
    fn a_resolution_is_not_adopted_after_the_merge_was_aborted() {
        let (_d, p) = conflicted_repo();
        let repo = Repository::open(&p).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let copy = dir.path().join("index");
        std::fs::copy(repo.path().join("index"), &copy).unwrap();
        let mut idx = git2::Index::open(&copy).unwrap();
        std::fs::write(Path::new(&p).join("f.txt"), "resolved\n").unwrap();
        let id = repo.blob(b"resolved\n").unwrap();
        idx.remove_path(Path::new("f.txt")).unwrap();
        idx.add(&crate::git::engine::index_entry("f.txt", 0o100644, id, 9)).unwrap();
        idx.write().unwrap();
        // Unresolved in the copy: nothing to adopt.
        let untouched = tempfile::tempdir().unwrap();
        let unresolved = untouched.path().join("index");
        std::fs::copy(repo.path().join("index"), &unresolved).unwrap();
        let launched = conflict_fingerprint(&repo, "f.txt");
        assert!(!adopt_resolution(&p, "f.txt", &unresolved, &launched).unwrap());
        git(&p, &["merge", "--abort"]);
        assert!(!adopt_resolution(&p, "f.txt", &copy, &launched).unwrap(), "aborted meanwhile");
        let status = Command::new("git").args(["status", "--porcelain"]).current_dir(&p).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&status.stdout), "");

        // Abort, then another merge conflicting on the same file: the old resolution is not adopted.
        git(&p, &["checkout", "-q", "-b", "topic2", "main~1"]);
        std::fs::write(Path::new(&p).join("f.txt"), "theirs 2\n").unwrap();
        git(&p, &["commit", "-q", "-am", "theirs 2"]);
        git(&p, &["checkout", "-q", "main"]);
        git(&p, &["merge", "-q", "topic2"]);
        assert!(is_conflicted(&Repository::open(&p).unwrap(), "f.txt"));
        assert!(!adopt_resolution(&p, "f.txt", &copy, &launched).unwrap(), "a different conflict now");
        assert!(is_conflicted(&Repository::open(&p).unwrap(), "f.txt"), "still for the user to resolve");
        // The conflict the tool was started on is adopted.
        let now = conflict_fingerprint(&Repository::open(&p).unwrap(), "f.txt");
        assert!(adopt_resolution(&p, "f.txt", &copy, &now).unwrap());
    }

    #[cfg(windows)]
    #[test]
    fn git_tools_are_refused_for_wsl_repositories() {
        let wsl = r"\\wsl$\Ubuntu\home\me\repo";
        let merge = Settings { merge_tool: Some("meld".into()), ..Settings::default() };
        let e = prepare_merge(&merge, wsl, "f.txt").err().unwrap();
        assert!(e.contains("WSL"), "{}", e);
        let diff = Settings { diff_tool: Some("git-config".into()), ..Settings::default() };
        let e = prepare_diff(&diff, wsl, "f.txt", &DiffSource::Unstaged).err().unwrap();
        assert!(e.contains("WSL"), "{}", e);
    }

    #[test]
    fn diff_tool_through_git_uses_the_tool_name_and_side() {
        let (_d, p) = conflicted_repo();
        git(&p, &["merge", "--abort"]);
        let settings = Settings { diff_tool: Some("meld".into()), ..Settings::default() };
        let prepared = prepare_diff(&settings, &p, "f.txt", &DiffSource::Staged).unwrap();
        let args: Vec<String> = prepared.command.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        let tail: Vec<&str> = args.iter().map(String::as_str).skip_while(|a| *a != "difftool").collect();
        assert_eq!(tail, vec!["difftool", "--no-prompt", "--tool=meld", "--cached", "--", "f.txt"]);
        let git_config = Settings { diff_tool: Some("git-config".into()), ..Settings::default() };
        let prepared = prepare_diff(&git_config, &p, "f.txt", &DiffSource::Commit("HEAD".into())).unwrap();
        let args: Vec<String> = prepared.command.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert!(!args.iter().any(|a| a.starts_with("--tool")));
        assert_eq!(args.iter().rev().take(2).cloned().collect::<Vec<_>>(), vec!["f.txt", "--"]);
        std::fs::write(Path::new(&p).join("new.txt"), "x").unwrap();
        assert!(prepare_diff(&settings, &p, "new.txt", &DiffSource::Unstaged).is_err(), "untracked");
        assert!(prepare_diff(&Settings::default(), &p, "f.txt", &DiffSource::Unstaged).is_err(), "no tool chosen");
    }

    #[test]
    fn custom_diff_tool_gets_both_versions() {
        let (_d, p) = conflicted_repo();
        git(&p, &["merge", "--abort"]);
        std::fs::write(Path::new(&p).join("f.txt"), "edited\n").unwrap();
        let settings = Settings { diff_tool: Some("custom".into()), diff_tool_command: "difftool-x $LOCAL $REMOTE".into(), ..Settings::default() };
        let prepared = prepare_diff(&settings, &p, "f.txt", &DiffSource::Unstaged).unwrap();
        let args: Vec<String> = prepared.command.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(std::fs::read_to_string(&args[0]).unwrap(), "ours\n");
        assert_eq!(args[1], absolute(&p, "f.txt"));
        std::fs::remove_dir_all(prepared.temp.unwrap()).unwrap();
    }
}
