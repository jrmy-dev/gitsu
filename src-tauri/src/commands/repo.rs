use crate::error::{clean_error_message, user_error};
use crate::git::GitEngine;
use crate::repo_manager::{check_repo, ManagedRepo, PersistJob, RepoManager};
use crate::util::lock;
use crate::AppState;

/// Runs blocking git / filesystem work on the blocking thread pool so async workers
/// (and therefore other IPC calls) are never stalled. Error strings are cleaned for display.
pub async fn blocking<T, F>(f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("Background task failed: {}", e))?
        .map_err(|e| clean_error_message(&e))
}

/// Writes the open-repos list on the blocking pool, after the manager lock was released.
pub(crate) async fn persist(job: Option<PersistJob>) {
    if let Some(job) = job {
        let _ = tauri::async_runtime::spawn_blocking(move || job.run()).await;
    }
}

/// Looks up a repository path, holding the manager lock only for the lookup.
pub fn repo_path_of(state: &tauri::State<'_, AppState>, repo_id: &str) -> Result<String, String> {
    lock(&state.repo_manager).repo_path(repo_id)
}

#[tauri::command]
pub async fn cmd_register_repo(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<ManagedRepo, String> {
    let probed = blocking(move || RepoManager::probe(&path)).await?;
    let (repo, job) = lock(&state.repo_manager).insert(probed);
    persist(job).await;
    Ok(repo)
}

#[tauri::command]
pub async fn cmd_close_repo(
    state: tauri::State<'_, AppState>,
    repo_id: String,
) -> Result<(), String> {
    let path = repo_path_of(&state, &repo_id).ok();
    let job = lock(&state.repo_manager).close_repo(&repo_id)?;
    persist(job).await;
    if let Some(path) = path {
        crate::git::graph::forget_repo(&path);
    }
    Ok(())
}

#[tauri::command]
pub async fn cmd_list_open_repos(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ManagedRepo>, String> {
    Ok(lock(&state.repo_manager).list_repos())
}

#[tauri::command]
pub async fn cmd_get_active_repo(
    state: tauri::State<'_, AppState>,
) -> Result<ManagedRepo, String> {
    lock(&state.repo_manager).get_active_repo()
}

#[tauri::command]
pub async fn cmd_set_active_repo(
    state: tauri::State<'_, AppState>,
    repo_id: String,
) -> Result<(), String> {
    let job = lock(&state.repo_manager).set_active_repo(&repo_id)?;
    persist(job).await;
    Ok(())
}

#[tauri::command]
pub async fn cmd_refresh_repo_status(
    state: tauri::State<'_, AppState>,
    repo_id: String,
) -> Result<ManagedRepo, String> {
    let path = repo_path_of(&state, &repo_id)?;
    let status = blocking(move || Ok(check_repo(&path))).await?;
    lock(&state.repo_manager).apply_check(&repo_id, status)
}

/// Watches the open tabs whose folder exists (`repoIds`) and drops the other watchers.
/// Repositories that cannot be watched are reported with the reason, for the UI to poll them.
#[tauri::command]
pub async fn cmd_set_watched_repos(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    repo_ids: Vec<String>,
) -> Result<Vec<crate::watcher::WatchState>, String> {
    let repos: Vec<(String, String)> = {
        let manager = lock(&state.repo_manager);
        repo_ids.into_iter().filter_map(|id| manager.repo_path(&id).ok().map(|p| (id, p))).collect()
    };
    // Starting a watcher walks the repository (and the tree on Linux): off the async runtime.
    blocking(move || {
        let state = tauri::Manager::state::<AppState>(&app);
        Ok(state.watchers.sync(&app, repos))
    })
    .await
}

/// Repositories opened (or refused) from the command line since the last call.
#[tauri::command]
pub async fn cmd_take_launch_requests(state: tauri::State<'_, AppState>) -> Result<Vec<crate::launcher::LaunchResult>, String> {
    Ok(state.launches.take())
}

/// Sets (or clears with None / a blank string) the label shown on the repository's tab.
#[tauri::command]
pub async fn cmd_set_repo_alias(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    alias: Option<String>,
) -> Result<ManagedRepo, String> {
    let (repo, job) = lock(&state.repo_manager).set_alias(&repo_id, alias)?;
    persist(job).await;
    Ok(repo)
}

/// Above this many files the pickers get a truncated list rather than freezing on huge trees.
const MAX_LISTED_FILES: usize = 100_000;

/// Tracked and untracked (not ignored) paths of the working tree, for the file pickers.
#[tauri::command]
pub async fn cmd_list_files(
    state: tauri::State<'_, AppState>,
    repo_id: String,
) -> Result<crate::git::files::FileList, String> {
    let path = repo_path_of(&state, &repo_id)?;
    blocking(move || crate::git::files::list_files(&path, MAX_LISTED_FILES).map_err(user_error)).await
}

/// Folder name `git clone` would pick for `url` (handles https, ssh and scp-like URLs).
pub fn clone_folder_name(url: &str) -> Option<String> {
    let trimmed = url.trim().trim_end_matches(['/', '\\']);
    let last = trimmed.rsplit(['/', '\\', ':']).next()?.trim();
    let name = last.strip_suffix(".git").unwrap_or(last).trim();
    let valid = !name.is_empty()
        && name != "."
        && name != ".."
        && !name.chars().any(|c| matches!(c, '<' | '>' | '"' | '|' | '?' | '*') || c.is_control());
    valid.then(|| name.to_string())
}

/// Same rules as adding a remote (`git::remotes::validate_remote_url`): `ext::` / `fd::` URLs
/// run commands, and a leading dash would be read by `git clone` as an option.
fn check_clone_url(url: &str) -> Result<(), String> {
    crate::git::remotes::validate_remote_url(url).map_err(user_error)
}

/// `clone_id` names the clone for `clone-progress` events and `cmd_cancel_clone`.
fn valid_clone_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Stops a running clone; its half-written folder is removed.
#[tauri::command]
pub async fn cmd_cancel_clone(clone_id: String) -> Result<(), String> {
    if !valid_clone_id(&clone_id) {
        return Err("Invalid clone id".into());
    }
    crate::git::network::request_cancel_key(&crate::git::network::clone_cancel_key(&clone_id));
    Ok(())
}

/// Clones `url` into `<parent_dir>/<repo name>`, registers it and makes it active.
/// `interactive`: the user started it, so credentials and trust decisions may be asked.
/// Progress is emitted as `clone-progress` events for `clone_id`; see `git::clone` for options.
#[tauri::command]
pub async fn cmd_clone(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    url: String,
    parent_dir: String,
    interactive: Option<bool>,
    options: Option<crate::git::clone::CloneOptions>,
    clone_id: Option<String>,
) -> Result<ManagedRepo, String> {
    use crate::git::clone::{self as cl, CloneProgress};
    use tauri::Emitter;

    let url = url.trim().to_string();
    if url.is_empty() {
        return Err("Repository URL is required".to_string());
    }
    check_clone_url(&url)?;
    let clone_id = clone_id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    if !valid_clone_id(&clone_id) {
        return Err("Invalid clone id".into());
    }
    let opts = options.unwrap_or_default().normalized();
    opts.validate()?;
    let parent = crate::repo_manager::normalize_path(&parent_dir);
    if parent.is_empty() || !std::path::Path::new(&parent).is_dir() {
        return Err(format!("Destination folder does not exist: {}", parent_dir));
    }
    let name = clone_folder_name(&url)
        .ok_or_else(|| format!("Cannot derive a folder name from '{}'", url))?;
    let dest = std::path::Path::new(&parent).join(&name);
    let claim = cl::claim_destination(&dest)?;
    let existed_before = dest.exists();
    if existed_before {
        let non_empty = std::fs::read_dir(&dest).map(|mut d| d.next().is_some()).unwrap_or(true);
        if non_empty {
            return Err(format!("Destination already exists and is not empty: {}", dest.display()));
        }
    }

    let dest_str = dest.to_string_lossy().into_owned();
    let prompter = super::prompter_for(interactive);
    let probed = blocking(move || {
        let _claim = claim;
        let key = crate::git::network::clone_cancel_key(&clone_id);
        crate::git::network::clear_cancel_key(&key);
        let cancelled = || crate::git::network::is_cancelled(&key);
        let emit = |p: CloneProgress| {
            let _ = app.emit("clone-progress", p);
        };
        // Don't leave a half-cloned folder behind (nor block a retry).
        let cleanup = || cl::clean_destination(&dest, existed_before);
        let result: Result<(), String> = if opts.needs_cli_for(&url) {
            emit(cl::phase(&clone_id, "cli", None));
            cl::clone_with_cli(&url, &parent, &dest_str, &opts, &cancelled)
        } else {
            crate::git::prompt::with_prompter(prompter, || {
                let session = crate::git::auth::AuthSession::new(&url, None).with_cancel_key(key.clone());
                session.run(|| {
                    let cloned = cl::clone_with_libgit2(&url, &dest, &opts, &clone_id, &session, &emit, &cancelled);
                    if cloned.is_err() {
                        cleanup();
                    }
                    cloned
                })
            })
            .map_err(user_error)
        };
        let result = result.and_then(|()| {
            if !opts.sparse.is_empty() {
                emit(cl::phase(&clone_id, "sparse", None));
                let mut args = vec!["sparse-checkout", "set", "--cone", "--"];
                args.extend(opts.sparse.iter().map(String::as_str));
                crate::util::run_git(&dest_str, &args).map_err(|e| format!("Sparse checkout failed: {}", e))?;
            }
            Ok(())
        });
        if let Err(e) = result {
            cleanup();
            let was_cancelled = cancelled();
            crate::git::network::clear_cancel_key(&key);
            if was_cancelled || e.contains(crate::util::CANCELLED) {
                return Err("Clone cancelled".to_string());
            }
            return Err(format!("Clone failed: {}", e));
        }
        crate::git::network::clear_cancel_key(&key);
        // Submodules through the Git CLI (non-interactive), unless `git clone` already did it.
        if opts.recurse_submodules && !opts.needs_cli_for(&url) {
            emit(cl::phase(&clone_id, "submodules", None));
            if let Err(e) = crate::git::submodules::SubmoduleEngine::update_submodules(&dest_str, None, true, true) {
                tracing::warn!(error = %e, "submodule update after clone failed");
                emit(CloneProgress { message: Some(e), ..cl::phase(&clone_id, "warning", None) });
            }
        }
        GitEngine::after_clone(&dest_str).map_err(user_error)?;
        emit(cl::phase(&clone_id, "lfs", None));
        // Missing objects are reported by the LFS section of the sidebar.
        if let Some(warning) = super::lfs_pull_after(&dest_str) {
            tracing::warn!(%warning, "LFS objects not downloaded after clone");
        }
        RepoManager::probe(&dest_str)
    })
    .await?;
    let (repo, job) = lock(&state.repo_manager).insert(probed);
    persist(job).await;
    Ok(repo)
}

#[cfg(test)]
mod tests {
    use super::{check_clone_url, clone_folder_name, valid_clone_id};

    #[test]
    fn clone_urls_follow_the_remote_rules() {
        for ok in ["https://github.com/jrmy-dev/gitsu.git", "git@github.com:o/r.git", "ssh://git@host/r", "C:\\repos\\local", "/srv/git/r.git"] {
            assert!(check_clone_url(ok).is_ok(), "{ok}");
        }
        for bad in ["ext::sh -c touch% /tmp/pwned", "fd::17", "--upload-pack=touch /tmp/x", "-u x", "javascript://x", "https://host/r\ngit"] {
            assert!(check_clone_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn clone_ids() {
        assert!(valid_clone_id("3f2a-11"));
        for bad in ["", "a/b", "x y", "../x", &"a".repeat(65)] {
            assert!(!valid_clone_id(bad), "{bad}");
        }
    }

    #[test]
    fn folder_name_from_urls() {
        assert_eq!(clone_folder_name("https://github.com/jrmy-dev/gitsu.git").as_deref(), Some("gitsu"));
        assert_eq!(clone_folder_name("https://github.com/jrmy-dev/gitsu/").as_deref(), Some("gitsu"));
        assert_eq!(clone_folder_name("git@github.com:jrmy-dev/gitsu.git").as_deref(), Some("gitsu"));
        assert_eq!(clone_folder_name("git@host:repo.git").as_deref(), Some("repo"));
        assert_eq!(clone_folder_name("ssh://git@host:22/team/project").as_deref(), Some("project"));
        assert_eq!(clone_folder_name("C:\\repos\\local.git").as_deref(), Some("local"));
        assert_eq!(clone_folder_name(""), None);
        assert_eq!(clone_folder_name("https://host/.git"), None);
    }
}
