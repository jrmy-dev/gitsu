//! Command-line launcher: `gitsu <path>` / `gitsu .` opens (or focuses) the repository, in the
//! running instance when there is one (`tauri-plugin-single-instance` forwards the arguments).
//! Results are queued for the UI, which takes them at startup and on `launch-request`.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager};

use crate::repo_manager::{ManagedRepo, RepoManager};
use crate::util::lock;

/// What a launch produced: the opened repository, or why the path could not be opened.
#[derive(Debug, Clone, Serialize)]
pub struct LaunchResult {
    pub path: String,
    pub repo: Option<ManagedRepo>,
    pub error: Option<String>,
    /// A `gitsu://clone` link: the UI asks the user to confirm the URL and pick a destination.
    pub clone_url: Option<String>,
    /// A `gitsu://open` link: nothing is opened until the user confirms in the UI.
    pub open_path: Option<String>,
}

#[derive(Default)]
pub struct LaunchQueue(Mutex<Vec<LaunchResult>>);

impl LaunchQueue {
    pub fn take(&self) -> Vec<LaunchResult> {
        std::mem::take(&mut *lock(&self.0))
    }
}

/// The folder to open from a command line (`argv[0]` is the executable): the first argument
/// that is not an option, relative to `cwd`. None when there is none.
pub fn launch_path(args: &[String], cwd: &Path) -> Option<PathBuf> {
    let arg = args.iter().skip(1).map(|a| a.trim()).find(|a| !a.is_empty() && !a.starts_with('-') && !crate::deeplink::is_link(a))?;
    let path = Path::new(arg);
    Some(if path.is_absolute() { path.to_path_buf() } else { cwd.join(path) })
}

/// The working tree containing `path` (a subfolder opens its repository), validated.
fn open_target(path: &Path) -> Result<ManagedRepo, String> {
    let display = crate::repo_manager::normalize_path(&path.to_string_lossy());
    if !path.is_dir() {
        return Err(format!("Folder does not exist: {}", display));
    }
    let repo = git2::Repository::discover(path).map_err(|e| {
        if e.code() == git2::ErrorCode::NotFound {
            format!("Not a Git repository: {}", display)
        } else {
            format!("Cannot open {}: {}", display, crate::error::user_error(e))
        }
    })?;
    let workdir = repo.workdir().ok_or("Bare repositories are not supported")?.to_string_lossy().into_owned();
    RepoManager::probe(&workdir)
}

fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Handles a command line (startup or forwarded by a second instance): opens the repository
/// off the main thread and tells the UI. A command line without a path only focuses the window.
pub fn handle(app: &tauri::AppHandle, args: Vec<String>, cwd: String) {
    focus_main_window(app);
    if let Some(link) = args.iter().skip(1).find(|a| crate::deeplink::is_link(a)) {
        handle_link(app, link);
        return;
    }
    let Some(path) = launch_path(&args, Path::new(&cwd)) else { return };
    open_path(app, path);
}

/// A `gitsu://` link, from the command line or the system (macOS). Invalid links are reported,
/// never acted on.
pub fn handle_link(app: &tauri::AppHandle, link: &str) {
    focus_main_window(app);
    match crate::deeplink::parse(link) {
        // Opening a repository can run its configuration (fsmonitor, hooks): a link only proposes it.
        Ok(crate::deeplink::DeepLink::Open { path }) => match crate::deeplink::local_folder_error(&path) {
            None => queue(app, LaunchResult { path: path.clone(), repo: None, error: None, clone_url: None, open_path: Some(path) }),
            Some(e) => queue(app, LaunchResult { path, repo: None, error: Some(e), clone_url: None, open_path: None }),
        },
        Ok(crate::deeplink::DeepLink::Clone { url }) => queue(app, LaunchResult { path: String::new(), repo: None, error: None, clone_url: Some(url), open_path: None }),
        Err(e) => queue(app, LaunchResult { path: link.chars().take(200).collect(), repo: None, error: Some(e), clone_url: None, open_path: None }),
    }
}

fn queue(app: &tauri::AppHandle, result: LaunchResult) {
    lock(&app.state::<crate::AppState>().launches.0).push(result);
    let _ = app.emit("launch-request", ());
}

fn open_path(app: &tauri::AppHandle, path: PathBuf) {
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<crate::AppState>();
        let result = match open_target(&path) {
            Ok(probed) => {
                let (repo, job) = lock(&state.repo_manager).insert(probed);
                if let Some(job) = job {
                    job.run();
                }
                LaunchResult { path: repo.path.clone(), repo: Some(repo), error: None, clone_url: None, open_path: None }
            }
            Err(e) => LaunchResult { path: path.to_string_lossy().into_owned(), repo: None, error: Some(e), clone_url: None, open_path: None },
        };
        queue(&app, result);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn path_from_command_line() {
        let cwd = std::env::temp_dir();
        assert_eq!(launch_path(&args(&["gitsu"]), &cwd), None);
        assert_eq!(launch_path(&args(&["gitsu", "."]), &cwd), Some(cwd.join(".")));
        assert_eq!(launch_path(&args(&["gitsu", "--", "repo"]), &cwd), Some(cwd.join("repo")));
        assert_eq!(launch_path(&args(&["gitsu", "-psn_0_123", "sub/dir"]), &cwd), Some(cwd.join("sub/dir")));
        let abs = cwd.join("abs");
        assert_eq!(launch_path(&args(&["gitsu", &abs.to_string_lossy()]), Path::new("/elsewhere")), Some(abs));
        assert_eq!(launch_path(&args(&["gitsu", "  "]), &cwd), None);
        assert_eq!(launch_path(&args(&["gitsu", "gitsu://open?path=x"]), &cwd), None);
    }

    #[test]
    fn opens_the_enclosing_repository_or_explains() {
        let dir = tempfile::tempdir().unwrap();
        git2::Repository::init(dir.path()).unwrap();
        let sub = dir.path().join("src");
        std::fs::create_dir_all(&sub).unwrap();
        let repo = open_target(&sub).unwrap();
        assert_eq!(crate::repo_manager::path_key(&repo.path), crate::repo_manager::path_key(&dir.path().to_string_lossy()));

        let plain = tempfile::tempdir().unwrap();
        let err = open_target(plain.path()).unwrap_err();
        assert!(err.starts_with("Not a Git repository") || err.starts_with("Cannot open"), "{err}");
        assert!(open_target(&plain.path().join("missing")).unwrap_err().starts_with("Folder does not exist"));
    }
}
