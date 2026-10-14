//! Worktrees as agent cards, new worktrees for agent sessions, and the per-repository setup
//! commands typed before the agent starts.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use crate::git::worktrees::{WorktreeEngine, WorktreeInfo};

#[derive(Debug, Clone, Serialize)]
pub struct LastCommit {
    pub sha: String,
    pub summary: String,
    /// Unix seconds.
    pub time: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorktreeCard {
    pub path: String,
    /// Branch name without `refs/heads/`; empty when detached.
    pub branch: String,
    pub is_main: bool,
    pub is_detached: bool,
    pub is_locked: bool,
    /// The folder is gone (`git worktree prune` would remove it).
    pub is_prunable: bool,
    /// Changed files: staged, unstaged and untracked.
    pub changed: u32,
    pub ahead: u64,
    pub behind: u64,
    pub last_commit: Option<LastCommit>,
}

fn card(info: WorktreeInfo) -> WorktreeCard {
    let branch = info.branch.strip_prefix("refs/heads/").unwrap_or(&info.branch).to_string();
    let mut c = WorktreeCard {
        path: info.path.clone(),
        branch: if info.is_detached { String::new() } else { branch },
        is_main: info.is_main,
        is_detached: info.is_detached,
        is_locked: info.is_locked,
        is_prunable: info.is_prunable,
        changed: 0,
        ahead: 0,
        behind: 0,
        last_commit: None,
    };
    let Ok(repo) = git2::Repository::open(&info.path) else { return c };
    let mut opts = git2::StatusOptions::new();
    opts.include_untracked(true).recurse_untracked_dirs(true).exclude_submodules(true);
    if let Ok(statuses) = repo.statuses(Some(&mut opts)) {
        c.changed = statuses.iter().filter(|s| !s.status().is_ignored()).count() as u32;
    }
    (c.ahead, c.behind) = crate::repo_manager::ahead_behind(&repo);
    if let Some(commit) = repo.head().ok().and_then(|h| h.peel_to_commit().ok()) {
        c.last_commit = Some(LastCommit {
            sha: commit.id().to_string(),
            summary: commit.summary().unwrap_or("").to_string(),
            time: commit.time().seconds(),
        });
    }
    c
}

/// Every worktree of the repository (the main one first) with its state.
pub fn cards(repo_path: &str) -> Result<Vec<WorktreeCard>, String> {
    Ok(WorktreeEngine::list_worktrees(repo_path)?.into_iter().map(card).collect())
}

/// A folder name for a branch: path separators and unusual characters become `-`.
pub fn slug(branch: &str) -> String {
    let s: String = branch
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' { c } else { '-' })
        .collect();
    let s = s.trim_matches(['-', '.']).to_string();
    if s.is_empty() { "worktree".to_string() } else { s }
}

/// Default folder of a new worktree: next to the main one, `<repo>-<branch>` (numbered when taken).
pub fn default_path(main_worktree: &Path, branch: &str) -> PathBuf {
    let name = main_worktree.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "repo".into());
    let parent = main_worktree.parent().unwrap_or(main_worktree);
    let base = format!("{name}-{}", slug(branch));
    let mut candidate = parent.join(&base);
    let mut n = 2;
    while candidate.exists() {
        candidate = parent.join(format!("{base}-{n}"));
        n += 1;
    }
    candidate
}

/// Creates `branch` from `base` in a new worktree and returns its folder.
pub fn create(repo_path: &str, branch: &str, base: &str, path: Option<&str>) -> Result<String, String> {
    let branch = branch.trim();
    if !git2::Branch::name_is_valid(branch).unwrap_or(false) || branch.starts_with('-') {
        return Err(format!("'{branch}' is not a valid branch name"));
    }
    let base = base.trim();
    if base.is_empty() || base.starts_with('-') {
        return Err("Choose the branch the new one starts from".to_string());
    }
    let repo = git2::Repository::open(repo_path).map_err(|e| e.message().to_string())?;
    if repo.find_branch(branch, git2::BranchType::Local).is_ok() {
        return Err(format!("A branch named '{branch}' already exists"));
    }
    repo.revparse_single(base).map_err(|_| format!("'{base}' does not exist"))?;
    let main = WorktreeEngine::list_worktrees(repo_path)?
        .into_iter()
        .find(|w| w.is_main)
        .map(|w| PathBuf::from(w.path))
        .unwrap_or_else(|| PathBuf::from(repo_path));
    let target = match path.map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => PathBuf::from(p),
        None => default_path(&main, branch),
    };
    if target.exists() && std::fs::read_dir(&target).map(|mut d| d.next().is_some()).unwrap_or(true) {
        return Err(format!("{} already exists and is not empty", target.display()));
    }
    let target_s = target.to_string_lossy().into_owned();
    WorktreeEngine::add_worktree_from(repo_path, &target_s, branch, base)?;
    Ok(crate::repo_manager::normalize_path(&target_s))
}

// ── Setup commands ──────────────────────────────────────────────────────────

#[derive(Debug, Default, Serialize, Deserialize)]
struct SetupFile {
    /// Setup commands by repository (path key of the main worktree).
    #[serde(default)]
    setup: BTreeMap<String, Vec<String>>,
}

const MAX_SETUP_COMMANDS: usize = 20;

/// Trims, drops empty lines; refuses line breaks inside a command and long lists.
pub fn clean_setup(commands: &[String]) -> Result<Vec<String>, String> {
    let list: Vec<String> = commands.iter().map(|c| c.trim().to_string()).filter(|c| !c.is_empty()).collect();
    if list.iter().any(|c| c.contains(['\r', '\n', '\0'])) {
        return Err("A setup command contains a line break: give one command per line".to_string());
    }
    if list.len() > MAX_SETUP_COMMANDS {
        return Err(format!("At most {MAX_SETUP_COMMANDS} setup commands"));
    }
    Ok(list)
}

fn setup_key(repo_path: &str) -> String {
    let main = WorktreeEngine::list_worktrees(repo_path)
        .ok()
        .and_then(|l| l.into_iter().find(|w| w.is_main))
        .map(|w| w.path)
        .unwrap_or_else(|| repo_path.to_string());
    crate::repo_manager::path_key(&main)
}

fn setup_file_at(file: &Path) -> SetupFile {
    std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

pub fn get_setup_at(file: &Path, repo_path: &str) -> Vec<String> {
    setup_file_at(file).setup.remove(&setup_key(repo_path)).unwrap_or_default()
}

pub fn set_setup_at(file: &Path, repo_path: &str, commands: &[String]) -> Result<Vec<String>, String> {
    let list = clean_setup(commands)?;
    let lock = crate::settings_manager::file_lock(file);
    let _guard = crate::util::lock(&lock);
    let mut data = setup_file_at(file);
    let key = setup_key(repo_path);
    if list.is_empty() {
        data.setup.remove(&key);
    } else {
        data.setup.insert(key, list.clone());
    }
    let text = serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?;
    crate::settings_manager::write_atomic_locked(file, &text)?;
    Ok(list)
}

pub fn setup_file() -> Result<PathBuf, String> {
    crate::settings_manager::config_file("agent_sessions.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(path: &Path, args: &[&str]) {
        let out = std::process::Command::new("git").args(args).current_dir(path).output().unwrap();
        assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
    }

    fn repo() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("proj");
        std::fs::create_dir_all(&path).unwrap();
        git(&path, &["init", "-q", "-b", "main"]);
        git(&path, &["config", "user.email", "t@t.t"]);
        git(&path, &["config", "user.name", "T"]);
        std::fs::write(path.join("a.txt"), "a\n").unwrap();
        git(&path, &["add", "-A"]);
        git(&path, &["commit", "-q", "-m", "init"]);
        (dir, path)
    }

    #[test]
    fn slugs_and_default_paths() {
        assert_eq!(slug("feat/login page"), "feat-login-page");
        assert_eq!(slug("///"), "worktree");
        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join("proj");
        assert_eq!(default_path(&main, "feat/x"), dir.path().join("proj-feat-x"));
        std::fs::create_dir_all(dir.path().join("proj-feat-x")).unwrap();
        assert_eq!(default_path(&main, "feat/x"), dir.path().join("proj-feat-x-2"));
    }

    #[test]
    fn creates_a_worktree_on_a_new_branch_and_lists_it_as_a_card() {
        let (_d, path) = repo();
        let p = path.to_string_lossy().into_owned();
        let wt = create(&p, "agent/task-1", "main", None).unwrap();
        assert!(wt.ends_with("proj-agent-task-1"), "{wt}");
        std::fs::write(Path::new(&wt).join("new.txt"), "x\n").unwrap();
        let cards = cards(&p).unwrap();
        assert_eq!(cards.len(), 2);
        assert!(cards[0].is_main && cards[0].branch == "main" && cards[0].changed == 0);
        assert_eq!(cards[0].last_commit.as_ref().unwrap().summary, "init");
        let c = &cards[1];
        assert_eq!((c.branch.as_str(), c.changed, c.is_main), ("agent/task-1", 1, false));

        assert!(create(&p, "agent/task-1", "main", None).unwrap_err().contains("already exists"));
        assert!(create(&p, "bad..name", "main", None).unwrap_err().contains("not a valid"));
        assert!(create(&p, "-x", "main", None).is_err());
        assert!(create(&p, "ok", "--orphan", None).is_err());
        assert!(create(&p, "ok", "nope", None).unwrap_err().contains("does not exist"));
    }

    #[test]
    fn setup_commands_are_kept_per_repository() {
        let (_d, path) = repo();
        let p = path.to_string_lossy().into_owned();
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("agent_sessions.json");
        assert!(get_setup_at(&file, &p).is_empty());
        let saved = set_setup_at(&file, &p, &[" pnpm install ".into(), "".into(), "cargo fetch".into()]).unwrap();
        assert_eq!(saved, vec!["pnpm install", "cargo fetch"]);
        assert_eq!(get_setup_at(&file, &p), saved);
        // A linked worktree shares its repository's commands.
        let wt = create(&p, "w", "main", None).unwrap();
        assert_eq!(get_setup_at(&file, &wt), saved);
        assert!(set_setup_at(&file, &p, &["a\nb".into()]).is_err());
        set_setup_at(&file, &p, &[]).unwrap();
        assert!(get_setup_at(&file, &p).is_empty());
    }
}
