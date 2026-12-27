pub mod agents;
pub mod ai;
pub mod hosting;
pub mod library;
pub mod lifecycle;
pub mod refs;
pub mod repo;
pub mod repo_settings;
pub mod notifications;
pub mod signing;
pub mod support;
pub mod updates;
pub mod repo_tools;

use crate::git::prompt::with_prompter;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

/// Serializes the writers of one repository and records when the last write finished, so
/// the file watcher can tell a Gitsu operation's own changes from external ones.
#[derive(Default)]
pub struct RepoLock {
    mutex: Mutex<()>,
    last_write: Mutex<(u64, Option<std::time::Instant>)>,
}

impl RepoLock {
    /// Runs `f` as the only writer, then records the write (before releasing the lock).
    pub fn run<T>(&self, f: impl FnOnce() -> T) -> T {
        let _guard = crate::util::lock(&self.mutex);
        let result = f();
        let mut last = crate::util::lock(&self.last_write);
        last.0 += 1;
        last.1 = Some(std::time::Instant::now());
        result
    }

    /// An operation is running.
    pub fn is_busy(&self) -> bool {
        matches!(self.mutex.try_lock(), Err(std::sync::TryLockError::WouldBlock))
    }

    /// Number of writes so far and when the last one finished.
    pub fn last_write(&self) -> (u64, Option<std::time::Instant>) {
        *crate::util::lock(&self.last_write)
    }
}

/// A repository's write lock, with the repository for the activity log.
pub struct WriteLock {
    path: String,
    lock: Arc<RepoLock>,
}

impl std::ops::Deref for WriteLock {
    type Target = RepoLock;

    fn deref(&self) -> &RepoLock {
        &self.lock
    }
}

/// One lock per repository (by normalized path): commands run concurrently on the
/// blocking pool, and two writers of the same index or refs (e.g. two quick Stage clicks)
/// would otherwise overwrite each other's result.
pub(crate) fn write_lock(repo_path: &str) -> WriteLock {
    let lock = crate::util::lock(repo_locks())
        .entry(crate::repo_manager::path_key(repo_path))
        .or_default()
        .clone();
    WriteLock { path: repo_path.to_string(), lock }
}

fn repo_locks() -> &'static Mutex<HashMap<String, Arc<RepoLock>>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<RepoLock>>>> = OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Some repository-modifying operation (push, rebase, merge…) is running.
pub(crate) fn any_repo_busy() -> bool {
    crate::util::lock(repo_locks()).values().any(|l| l.is_busy())
}

/// `blocking` for commands that modify the repository: serialized per repository, and
/// recorded in the activity log (named after the command, with its duration and error).
pub async fn blocking_write<T, F>(lock: WriteLock, f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    let name = crate::activity::operation_name(std::any::type_name::<F>());
    blocking(move || {
        lock.run(|| {
            let entry = crate::activity::start(&lock.path, "operation", &name, String::new());
            let result = f();
            match &result {
                Ok(_) => entry.finish(true, None, ""),
                Err(e) => entry.finish(false, None, e),
            }
            result
        })
    })
    .await
}

/// Prompter for operations the user started; background ones (auto-fetch) never prompt.
pub(crate) fn prompter_for(interactive: Option<bool>) -> Option<std::sync::Arc<dyn crate::git::prompt::Prompter>> {
    if interactive.unwrap_or(false) {
        crate::git::prompt::broker()
    } else {
        None
    }
}

/// The UI's answer to a `credential-request` event; `answer: null` cancels. Unknown or
/// expired ids are ignored. Never takes the repository lock, which the waiting operation holds.
#[tauri::command]
pub async fn cmd_answer_credential_request(id: String, answer: Option<crate::git::prompt::PromptAnswer>) -> Result<(), String> {
    crate::git::prompt::answer(&id, answer);
    Ok(())
}

#[tauri::command]
pub async fn cmd_get_activity_log() -> Result<Vec<crate::activity::ActivityEntry>, String> {
    Ok(crate::activity::entries())
}

#[tauri::command]
pub async fn cmd_clear_activity_log() -> Result<(), String> {
    crate::activity::clear();
    Ok(())
}

// ── Terminal ──────────────────────────────────────────────────────────────────

/// A started terminal: its id and how its shell quotes text.
#[derive(serde::Serialize)]
pub struct TerminalStarted {
    pub id: String,
    pub shell_kind: crate::terminal::shell::ShellKind,
}

/// The shell for new terminals: the user's setting, else the platform default.
fn terminal_shell() -> String {
    crate::settings_manager::SettingsManager::load()
        .ok()
        .and_then(|s| s.terminal_shell)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(crate::terminal::default_shell)
}

/// `cwd` (optional) must be the repository or one of its worktrees.
fn terminal_cwd(repo_path: &str, cwd: Option<&str>) -> Result<String, String> {
    let needs_list = cwd
        .map(str::trim)
        .is_some_and(|c| !c.is_empty() && crate::repo_manager::path_key(c) != crate::repo_manager::path_key(repo_path));
    let worktrees: Vec<String> = if needs_list {
        crate::git::worktrees::WorktreeEngine::list_worktrees(repo_path)?.into_iter().map(|w| w.path).collect()
    } else {
        Vec::new()
    };
    crate::terminal::resolve_cwd(repo_path, cwd, &worktrees)
}

#[tauri::command]
pub async fn cmd_create_terminal(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    session_id: Option<String>,
    cwd: Option<String>,
    startup: Option<crate::terminal::shell::TerminalStartup>,
) -> Result<TerminalStarted, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let manager = state.terminal_manager.clone();
    // Spawning a shell (and reading settings) is blocking work.
    blocking(move || {
        let cwd = terminal_cwd(&repo_path, cwd.as_deref())?;
        let shell = terminal_shell();
        let shell_kind = crate::terminal::shell::ShellKind::of(&shell);
        let input = startup.map(|s| crate::terminal::shell::startup_input(shell_kind, &s)).transpose()?;
        let id = manager.create_session(session_id, cwd, shell, input, app)?;
        Ok(TerminalStarted { id, shell_kind })
    })
    .await
}

/// Opens the platform's terminal application in the repository (or one of its worktrees).
#[tauri::command]
pub async fn cmd_open_external_terminal(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    cwd: Option<String>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let cwd = terminal_cwd(&repo_path, cwd.as_deref())?;
        crate::terminal::external::open(&cwd, &terminal_shell())
    })
    .await
}

#[tauri::command]
pub async fn cmd_terminal_input(
    state: tauri::State<'_, crate::AppState>,
    session_id: String,
    input: String,
) -> Result<(), String> {
    state.terminal_manager.write(&session_id, &input)
}

#[tauri::command]
pub async fn cmd_terminal_resize(
    state: tauri::State<'_, crate::AppState>,
    session_id: String,
    rows: u16,
    cols: u16,
) -> Result<(), String> {
    state.terminal_manager.resize(&session_id, rows, cols)
}

#[tauri::command]
pub async fn cmd_close_terminal(
    state: tauri::State<'_, crate::AppState>,
    session_id: String,
) -> Result<(), String> {
    state.terminal_manager.close(&session_id)
}

// ── Worktrees ─────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_list_worktrees(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<Vec<crate::git::worktrees::WorktreeInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::worktrees::WorktreeEngine::list_worktrees(&repo_path)).await
}

#[tauri::command]
pub async fn cmd_add_worktree(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    branch: String,
    new_branch: bool,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        if new_branch {
            crate::git::worktrees::WorktreeEngine::add_worktree_new_branch(&repo_path, &path, &branch)
        } else {
            crate::git::worktrees::WorktreeEngine::add_worktree(&repo_path, &path, &branch)
        }
    })
    .await
}

#[tauri::command]
pub async fn cmd_prune_worktrees(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::worktrees::WorktreeEngine::prune_worktrees(&repo_path)).await
}

// ── Submodules ────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_list_submodules(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<Vec<crate::git::submodules::SubmoduleInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::submodules::SubmoduleEngine::list_submodules(&repo_path)).await
}

#[tauri::command]
pub async fn cmd_update_submodules(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: Option<String>,
    recursive: bool,
    init: bool,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::submodules::SubmoduleEngine::update_submodules(&repo_path, path.as_deref(), recursive, init)).await
}

#[tauri::command]
pub async fn cmd_sync_submodules(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    recursive: bool,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::submodules::SubmoduleEngine::sync_submodules(&repo_path, recursive)).await
}
pub use agents::*;
pub use hosting::*;
pub use library::*;
pub use support::*;
pub use ai::*;
pub use lifecycle::*;
pub use refs::*;
pub use repo::*;
pub use repo_settings::*;
pub use self::signing::*;
pub use notifications::*;
pub use updates::*;
pub use repo_tools::*;

use crate::error::user_error;

pub mod settings;
pub mod files;
pub mod graph;
pub mod tools;
pub mod workfiles;
pub use files::*;
pub use tools::*;
pub use workfiles::*;
pub use graph::*;
pub use settings::*;

use crate::git::{GitEngine, *};
use crate::workspace::{WorkspaceEngine, Workspace};
use crate::ai::{
    cache as ai_cache,
    client::AIClient,
    config::{AIProvider, AIConfigFile, load_config, save_config, store_key, get_key, resolve_key},
    prompts::changelog_prompt,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
pub struct AISettingsInfo {
    pub provider: String,
    pub model: String,
    pub base_url: Option<String>,
    pub template: String,
    pub has_key: bool,
    #[serde(default)]
    pub api_version: Option<String>,
}

const DEFAULT_MAX_COMMITS: usize = 10_000;

#[tauri::command]
pub async fn cmd_list_commits(state: tauri::State<'_, crate::AppState>, repo_id: String, max_count: Option<u32>) -> Result<Vec<CommitInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let limit = max_count.map(|n| n as usize).unwrap_or(DEFAULT_MAX_COMMITS);
    blocking(move || {
        let engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        engine.walk_commits(limit).map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_list_branches(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<BranchInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        engine.list_branches().map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_list_tags(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<TagInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        engine.list_tags().map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_list_remotes(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<(String, String)>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::list_remotes(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_list_stashes(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<StashInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let mut engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        engine.list_stashes().map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_get_commit_details(state: tauri::State<'_, crate::AppState>, repo_id: String, sha: String) -> Result<CommitDetailsInfo, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        engine.get_commit_details(&sha).map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_get_commit_hunks(state: tauri::State<'_, crate::AppState>, repo_id: String, sha: String, path: String, view: Option<DiffView>) -> Result<Vec<HunkJson>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        engine.get_commit_hunks_with(&sha, &path, view.unwrap_or_default()).map_err(user_error)
    })
    .await
}

// ── Pilier 2 ──────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_get_status(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<StatusInfo, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::get_status(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_prepared_commit_message(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Option<String>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || Ok(GitEngine::open_repo(&repo_path).map_err(user_error)?.prepared_commit_message())).await
}

#[tauri::command]
pub async fn cmd_stage_file(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::stage_file(&repo_path, &path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_unstage_file(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::unstage_file(&repo_path, &path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_stage_all(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::stage_all(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_unstage_all(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::unstage_all(&repo_path).map_err(user_error)).await
}

/// Discards the unstaged changes of `path` (an untracked file is deleted). With
/// `include_staged`, the file is restored from HEAD in both the index and the working tree.
#[tauri::command]
pub async fn cmd_discard_changes(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    include_staged: Option<bool>,
) -> Result<crate::git::undo_ops::UndoCoverage, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        lfs_sync(&repo_path, GitEngine::discard_changes(&repo_path, &path, include_staged.unwrap_or(false)).map_err(user_error))?;
        Ok(crate::git::undo_ops::take_coverage(&repo_path))
    })
    .await
}

/// The paths of a planned discard that Undo will not bring back (with the reason): the discard
/// dialogs say "This cannot be undone" for them.
#[tauri::command]
pub async fn cmd_discard_coverage(state: tauri::State<'_, crate::AppState>, repo_id: String, paths: Vec<String>) -> Result<Vec<String>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || Ok(crate::git::undo_ops::discard_coverage(&repo_path, &paths))).await
}

/// Stages several files (a folder of the tree view) in one index write.
#[tauri::command]
pub async fn cmd_stage_files(state: tauri::State<'_, crate::AppState>, repo_id: String, paths: Vec<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::stage_files(&repo_path, &paths).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_unstage_files(state: tauri::State<'_, crate::AppState>, repo_id: String, paths: Vec<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::unstage_files(&repo_path, &paths).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_discard_files(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    paths: Vec<String>,
    include_staged: Option<bool>,
) -> Result<crate::git::undo_ops::UndoCoverage, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        lfs_sync(&repo_path, GitEngine::discard_files(&repo_path, &paths, include_staged.unwrap_or(false)).map_err(user_error))?;
        Ok(crate::git::undo_ops::take_coverage(&repo_path))
    })
    .await
}

#[tauri::command]
pub async fn cmd_stage_hunk(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String, hunk_idx: usize) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::stage_hunk(&repo_path, &path, hunk_idx).map_err(user_error)).await
}

/// Builds the line selection of `cmd_stage_lines` / `cmd_unstage_lines`. `addedRanges` /
/// `removedRanges` are unambiguous; the legacy `lineRanges` applies to both sides.
fn line_selection(
    line_ranges: Option<Vec<(usize, usize)>>,
    added_ranges: Option<Vec<(usize, usize)>>,
    removed_ranges: Option<Vec<(usize, usize)>>,
) -> Result<LineSelection, String> {
    if added_ranges.is_some() || removed_ranges.is_some() {
        return Ok(LineSelection {
            added: added_ranges.unwrap_or_default(),
            removed: removed_ranges.unwrap_or_default(),
        });
    }
    match line_ranges {
        Some(r) => Ok(LineSelection { added: r.clone(), removed: r }),
        None => Err("No lines selected".to_string()),
    }
}

#[tauri::command]
pub async fn cmd_stage_lines(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    line_ranges: Option<Vec<(usize, usize)>>,
    added_ranges: Option<Vec<(usize, usize)>>,
    removed_ranges: Option<Vec<(usize, usize)>>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let selection = line_selection(line_ranges, added_ranges, removed_ranges)?;
    blocking_write(write_lock(&repo_path), move || {
        GitEngine::stage_lines(&repo_path, &path, &selection).map_err(user_error)
    })
    .await
}

/// `addedRanges`: index line numbers of staged '+' lines; `removedRanges`: HEAD line
/// numbers of staged '-' lines.
#[tauri::command]
pub async fn cmd_unstage_lines(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    line_ranges: Option<Vec<(usize, usize)>>,
    added_ranges: Option<Vec<(usize, usize)>>,
    removed_ranges: Option<Vec<(usize, usize)>>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let selection = line_selection(line_ranges, added_ranges, removed_ranges)?;
    blocking_write(write_lock(&repo_path), move || {
        GitEngine::unstage_lines(&repo_path, &path, &selection).map_err(user_error)
    })
    .await
}

/// `hunkIndex` indexes the staged hunks (`staged: true`, in order) of
/// `cmd_get_commit_hunks(repoId, "WIP", path)`.
#[tauri::command]
pub async fn cmd_unstage_hunk(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    hunk_index: usize,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        GitEngine::unstage_hunk(&repo_path, &path, hunk_index).map_err(user_error)
    })
    .await
}

/// `skipHooks` is `git commit --no-verify` (pre-commit and commit-msg are skipped; the other
/// commit hooks still run); omitted means every hook runs.
#[tauri::command]
pub async fn cmd_create_commit(state: tauri::State<'_, crate::AppState>, repo_id: String, message: String, amend: bool, sign: bool, skip_hooks: Option<bool>) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::create_commit(&repo_path, &message, amend, sign, skip_hooks.unwrap_or(false)).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_get_commit_template(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<crate::git::commit_meta::CommitTemplateInfo, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let custom = crate::repo_prefs::load(&repo_path).commit_template;
        crate::git::commit_meta::commit_template(&repo_path, custom.as_deref()).map_err(user_error)
    })
    .await
}

/// Distinct authors of the history reachable from HEAD, most recent first (co-author picker).
#[tauri::command]
pub async fn cmd_list_authors(state: tauri::State<'_, crate::AppState>, repo_id: String, limit: Option<usize>) -> Result<Vec<crate::git::commit_meta::AuthorInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let limit = limit.unwrap_or(200).clamp(1, 1000);
    blocking(move || crate::git::commit_meta::list_authors(&repo_path, limit).map_err(user_error)).await
}


// ── Git LFS ───────────────────────────────────────────────────────────────────

/// After a libgit2 operation that rewrote working-tree files: replaces the LFS pointer files
/// it wrote with their content. Never changes the outcome of the operation.
fn lfs_sync<T>(repo_path: &str, result: Result<T, String>) -> Result<T, String> {
    if let Err(e) = crate::git::lfs::materialize(repo_path) {
        tracing::warn!(error = %e, "git lfs checkout failed");
    }
    result
}

/// Downloads the LFS objects of the new HEAD after a pull or a clone (both through libgit2,
/// which never fetches them). A failure is returned as a warning, not an error.
pub(crate) fn lfs_pull_after(repo_path: &str) -> Option<String> {
    use crate::git::lfs;
    let repo = git2::Repository::open(repo_path).ok()?;
    if repo.workdir().is_none() || !lfs::repo_uses_lfs(&repo) || lfs::lfs_version().is_none() {
        return None;
    }
    lfs::run_action(repo_path, lfs::LfsAction::Pull).err().map(|e| e.to_string())
}

#[tauri::command]
/// `details`: tracked patterns and missing objects too (the sidebar section is open).
pub async fn cmd_lfs_info(state: tauri::State<'_, crate::AppState>, repo_id: String, details: Option<bool>) -> Result<crate::git::lfs::LfsInfo, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::lfs::lfs_info(&repo_path, details.unwrap_or(true)).map_err(user_error)).await
}

/// `git lfs install --local`.
#[tauri::command]
pub async fn cmd_lfs_install(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::lfs::install(&repo_path).map_err(user_error)).await
}

/// `literal`: `pattern` is a file name, not a pattern (`git lfs track --filename`).
#[tauri::command]
pub async fn cmd_lfs_track(state: tauri::State<'_, crate::AppState>, repo_id: String, pattern: String, literal: Option<bool>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        crate::git::lfs::track(&repo_path, &pattern, literal.unwrap_or(false)).map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_lfs_untrack(state: tauri::State<'_, crate::AppState>, repo_id: String, pattern: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::lfs::untrack(&repo_path, &pattern).map_err(user_error)).await
}

/// `action`: "pull" | "push" | "fetch" | "prune" | "checkout". Cancelled by `cmd_cancel_operation`.
#[tauri::command]
pub async fn cmd_lfs_run(state: tauri::State<'_, crate::AppState>, repo_id: String, action: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let action = crate::git::lfs::LfsAction::parse(&action).ok_or_else(|| format!("Unknown LFS action '{}'", action))?;
    blocking_write(write_lock(&repo_path), move || crate::git::lfs::run_action(&repo_path, action).map_err(user_error)).await
}

/// Merges have no "Skip hooks" toggle of their own: they follow the setting (repository's,
/// else global).
fn skip_hooks_by_default(repo_path: &str) -> bool {
    crate::repo_prefs::effective(repo_path).0.skip_hooks_by_default
}

#[tauri::command]
/// `all`: every remote (absent: the "Fetch all remotes" setting when no remote is named).
/// `prune`: absent follows the "Prune on fetch" setting, else `remote.<name>.prune` / `fetch.prune`.
pub async fn cmd_fetch(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: Option<String>, all: Option<bool>, prune: Option<bool>, interactive: Option<bool>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&repo_path), move || {
        let settings = crate::settings_manager::SettingsManager::load().unwrap_or_default();
        let all = all.unwrap_or(remote.is_none() && settings.fetch_all_remotes);
        let prune = prune.or(settings.prune_on_fetch);
        with_prompter(prompter, || GitEngine::fetch_with(&repo_path, remote.as_deref(), all, prune)).map_err(user_error)?;
        if let Some(e) = crate::git::submodules::fetch_after(&repo_path) {
            tracing::warn!(error = %e, "submodule fetch failed");
        }
        Ok(())
    })
    .await
}

#[derive(Debug, serde::Serialize)]
pub struct PullReport {
    /// The pull succeeded but downloading its Git LFS objects failed.
    pub lfs_warning: Option<String>,
    /// Other remotes that could not be fetched, or autostashed changes left in the stash.
    pub warning: Option<String>,
}

/// `mode`: "ff-only" | "merge" | "rebase"; absent: `rebase: true` means rebase, else the
/// "Default pull mode" setting. Autostash, fetching every remote and prune follow the settings.
#[tauri::command]
pub async fn cmd_pull(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    remote: Option<String>,
    rebase: Option<bool>,
    mode: Option<String>,
    interactive: Option<bool>,
) -> Result<PullReport, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&repo_path), move || {
        let (settings, repo_settings) = crate::repo_prefs::effective(&repo_path);
        let mode = match (mode, rebase) {
            (Some(m), _) => crate::git::engine::PullMode::parse(&m),
            (None, Some(true)) => crate::git::engine::PullMode::Rebase,
            _ => crate::git::engine::PullMode::parse(&settings.pull_mode),
        };
        let opts = crate::git::engine::PullOptions {
            mode,
            autostash: settings.pull_autostash,
            fetch_all: settings.fetch_all_remotes,
            prune: settings.prune_on_fetch,
            skip_hooks: settings.skip_hooks_by_default,
        };
        let result = with_prompter(prompter, || GitEngine::pull_with(&repo_path, remote.as_deref(), &opts));
        let warning = lfs_sync(&repo_path, result.map_err(user_error))?;
        let lfs_warning = if repo_settings.lfs_auto_pull() { lfs_pull_after(&repo_path) } else { None };
        let warning = match (warning, crate::git::submodules::update_after(&repo_path)) {
            (w, None) => w,
            (None, Some(s)) => Some(s),
            (Some(w), Some(s)) => Some(format!("{}\n{}", w, s)),
        };
        Ok(PullReport { lfs_warning, warning })
    })
    .await
}

#[tauri::command]
pub async fn cmd_push(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: Option<String>, branch: Option<String>, force: Option<bool>, interactive: Option<bool>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&repo_path), move || with_prompter(prompter, || GitEngine::push(&repo_path, remote.as_deref(), branch.as_deref(), force.unwrap_or(false))).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_create_branch(state: tauri::State<'_, crate::AppState>, repo_id: String, name: String, from_sha: Option<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::create_branch(&repo_path, &name, from_sha.as_deref()).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_delete_branch(state: tauri::State<'_, crate::AppState>, repo_id: String, name: String, force: bool) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::delete_branch(&repo_path, &name, force).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_rename_branch(state: tauri::State<'_, crate::AppState>, repo_id: String, old_name: String, new_name: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::rename_branch(&repo_path, &old_name, &new_name).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_checkout(state: tauri::State<'_, crate::AppState>, repo_id: String, ref_name: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        lfs_sync(&repo_path, GitEngine::checkout(&repo_path, &ref_name).map_err(user_error))?;
        if let Some(e) = crate::git::submodules::update_after(&repo_path) {
            tracing::warn!(error = %e, "submodule update after checkout failed");
        }
        Ok(())
    })
    .await
}

/// Checkout that stashes the local changes first; `Some(warning)` when they stay stashed.
#[tauri::command]
pub async fn cmd_checkout_with_stash(state: tauri::State<'_, crate::AppState>, repo_id: String, ref_name: String, bring_changes: bool) -> Result<Option<String>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        let warning = lfs_sync(&repo_path, GitEngine::checkout_with_stash(&repo_path, &ref_name, bring_changes).map_err(user_error))?;
        if let Some(e) = crate::git::submodules::update_after(&repo_path) {
            tracing::warn!(error = %e, "submodule update after checkout failed");
        }
        Ok(warning)
    })
    .await
}

#[tauri::command]
pub async fn cmd_merge(state: tauri::State<'_, crate::AppState>, repo_id: String, from_branch: String, commit_message: Option<String>) -> Result<MergeResult, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        let result = GitEngine::merge(&repo_path, &from_branch, commit_message.as_deref(), skip_hooks_by_default(&repo_path));
        lfs_sync(&repo_path, result.map_err(user_error))
    })
    .await
}

#[tauri::command]
pub async fn cmd_rebase(state: tauri::State<'_, crate::AppState>, repo_id: String, onto_branch: String) -> Result<RebaseResult, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, GitEngine::rebase_with(&repo_path, &onto_branch, skip_hooks_by_default(&repo_path)).map_err(user_error))).await
}

#[tauri::command]
pub async fn cmd_cherry_pick(state: tauri::State<'_, crate::AppState>, repo_id: String, commit_sha: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, GitEngine::cherry_pick(&repo_path, &commit_sha).map_err(user_error))).await
}

#[tauri::command]
pub async fn cmd_revert(state: tauri::State<'_, crate::AppState>, repo_id: String, commit_sha: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, GitEngine::revert(&repo_path, &commit_sha).map_err(user_error))).await
}

#[tauri::command]
pub async fn cmd_reset(state: tauri::State<'_, crate::AppState>, repo_id: String, to_sha: String, mode: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let reset_mode = match mode.as_str() {
        "soft" => ResetMode::Soft,
        "hard" => ResetMode::Hard,
        _ => ResetMode::Mixed,
    };
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, GitEngine::reset(&repo_path, &to_sha, reset_mode).map_err(user_error))).await
}

#[tauri::command]
pub async fn cmd_stash_create(state: tauri::State<'_, crate::AppState>, repo_id: String, message: Option<String>, include_untracked: bool, keep_index: Option<bool>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::stash_create(&repo_path, message.as_deref(), include_untracked, keep_index.unwrap_or(false)).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_stash_apply(state: tauri::State<'_, crate::AppState>, repo_id: String, index: usize) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, GitEngine::stash_apply(&repo_path, index).map_err(user_error))).await
}

#[tauri::command]
pub async fn cmd_stash_pop(state: tauri::State<'_, crate::AppState>, repo_id: String, index: usize) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, GitEngine::stash_pop(&repo_path, index).map_err(user_error))).await
}

#[tauri::command]
pub async fn cmd_stash_drop(state: tauri::State<'_, crate::AppState>, repo_id: String, index: usize) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::stash_drop(&repo_path, index).map_err(user_error)).await
}

/// `sign`: true / false as chosen in the dialog; absent, the "Sign tags" setting, else `tag.gpgSign`.
#[tauri::command]
pub async fn cmd_create_tag(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    name: String,
    sha: String,
    message: Option<String>,
    sign: Option<bool>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        let sign = sign.or_else(|| crate::repo_prefs::effective(&repo_path).0.gpg_sign_tags.then_some(true));
        GitEngine::create_tag(&repo_path, &name, &sha, message.as_deref(), sign).map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_delete_tag(state: tauri::State<'_, crate::AppState>, repo_id: String, name: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::delete_tag(&repo_path, &name).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_push_tags(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: String, interactive: Option<bool>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&repo_path), move || with_prompter(prompter, || GitEngine::push_tags(&repo_path, &remote)).map_err(user_error)).await
}

/// `branch` is the branch name on the remote ("feature"); "origin/feature" is also accepted.
#[tauri::command]
pub async fn cmd_delete_remote_branch(state: tauri::State<'_, crate::AppState>, repo_id: String, remote: String, branch: String, interactive: Option<bool>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&repo_path), move || with_prompter(prompter, || GitEngine::delete_remote_branch(&repo_path, &remote, &branch)).map_err(user_error)).await
}

/// Stops the running fetch / pull / push of the repository. Deliberately not serialized
/// with the write lock, which the operation being cancelled holds.
#[tauri::command]
pub async fn cmd_cancel_operation(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::network::request_cancel(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_get_diff(state: tauri::State<'_, crate::AppState>, repo_id: String, from_sha: String, to_sha: String, path: Option<String>, view: Option<DiffView>) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::get_diff_with(&repo_path, &from_sha, &to_sha, path.as_deref(), view.unwrap_or_default()).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_get_workdir_diff(state: tauri::State<'_, crate::AppState>, repo_id: String, view: Option<DiffView>) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::get_workdir_diff_with(&repo_path, view.unwrap_or_default()).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_get_reflog(state: tauri::State<'_, crate::AppState>, repo_id: String, limit: usize) -> Result<Vec<ReflogEntry>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::get_reflog(&repo_path, limit).map_err(user_error)).await
}

/// What `cmd_undo_last_operation` would do now (for a confirmation dialog).
#[tauri::command]
pub async fn cmd_describe_undo(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<UndoPlan, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::describe_undo(&repo_path).map_err(user_error)).await
}

/// What Redo would do now: the state before the last Undo, while nothing moved since.
#[tauri::command]
pub async fn cmd_describe_redo(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<crate::git::redo::RedoPlan, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::redo::describe_redo(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_redo(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, crate::git::redo::redo(&repo_path).map_err(user_error))).await
}

#[tauri::command]
pub async fn cmd_undo_last_operation(state: tauri::State<'_, crate::AppState>, repo_id: String, stash_first: Option<bool>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        lfs_sync(&repo_path, GitEngine::undo_last_operation_with(&repo_path, stash_first.unwrap_or(false)).map_err(user_error))
    })
    .await
}

// ── Pilier 3 — Conflicts ──────────────────────────────────

#[tauri::command]
pub async fn cmd_get_conflicts(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Vec<ConflictFile>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::get_conflicts(&repo_path).map_err(user_error)).await
}

/// Would merging `target` into HEAD conflict? In-memory merge, nothing is written.
#[tauri::command]
pub async fn cmd_predict_conflicts(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    target: String,
) -> Result<crate::git::conflict_prediction::ConflictPrediction, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        crate::git::conflict_prediction::predict(&repo_path, &target, "target", crate::git::conflict_prediction::DEFAULT_BUDGET)
            .map_err(user_error)
    })
    .await
}

/// Refs kept by the graph's "smart branch visibility": current branch, upstream and targets.
#[tauri::command]
pub async fn cmd_smart_branch_refs(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    targets: Vec<String>,
) -> Result<Vec<String>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::conflict_prediction::smart_visible_refs(&repo_path, &targets).map_err(user_error)).await
}

/// Predictions for the current branch against its upstream and the configured targets (none:
/// the remote's default branch, else main / master / develop).
#[tauri::command]
pub async fn cmd_predict_branch_conflicts(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    targets: Vec<String>,
) -> Result<Vec<crate::git::conflict_prediction::ConflictPrediction>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        crate::git::conflict_prediction::predict_branch(&repo_path, &targets, crate::git::conflict_prediction::DEFAULT_BUDGET)
            .map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_get_conflict_details(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String) -> Result<ConflictDetails, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::get_conflict_details(&repo_path, &path).map_err(user_error)).await
}

/// `strategy`: "ours" | "theirs" | "both" | "manual" (then `content` is the resolved file).
/// Legacy form: any other `strategy` without `content` is taken as the manual content.
fn conflict_strategy(strategy: String, content: Option<String>) -> Result<ConflictStrategy, String> {
    match (strategy.as_str(), content) {
        ("ours", None) => Ok(ConflictStrategy::Ours),
        ("theirs", None) => Ok(ConflictStrategy::Theirs),
        ("both", None) => Ok(ConflictStrategy::Both),
        ("ours" | "theirs" | "both", Some(_)) => {
            Err(format!("'content' is only valid with strategy 'manual', not '{}'", strategy))
        }
        ("manual", Some(c)) => Ok(ConflictStrategy::Manual(c)),
        ("manual", None) => Err("Strategy 'manual' needs the resolved 'content'".to_string()),
        (_, None) => Ok(ConflictStrategy::Manual(strategy)),
        (other, Some(_)) => Err(format!("Unknown conflict strategy '{}'", other)),
    }
}

#[tauri::command]
pub async fn cmd_resolve_conflict(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    strategy: String,
    content: Option<String>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let s = conflict_strategy(strategy, content)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, GitEngine::resolve_conflict(&repo_path, &path, s).map_err(user_error))).await
}

#[tauri::command]
pub async fn cmd_mark_conflict_resolved(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::mark_resolved(&repo_path, &path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_complete_merge(state: tauri::State<'_, crate::AppState>, repo_id: String, message: Option<String>, skip_hooks: Option<bool>, sign: Option<bool>) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || GitEngine::complete_merge_signed(&repo_path, message.as_deref(), skip_hooks.unwrap_or(false), sign.unwrap_or(false)).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_abort_merge(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, GitEngine::abort_merge(&repo_path).map_err(user_error))).await
}

#[tauri::command]
pub async fn cmd_continue_rebase(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<RebaseResult, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, GitEngine::continue_rebase(&repo_path).map_err(user_error))).await
}

/// Drops the commit being applied by the paused rebase (or cherry-pick / revert) and goes on.
#[tauri::command]
pub async fn cmd_skip_rebase_step(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<RebaseResult, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, GitEngine::skip_rebase_step(&repo_path).map_err(user_error))).await
}

#[tauri::command]
pub async fn cmd_abort_rebase(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, GitEngine::abort_rebase(&repo_path).map_err(user_error))).await
}

// ── Pilier 3 — Git Profiles ───────────────────────────────
use crate::git::{GitProfile, get_profiles, save_profile, delete_profile, apply_profile};

#[tauri::command]
pub async fn cmd_get_profiles() -> Result<Vec<GitProfile>, String> {
    get_profiles().map_err(user_error)
}

#[tauri::command]
pub async fn cmd_save_profile(profile: GitProfile) -> Result<(), String> {
    save_profile(profile).map_err(user_error)
}

#[tauri::command]
pub async fn cmd_delete_profile(id: String) -> Result<(), String> {
    delete_profile(&id).map_err(user_error)
}

#[tauri::command]
pub async fn cmd_apply_profile(state: tauri::State<'_, crate::AppState>, repo_id: String, profile_id: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || apply_profile(&repo_path, &profile_id).map_err(user_error)).await
}

// ── Pilier 3 — Providers ──────────────────────────────────
use crate::providers::{self, ProviderType};
use crate::providers::api::{Account, Api};
use crate::providers::hosts::{self, HostConfig};
use crate::providers::types::{CommitStatus, CreatePRData, PR, ProviderUser};

async fn fetch_user(api: &Api) -> Result<ProviderUser, String> {
    match api.account.provider {
        ProviderType::GitHub => providers::github::get_user(api).await,
        ProviderType::GitLab => providers::gitlab::get_user(api).await,
        ProviderType::Bitbucket => providers::bitbucket::get_user(api).await,
    }
}

/// Verifies the token, then stores it. With `host` (an `https://` server address), connects a
/// GitHub Enterprise Server or GitLab self-managed instance and remembers that host.
#[tauri::command]
pub async fn cmd_set_provider_token(provider: String, token: String, host: Option<String>, email: Option<String>) -> Result<ProviderUser, String> {
    let p = <ProviderType as std::str::FromStr>::from_str(&provider)?;
    let host = match host.as_deref().map(str::trim).filter(|h| !h.is_empty()) {
        None => None,
        Some(_) if p == ProviderType::Bitbucket => return Err("Self-hosted servers are supported for GitHub and GitLab".into()),
        Some(h) => Some(hosts::normalize_host_url(h)?),
    };
    let account = Account { provider: p.clone(), host: host.clone() };
    let mut token = token.trim().to_string();
    let user = if p == ProviderType::Bitbucket {
        token = providers::bitbucket_secret(email.as_deref(), &token);
        match providers::bitbucket::verify(&token).await? {
            providers::bitbucket::Verified::User(u) => u,
            // A repository or workspace access token cannot read the profile: the refusal is not a bad token.
            providers::bitbucket::Verified::NoProfilePermission if providers::split_bitbucket_secret(&token).0.is_none() => providers::bitbucket::access_token_user(),
            providers::bitbucket::Verified::NoProfilePermission => {
                return Err("Bitbucket accepted the API token but it cannot read your profile: tick read:user:bitbucket (and the repository, pull request and issue scopes listed below), then connect again.".into());
            }
        }
    } else {
        fetch_user(&Api::new(account.clone(), token.clone())).await?
    };
    providers::store_token_for(&account.keyring_service(), &token)?;
    if let Some(h) = host {
        hosts::add_host(HostConfig { provider: p, host: h })?;
    }
    Ok(user)
}

#[tauri::command]
pub async fn cmd_get_provider_user(provider: String, host: Option<String>) -> Result<Option<ProviderUser>, String> {
    let account = Account::resolve(&provider, host.as_deref())?;
    match account.token()? {
        None => Ok(None),
        Some(token) if account.provider == ProviderType::Bitbucket => Ok(Some(match providers::bitbucket::verify(&token).await? {
            providers::bitbucket::Verified::User(u) => u,
            providers::bitbucket::Verified::NoProfilePermission if providers::split_bitbucket_secret(&token).0.is_none() => providers::bitbucket::access_token_user(),
            providers::bitbucket::Verified::NoProfilePermission => {
                return Err("Bitbucket accepted the API token but it cannot read your profile: create a new token with read:user:bitbucket and connect again.".into());
            }
        })),
        Some(token) => Ok(Some(fetch_user(&Api::new(account, token)).await?)),
    }
}

#[tauri::command]
pub async fn cmd_is_provider_authenticated(provider: String, host: Option<String>) -> Result<bool, String> {
    let Ok(account) = Account::resolve(&provider, host.as_deref()) else { return Ok(false) };
    Ok(account.token()?.is_some())
}

/// Forgets the token; a self-hosted server is removed from the list as well.
#[tauri::command]
pub async fn cmd_provider_logout(provider: String, host: Option<String>) -> Result<(), String> {
    let account = Account::resolve(&provider, host.as_deref())?;
    providers::delete_token_for(&account.keyring_service())?;
    if let Some(h) = &account.host {
        hosts::remove_host(&account.provider, h)?;
    }
    Ok(())
}

/// Settings > SSH & authentication > "Forget saved credentials": rejects the HTTPS logins Gitsu
/// stored in the credential helper and removes the provider tokens from the keychain.
#[tauri::command]
pub async fn cmd_forget_credentials() -> Result<crate::git::credentials::ForgetReport, String> {
    blocking(|| Ok(crate::git::credentials::forget_all())).await
}

/// How many logins `cmd_forget_credentials` would drop: hosts Gitsu stored, and connected accounts.
#[tauri::command]
pub async fn cmd_count_saved_credentials() -> Result<(usize, usize), String> {
    blocking(|| {
        let hosts = crate::git::credentials::list().len();
        let mut accounts = 0;
        let mut services: Vec<String> = ["gitsu-github", "gitsu-gitlab", "gitsu-bitbucket"].iter().map(|s| s.to_string()).collect();
        services.extend(hosts::load_hosts().iter().map(|h| hosts::keyring_service(&h.provider, Some(&h.host))));
        for s in services {
            if matches!(providers::get_token_for(&s), Ok(Some(_))) {
                accounts += 1;
            }
        }
        Ok((hosts, accounts))
    })
    .await
}

#[tauri::command]
pub async fn cmd_list_provider_hosts() -> Result<Vec<HostConfig>, String> {
    blocking(|| Ok(hosts::load_hosts())).await
}

#[tauri::command]
pub async fn cmd_get_provider_settings_url(provider: String, host: Option<String>, kind: Option<String>) -> Result<String, String> {
    let p = <ProviderType as std::str::FromStr>::from_str(&provider)?;
    if p == ProviderType::Bitbucket && kind.as_deref() == Some("access_token") {
        return Ok(providers::BITBUCKET_ACCESS_TOKEN_PAGE.to_string());
    }
    match host.as_deref().map(str::trim).filter(|h| !h.is_empty()) {
        Some(h) if p != ProviderType::Bitbucket => Ok(hosts::token_page(&p, &hosts::normalize_host_url(h)?)),
        _ => Ok(p.settings_page_url().to_string()),
    }
}

/// `state`: `open` (default), `closed`, `merged` or `all`.
#[tauri::command]
pub async fn cmd_list_prs(provider: String, repo_owner: String, repo_name: String, host: Option<String>, state: Option<String>) -> Result<Vec<PR>, String> {
    let api = Account::resolve(&provider, host.as_deref())?.api()?;
    providers::pulls::list(&api, &repo_owner, &repo_name, state.as_deref().unwrap_or("open")).await
}

/// Creates a pull request; `extra` carries the richer options (draft, reviewers, assignees,
/// labels, milestone). A follow-up that failed after creation is reported in `warning`: the
/// pull request exists either way.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn cmd_create_pr(
    provider: String,
    repo_owner: String,
    repo_name: String,
    title: String,
    description: Option<String>,
    head: String,
    base: String,
    host: Option<String>,
    extra: Option<CreatePRData>,
) -> Result<CreatedPr, String> {
    let api = Account::resolve(&provider, host.as_deref())?.api()?;
    let data = match extra {
        Some(x) => CreatePRData { title, description, head, base, ..x },
        None => CreatePRData { title, description, head, base, draft: false, reviewers: vec![], assignees: vec![], labels: vec![], milestone: None },
    };
    let (pr, warning) = providers::pulls::create(&api, &repo_owner, &repo_name, &data).await?;
    Ok(CreatedPr { pr, warning })
}

#[derive(serde::Serialize)]
pub struct CreatedPr {
    #[serde(flatten)]
    pub pr: PR,
    pub warning: Option<String>,
}

#[tauri::command]
pub async fn cmd_get_commit_status(provider: String, repo_owner: String, repo_name: String, sha: String, host: Option<String>) -> Result<CommitStatus, String> {
    let api = Account::resolve(&provider, host.as_deref())?.api()?;
    match api.account.provider {
        ProviderType::GitHub => providers::github::get_commit_status(&api, &repo_owner, &repo_name, &sha).await,
        ProviderType::GitLab => providers::gitlab::get_commit_status(&api, &repo_owner, &repo_name, &sha).await,
        ProviderType::Bitbucket => providers::bitbucket::get_commit_status(&api, &repo_owner, &repo_name, &sha).await,
    }
}

// ── Pilier 6 — Multi-Repo Workspaces ─────────────────────────────────────────

#[tauri::command]
pub async fn cmd_create_workspace(name: String) -> Result<Workspace, String> {
    blocking(move || WorkspaceEngine::create(name).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_list_workspaces() -> Result<Vec<Workspace>, String> {
    blocking(move || WorkspaceEngine::list().map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_delete_workspace(id: String) -> Result<(), String> {
    blocking(move || WorkspaceEngine::delete(&id).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_add_repo_to_workspace(workspace_id: String, repo_path: String) -> Result<(), String> {
    blocking(move || WorkspaceEngine::add_repo(&workspace_id, repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_remove_repo_from_workspace(workspace_id: String, repo_path: String) -> Result<(), String> {
    blocking(move || WorkspaceEngine::remove_repo(&workspace_id, &repo_path).map_err(user_error)).await
}

// ── Pilier 4 — AI Superpowers ─────────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_save_ai_settings(
    provider: String,
    model: String,
    api_key: Option<String>,
    base_url: Option<String>,
    template: String,
    api_version: Option<String>,
) -> Result<(), String> {
    let p = AIProvider::from_str(&provider)?;
    if p.endpoint_required() && base_url.as_deref().map(str::trim).unwrap_or("").is_empty() {
        return Err(format!("Enter the {} resource endpoint", p.display_name()));
    }
    if let Some(key) = api_key {
        if !key.is_empty() {
            store_key(&p, &key)?;
        }
    }
    let api_version = api_version.filter(|v| !v.trim().is_empty());
    let cfg = AIConfigFile { provider: p, model, base_url, template, api_version };
    save_config(&cfg).map_err(user_error)
}

#[tauri::command]
pub async fn cmd_get_ai_settings() -> Result<AISettingsInfo, String> {
    let cfg = load_config().unwrap_or(AIConfigFile {
        provider: AIProvider::OpenRouter,
        model: crate::ai::config::DEFAULT_MODEL.to_string(),
        base_url: None,
        template: "conventional".to_string(),
        api_version: None,
    });
    let has_key = !cfg.provider.requires_key() || get_key(&cfg.provider).ok().flatten().is_some();
    Ok(AISettingsInfo {
        provider: cfg.provider.to_str().to_string(),
        model: cfg.model,
        base_url: cfg.base_url,
        template: cfg.template,
        has_key,
        api_version: cfg.api_version,
    })
}

#[tauri::command]
pub async fn cmd_generate_commit_message(state: tauri::State<'_, crate::AppState>, repo_id: String, template: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let cfg = load_config().ok_or("AI not configured: open Settings › AI first")?;
    let st = crate::ai::styles::load();
    // The composer's template wins over the saved one.
    let req = ai::AiRequest::Commit { template: Some(template.clone()) };
    let p = blocking(move || ai::build(&repo_path, &req, &st).map(|p| p.into_prompt())).await?;
    // A digest keeps the key small while every byte of the prompt still participates.
    let digest = {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        p.0.hash(&mut h);
        p.1.hash(&mut h);
        format!("{:016x}", h.finish())
    };
    let cache_key = format!("commit:{}:{}:{}:{}", cfg.provider.to_str(), cfg.model, template, digest);
    if let Some(cached) = ai_cache::get(&cache_key) {
        return Ok(cached);
    }
    ai_cache::check_rate_limit()?;
    let api_key = resolve_key(&cfg.provider)?;
    let client = AIClient::new(&cfg, api_key);
    let result = client.complete(&p.0, &p.1, 300).await
        .map_err(|e| format!("AI suggestion failed: {e}"))?;

    ai_cache::set(&cache_key, result.clone());
    Ok(result)
}

#[tauri::command]
pub async fn cmd_generate_pr_summary(state: tauri::State<'_, crate::AppState>, repo_id: String, base_sha: String, head_sha: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let cfg = load_config().ok_or("AI not configured: open Settings › AI first")?;
    let st = crate::ai::styles::load();
    let style_key = format!("{:?}", st.style("pr"));
    let cache_key = format!("pr:{}:{}:{}:{}:{}:{}", cfg.provider.to_str(), cfg.model, base_sha, head_sha, st.max_input_tokens, style_key);
    if let Some(cached) = ai_cache::get(&cache_key) {
        return Ok(cached);
    }
    let req = ai::AiRequest::Pr { base_sha, head_sha };
    let p = blocking(move || ai::build(&repo_path, &req, &st).map(|p| p.into_prompt())).await?;

    ai_cache::check_rate_limit()?;
    let api_key = resolve_key(&cfg.provider)?;
    let client = AIClient::new(&cfg, api_key);
    let result = client.complete(&p.0, &p.1, 800).await
        .map_err(|e| format!("AI failed: {e}"))?;

    ai_cache::set(&cache_key, result.clone());
    Ok(result)
}

#[tauri::command]
pub async fn cmd_generate_changelog(state: tauri::State<'_, crate::AppState>, repo_id: String, base_sha: String, head_sha: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let cfg = load_config().ok_or("AI not configured: open Settings › AI first")?;
    let cache_key = format!("changelog:{}:{}:{}:{}", cfg.provider.to_str(), cfg.model, base_sha, head_sha);
    if let Some(cached) = ai_cache::get(&cache_key) {
        return Ok(cached);
    }

    let messages = blocking(move || {
        let commits = GitEngine::walk_commits_range(&repo_path, &base_sha, &head_sha)
            .map_err(user_error)?;
        if commits.is_empty() {
            return Err("No commits in range".to_string());
        }
        Ok(commits.into_iter().map(|c| c.message).collect::<Vec<String>>())
    })
    .await?;

    ai_cache::check_rate_limit()?;
    let api_key = resolve_key(&cfg.provider)?;
    let (system, user) = changelog_prompt(&messages);
    let client = AIClient::new(&cfg, api_key);
    let result = client.complete(&system, &user, 800).await
        .map_err(|e| format!("AI failed: {e}"))?;

    ai_cache::set(&cache_key, result.clone());
    Ok(result)
}

// ── Pilier 7 — Interactive Rebase ─────────────────────────────────────────────

#[tauri::command]
pub async fn cmd_prepare_rebase(state: tauri::State<'_, crate::AppState>, repo_id: String, onto_ref: String) -> Result<RebasePlan, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || RebaseEngine::prepare_rebase(&repo_path, onto_ref).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_generate_rebase_preview(plan: RebasePlan) -> Result<RebasePreview, String> {
    Ok(RebaseEngine::generate_preview(&plan))
}

/// Runs the plan with the Git CLI sequencer; `success: false` when it stopped (edit step,
/// conflicts). Rewritten commits are signed when Gitsu's signing setting is on.
#[tauri::command]
pub async fn cmd_apply_rebase(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    plan: RebasePlan,
    options: Option<RebaseRunOptions>,
) -> Result<RebaseResult, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let mut options = options.unwrap_or_default();
    options.sign |= crate::settings_manager::SettingsManager::load().map(|s| s.gpg_sign_commits).unwrap_or(false);
    options.skip_hooks |= skip_hooks_by_default(&repo_path);
    blocking_write(write_lock(&repo_path), move || {
        lfs_sync(&repo_path, RebaseEngine::apply_rebase(&repo_path, &plan, &options).map_err(user_error))
    })
    .await
}

/// Exports commits (oldest first) with `git format-patch`: a numbered series in the folder
/// `dest`, or one mbox file. Returns the files written.
#[tauri::command]
pub async fn cmd_export_commit_patches(state: tauri::State<'_, crate::AppState>, repo_id: String, shas: Vec<String>, dest: String, mbox: bool) -> Result<Vec<String>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::patches::export_commits(&repo_path, &shas, &dest, mbox).map_err(user_error)).await
}

/// Writes working changes ("staged", "unstaged" or "all") or a stash (`stash_index`) to `dest`.
#[tauri::command]
pub async fn cmd_export_changes_patch(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    scope: Option<String>,
    stash_index: Option<usize>,
    dest: String,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let patch = match stash_index {
            Some(i) => crate::git::patches::stash_patch(&repo_path, i),
            None => crate::git::patches::working_patch(&repo_path, scope.as_deref().unwrap_or("all")),
        }
        .map_err(user_error)?;
        crate::git::patches::write_patch(&dest, &patch).map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_preview_patch(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String) -> Result<crate::git::patches::PatchPreview, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::patches::preview_patch(&repo_path, &path).map_err(user_error)).await
}

/// Applies a patch file to the working tree (`git apply --3way`) or as commits (`git am --3way`).
#[tauri::command]
pub async fn cmd_apply_patch(state: tauri::State<'_, crate::AppState>, repo_id: String, path: String, as_commits: bool) -> Result<RebaseResult, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        lfs_sync(&repo_path, crate::git::patches::apply_patch(&repo_path, &path, as_commits).map_err(user_error))
    })
    .await
}

/// Interactive cherry-pick: `shas` applied in this order; `success: false` when it paused.
#[tauri::command]
pub async fn cmd_cherry_pick_sequence(state: tauri::State<'_, crate::AppState>, repo_id: String, shas: Vec<String>) -> Result<RebaseResult, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let sign = crate::settings_manager::SettingsManager::load().map(|s| s.gpg_sign_commits).unwrap_or(false);
    blocking_write(write_lock(&repo_path), move || {
        lfs_sync(&repo_path, crate::git::rebase::cherry_pick_sequence(&repo_path, &shas, sign).map_err(user_error))
    })
    .await
}

/// Commits in `head` but not in `base`, newest first (oldest first with `oldest_first`, so a
/// limit keeps the commits the others build on), at most `limit` (default 500).
#[tauri::command]
pub async fn cmd_commits_between(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    base: String,
    head: String,
    limit: Option<usize>,
    oldest_first: Option<bool>,
) -> Result<Vec<CommitInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let limit = limit.unwrap_or(500);
        // Oldest-first needs the whole range to know which commits are the oldest.
        let oldest_first = oldest_first.unwrap_or(false);
        let commits = if oldest_first {
            GitEngine::walk_commits_range_oldest_first(&repo_path, &base, &head, limit)
        } else {
            GitEngine::walk_commits_range_limited(&repo_path, &base, &head, Some(limit))
        };
        commits.map_err(user_error)
    })
    .await
}

/// Rebase plan for a history rewrite from the graph (reword, drop, move, squash, fixup, edit).
#[tauri::command]
pub async fn cmd_plan_rewrite(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    request: crate::git::rewrite::RewriteRequest,
) -> Result<crate::git::rewrite::RewritePlan, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::rewrite::plan_rewrite(&repo_path, &request).map_err(user_error)).await
}

/// Step, total and reason of the paused rebase or `git am`; None when none is running.
#[tauri::command]
pub async fn cmd_get_rebase_progress(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<Option<RebaseProgress>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let repo = git2::Repository::open(&repo_path).map_err(|e| e.message().to_string())?;
        Ok(crate::git::rebase::rebase_progress(&repo))
    })
    .await
}

// ── Phase 3 — Blame & Bisect ──────────────────────────────────────────────────

use crate::git::blame::BlameLine;
use crate::git::bisect::BisectStatus;

#[tauri::command]
pub async fn cmd_get_blame(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    file_path: String,
    sha: Option<String>,
) -> Result<Vec<BlameLine>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::blame::get_blame(&repo_path, &file_path, sha.as_deref())).await
}

#[tauri::command]
pub async fn cmd_start_bisect(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    bad_sha: String,
    good_sha: String,
) -> Result<BisectStatus, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, crate::git::bisect::start_bisect(&repo_path, &bad_sha, &good_sha))).await
}

#[tauri::command]
pub async fn cmd_bisect_good(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<BisectStatus, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, crate::git::bisect::bisect_good(&repo_path))).await
}

#[tauri::command]
pub async fn cmd_bisect_bad(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<BisectStatus, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, crate::git::bisect::bisect_bad(&repo_path))).await
}

#[tauri::command]
pub async fn cmd_bisect_skip(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<BisectStatus, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, crate::git::bisect::bisect_skip(&repo_path))).await
}

/// `None` when no bisect session is running — lets the UI restore the banner after a restart.
#[tauri::command]
pub async fn cmd_get_bisect_status(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<Option<BisectStatus>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::bisect::get_bisect_status(&repo_path)).await
}

/// One of "clean" | "merge" | "cherry-pick" | "revert" | "rebase" | "bisect" | "am".
#[tauri::command]
pub async fn cmd_get_operation_state(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || GitEngine::operation_state(&repo_path).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_abort_bisect(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || lfs_sync(&repo_path, crate::git::bisect::abort_bisect(&repo_path))).await
}

#[tauri::command]
pub async fn cmd_semantic_search(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    query: String,
) -> Result<Vec<crate::ai::embeddings::SemanticSearchResult>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;

    blocking(move || {
        let engine = GitEngine::open_repo(&repo_path).map_err(user_error)?;
        let commits = engine
            .walk_commits(300)
            .unwrap_or_default()
            .into_iter()
            .map(|c| (c.sha, c.message_short, c.author, c.date))
            .collect::<Vec<_>>();
        Ok(crate::ai::embeddings::semantic_search(&query, &commits))
    })
    .await
}

/// `base_url` and `api_key` are optional overrides so unsaved form values can be tested;
/// otherwise the saved config (same provider) and keyring entry are used. The saved key is
/// never sent to a base URL other than the saved one (see `connection_test_target`).
#[tauri::command]
pub async fn cmd_test_ai_connection(
    provider: String,
    model: String,
    base_url: Option<String>,
    api_key: Option<String>,
    api_version: Option<String>,
) -> Result<String, String> {
    let p = AIProvider::from_str(&provider)?;
    let saved = load_config();
    let (base_url, api_key) = crate::ai::config::connection_test_target(
        &p,
        base_url,
        api_key,
        saved.as_ref(),
        || resolve_key(&p),
    )?;
    let cfg = AIConfigFile {
        provider: p,
        model: model.clone(),
        base_url,
        template: "conventional".to_string(),
        api_version: api_version.filter(|v| !v.trim().is_empty()),
    };
    let client = AIClient::new(&cfg, api_key);
    client.ping().await?;
    Ok(format!("Connected · {}", model))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conflict_strategy_parsing() {
        assert!(matches!(conflict_strategy("ours".into(), None), Ok(ConflictStrategy::Ours)));
        assert!(matches!(conflict_strategy("theirs".into(), None), Ok(ConflictStrategy::Theirs)));
        assert!(matches!(conflict_strategy("both".into(), None), Ok(ConflictStrategy::Both)));
        // Manual content that happens to equal a keyword is no longer ambiguous.
        match conflict_strategy("manual".into(), Some("ours".into())) {
            Ok(ConflictStrategy::Manual(c)) => assert_eq!(c, "ours"),
            other => panic!("{:?}", other),
        }
        assert!(conflict_strategy("manual".into(), None).is_err());
        assert!(conflict_strategy("ours".into(), Some("x".into())).is_err());
        assert!(conflict_strategy("bogus".into(), Some("x".into())).is_err());
        // Legacy form: content passed as the strategy.
        match conflict_strategy("line 1\nline 2\n".into(), None) {
            Ok(ConflictStrategy::Manual(c)) => assert_eq!(c, "line 1\nline 2\n"),
            other => panic!("{:?}", other),
        }
    }

    #[test]
    fn line_selection_parsing() {
        let s = line_selection(None, Some(vec![(1, 2)]), None).unwrap();
        assert_eq!((s.added, s.removed), (vec![(1, 2)], vec![]));
        let s = line_selection(Some(vec![(3, 3)]), None, None).unwrap();
        assert_eq!((s.added, s.removed), (vec![(3, 3)], vec![(3, 3)]));
        let s = line_selection(Some(vec![(9, 9)]), None, Some(vec![(4, 4)])).unwrap();
        assert_eq!((s.added, s.removed), (vec![], vec![(4, 4)]), "explicit ranges win");
        assert!(line_selection(None, None, None).is_err());
    }

    fn cmd_demo_operation() -> String {
        fn name_of<F>(_: &F) -> String {
            crate::activity::operation_name(std::any::type_name::<F>())
        }
        let path = String::new();
        name_of(&move || path.len())
    }

    #[test]
    fn operations_are_named_after_their_command() {
        assert_eq!(cmd_demo_operation(), "demo_operation");
    }

    #[tokio::test]
    async fn blocking_write_records_the_operation() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().to_string();
        let r: Result<(), String> = blocking_write(write_lock(&p), || Err("boom".to_string())).await;
        assert!(r.is_err());
        let key = crate::repo_manager::path_key(&p);
        let e = crate::activity::entries().into_iter().find(|e| e.repo_key == key).expect("recorded");
        assert_eq!((e.kind.as_str(), e.success, e.output.as_str()), ("operation", false, "boom"));
    }

    #[test]
    fn a_running_operation_makes_the_app_busy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_string_lossy().to_string();
        let (started_tx, started_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let lock = write_lock(&path);
        let worker = std::thread::spawn(move || {
            lock.run(|| {
                started_tx.send(()).unwrap();
                release_rx.recv().unwrap();
            })
        });
        started_rx.recv().unwrap();
        assert!(any_repo_busy());
        assert!(super::updates::refuse_install_while_busy().unwrap_err().contains("running"));
        release_tx.send(()).unwrap();
        worker.join().unwrap();
        assert!(!write_lock(&path).is_busy());
    }

    #[test]
    fn write_lock_is_shared_per_repository() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().to_string();
        let a = write_lock(&p);
        let b = write_lock(&format!("{}{}", p, std::path::MAIN_SEPARATOR));
        assert!(Arc::ptr_eq(&a.lock, &b.lock), "path variants share one lock");
        let other = tempfile::tempdir().unwrap();
        assert!(!Arc::ptr_eq(&a.lock, &write_lock(&other.path().to_string_lossy()).lock));
    }

    #[test]
    fn write_lock_serializes_index_writers() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().to_string();
        let repo = git2::Repository::init(&p).unwrap();
        drop(repo);
        let files: Vec<String> = (0..16).map(|i| format!("f{}.txt", i)).collect();
        for f in &files {
            std::fs::write(dir.path().join(f), f).unwrap();
        }
        let handles: Vec<_> = files
            .iter()
            .cloned()
            .map(|f| {
                let p = p.clone();
                let lock = write_lock(&p);
                std::thread::spawn(move || lock.run(|| GitEngine::stage_file(&p, &f).unwrap()))
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(GitEngine::get_status(&p).unwrap().staged.len(), files.len(), "no staged file lost");
        let (writes, finished) = write_lock(&p).last_write();
        assert_eq!(writes, files.len() as u64);
        assert!(finished.is_some() && !write_lock(&p).is_busy());
    }
}
