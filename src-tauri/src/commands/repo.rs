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
async fn persist(job: Option<PersistJob>) {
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
    let job = lock(&state.repo_manager).close_repo(&repo_id)?;
    persist(job).await;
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

#[tauri::command]
pub async fn cmd_get_repo_info_by_id(
    state: tauri::State<'_, AppState>,
    repo_id: String,
) -> Result<crate::git::RepoInfo, String> {
    let path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let engine = GitEngine::open_repo(&path).map_err(user_error)?;
        engine.get_repo_info().map_err(user_error)
    })
    .await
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

/// Clones `url` into `<parent_dir>/<repo name>`, registers it and makes it active.
#[tauri::command]
pub async fn cmd_clone(
    state: tauri::State<'_, AppState>,
    url: String,
    parent_dir: String,
) -> Result<ManagedRepo, String> {
    let url = url.trim().to_string();
    if url.is_empty() {
        return Err("Repository URL is required".to_string());
    }
    let parent = crate::repo_manager::normalize_path(&parent_dir);
    if parent.is_empty() || !std::path::Path::new(&parent).is_dir() {
        return Err(format!("Destination folder does not exist: {}", parent_dir));
    }
    let name = clone_folder_name(&url)
        .ok_or_else(|| format!("Cannot derive a folder name from '{}'", url))?;
    let dest = std::path::Path::new(&parent).join(&name);
    if dest.exists() {
        let non_empty = std::fs::read_dir(&dest).map(|mut d| d.next().is_some()).unwrap_or(true);
        if non_empty {
            return Err(format!("Destination already exists and is not empty: {}", dest.display()));
        }
    }

    let dest_str = dest.to_string_lossy().into_owned();
    let probed = blocking(move || {
        let existed_before = dest.exists();
        let mut fetch_opts = git2::FetchOptions::new();
        fetch_opts.remote_callbacks(crate::git::auth::make_callbacks());
        let result = git2::build::RepoBuilder::new()
            .fetch_options(fetch_opts)
            .clone(&url, &dest);
        if let Err(e) = result {
            // Don't leave a half-cloned folder behind.
            if !existed_before {
                let _ = std::fs::remove_dir_all(&dest);
            }
            return Err(format!("Clone failed: {}", user_error(e)));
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
    use super::clone_folder_name;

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
