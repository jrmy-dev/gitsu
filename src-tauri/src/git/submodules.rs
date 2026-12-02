use crate::util::run_git;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubmoduleInfo {
    pub path: String,
    pub url: String,
    pub branch: String,
    pub sha: String,
    pub is_initialized: bool,
    pub has_changes: bool,
    /// Commit the superproject records for it (the index entry).
    pub recorded_sha: String,
    /// The checked-out commit differs from the recorded one: the pointer is modified, unstaged.
    pub pointer_changed: bool,
    /// The recorded commit differs from HEAD's: a pointer change is staged.
    pub pointer_staged: bool,
    /// The submodule's own working tree has uncommitted changes.
    pub dirty: bool,
}

/// What `git submodule update` (or discarding) would leave behind for one submodule.
#[derive(Debug, Clone, Serialize)]
pub struct PointerLoss {
    pub path: String,
    pub recorded_sha: String,
    pub current_sha: String,
    pub details: Vec<String>,
}

/// A staged pointer change and the commit message suggested for it.
#[derive(Debug, Clone, Serialize)]
pub struct StagedPointer {
    pub path: String,
    pub sha: String,
    pub message: String,
}

pub struct SubmoduleEngine;

impl SubmoduleEngine {
    pub fn list_submodules(repo_path: &str) -> Result<Vec<SubmoduleInfo>, String> {
        let repo = git2::Repository::open(repo_path).map_err(crate::error::user_error)?;
        let submodules = repo.submodules().map_err(crate::error::user_error)?;
        let mut result = Vec::with_capacity(submodules.len());

        for sm in &submodules {
            let path = sm.path().to_string_lossy().replace('\\', "/");
            let name = sm.name().unwrap_or(&path).to_string();
            let status = repo
                .submodule_status(&name, git2::SubmoduleIgnore::None)
                .unwrap_or(git2::SubmoduleStatus::empty());
            // Removed but not committed yet: only HEAD still has it.
            if !status.intersects(git2::SubmoduleStatus::IN_INDEX | git2::SubmoduleStatus::IN_WD) {
                continue;
            }

            // Same semantics as the `git submodule status` prefixes: '-' uninitialized, '+' commit differs.
            let is_initialized = !status.contains(git2::SubmoduleStatus::WD_UNINITIALIZED)
                && status.contains(git2::SubmoduleStatus::IN_WD);
            let has_changes = status.intersects(
                git2::SubmoduleStatus::WD_MODIFIED
                    | git2::SubmoduleStatus::WD_INDEX_MODIFIED
                    | git2::SubmoduleStatus::WD_WD_MODIFIED,
            );
            let recorded_sha = sm.index_id().or_else(|| sm.head_id()).map(|id| id.to_string()).unwrap_or_default();
            let pointer_changed = is_initialized && status.contains(git2::SubmoduleStatus::WD_MODIFIED);
            let pointer_staged = status.contains(git2::SubmoduleStatus::INDEX_MODIFIED);
            let dirty = status.intersects(
                git2::SubmoduleStatus::WD_INDEX_MODIFIED | git2::SubmoduleStatus::WD_WD_MODIFIED | git2::SubmoduleStatus::WD_UNTRACKED,
            );
            let sha = sm
                .workdir_id()
                .or_else(|| sm.index_id())
                .or_else(|| sm.head_id())
                .map(|id| id.to_string())
                .unwrap_or_default();

            result.push(SubmoduleInfo {
                path,
                // `url()` reads .git/config first and falls back to .gitmodules.
                url: sm.url().unwrap_or_default().to_string(),
                branch: sm.branch().unwrap_or("HEAD").to_string(),
                sha,
                is_initialized,
                has_changes,
                recorded_sha,
                pointer_changed,
                pointer_staged,
                dirty,
            });
        }

        Ok(result)
    }

    pub fn update_submodules(repo_path: &str, path: Option<&str>, recursive: bool, init: bool) -> Result<(), String> {
        run_git(repo_path, &update_args(path, recursive, init))
            .map(|_| ())
            .map_err(|e| format!("Failed to update submodules: {}", e))
    }

    pub fn sync_submodules(repo_path: &str, recursive: bool) -> Result<(), String> {
        let mut args = vec!["submodule", "sync"];
        if recursive { args.push("--recursive"); }

        run_git(repo_path, &args)
            .map(|_| ())
            .map_err(|e| format!("Failed to sync submodules: {}", e))
    }

    /// `git submodule add [-b branch] -- <url> <path>`: clones it and stages `.gitmodules`.
    pub fn add_submodule(repo_path: &str, url: &str, path: &str, branch: Option<&str>) -> Result<(), String> {
        add_submodule_with(repo_path, &[], url, path, branch)
    }

    /// What removing the submodule would destroy: uncommitted changes, commits no remote has,
    /// stashes. A deinitialized submodule has no checkout, but its repository under `modules`
    /// (deleted too) may still hold commits and stashes.
    pub fn removal_risks(repo_path: &str, path: &str) -> Result<Vec<String>, String> {
        let path = clean_path(path)?;
        let dir = std::path::Path::new(repo_path).join(&path);
        if !dir.join(".git").exists() {
            let repo = git2::Repository::open(repo_path).map_err(crate::error::user_error)?;
            let name = repo.find_submodule(&path).ok().and_then(|s| s.name().map(str::to_string)).unwrap_or_else(|| path.clone());
            let Some(git_dir) = submodule_git_dir(&repo, &path, &name) else { return Ok(Vec::new()) };
            // canonicalize() gives `\\?\C:\…` on Windows, which Git does not accept.
            let git_dir = git_dir.to_string_lossy();
            let git_dir = git_dir.strip_prefix(r"\\?\").unwrap_or(&git_dir).to_string();
            let count = |args: &[&str]| {
                let mut full = vec!["--git-dir", git_dir.as_str()];
                full.extend_from_slice(args);
                run_git(repo_path, &full).map(|out| out.lines().filter(|l| !l.trim().is_empty()).count())
            };
            let mut risks = Vec::new();
            let unpushed = count(&["log", "--oneline", "--branches", "--not", "--remotes"])?;
            if unpushed > 0 {
                risks.push(format!("{} commit{} on local branches that no remote has", unpushed, if unpushed == 1 { "" } else { "s" }));
            }
            let stashes = count(&["stash", "list"])?;
            if stashes > 0 {
                risks.push(format!("{} stash{}", stashes, if stashes == 1 { "" } else { "es" }));
            }
            return Ok(risks);
        }
        let dir = dir.to_string_lossy().to_string();
        let count = |args: &[&str]| run_git(&dir, args).map(|out| out.lines().filter(|l| !l.trim().is_empty()).count());
        let plural = |n: usize, one: &str, many: &str| format!("{} {}", n, if n == 1 { one } else { many });
        let mut risks = Vec::new();
        let changed = count(&["status", "--porcelain", "--ignore-submodules=none"])?;
        if changed > 0 {
            risks.push(plural(changed, "uncommitted change", "uncommitted changes"));
        }
        let unpushed = count(&["log", "--oneline", "--branches", "--not", "--remotes"])?;
        if unpushed > 0 {
            risks.push(format!("{} on local branches that no remote has", plural(unpushed, "commit", "commits")));
        }
        // A detached HEAD (the usual state of a submodule) with its own commits is lost too.
        let detached = count(&["log", "--oneline", "HEAD", "--not", "--remotes", "--branches"])?;
        if detached > 0 {
            risks.push(format!("{} at HEAD that no branch or remote has", plural(detached, "commit", "commits")));
        }
        let stashes = count(&["stash", "list"])?;
        if stashes > 0 {
            risks.push(plural(stashes, "stash", "stashes"));
        }
        Ok(risks)
    }

    /// Deinitializes the submodule, removes it from the index and `.gitmodules` (staged) and
    /// deletes its repository, so adding it again starts clean. Without `force`, refuses when
    /// that would lose work (`removal_risks`).
    pub fn remove_submodule(repo_path: &str, path: &str, force: bool) -> Result<(), String> {
        let path = clean_path(path)?;
        if !force {
            let risks = Self::removal_risks(repo_path, &path)?;
            if !risks.is_empty() {
                return Err(format!("'{}' has work that would be lost: {}", path, risks.join(", ")));
            }
        }
        let repo = git2::Repository::open(repo_path).map_err(crate::error::user_error)?;
        let name = repo
            .find_submodule(&path)
            .map_err(|_| format!("'{}' is not a submodule", path))?
            .name()
            .map(str::to_string)
            .unwrap_or_else(|| path.clone());
        let module_dir = submodule_git_dir(&repo, &path, &name);
        // `git rm` refuses while `.gitmodules` has unstaged edits (a URL just changed); it
        // stages the file anyway.
        stage_gitmodules(repo_path);
        run_git(repo_path, &["submodule", "deinit", "-f", "--", &path])
            .map_err(|e| format!("Failed to deinitialize submodule: {}", e))?;
        run_git(repo_path, &["rm", "-f", "--", &path]).map_err(|e| format!("Failed to remove submodule: {}", e))?;
        if let Some(modules) = module_dir.filter(|m| m.exists()) {
            std::fs::remove_dir_all(&modules)
                .map_err(|e| format!("Submodule removed, but {} could not be deleted: {}", modules.display(), e))?;
        }
        Ok(())
    }

    /// Submodules whose checked-out commit is not the recorded one (an unstaged pointer change),
    /// with what moving them back to the recorded commit would leave behind. With `discard`,
    /// submodules with only uncommitted changes are listed too. `path` limits it to one.
    pub fn pointer_loss(repo_path: &str, path: Option<&str>, discard: bool) -> Result<Vec<PointerLoss>, String> {
        let wanted = path.map(clean_path).transpose()?;
        let mut out = Vec::new();
        for sm in Self::list_submodules(repo_path)? {
            if !sm.is_initialized || wanted.as_ref().is_some_and(|w| *w != sm.path) {
                continue;
            }
            if !(sm.pointer_changed || (discard && sm.dirty)) {
                continue;
            }
            let dir = std::path::Path::new(repo_path).join(&sm.path).to_string_lossy().to_string();
            let mut details = Vec::new();
            if sm.pointer_changed {
                details.push(format!("The checked-out commit {} goes back to the recorded commit {}", short(&sm.sha), short(&sm.recorded_sha)));
            }
            if discard {
                match git_count(&dir, &["status", "--porcelain", "--ignore-submodules=none"]) {
                    Ok(0) => {}
                    Ok(n) => details.push(format!("{} uncommitted {}", n, if n == 1 { "change" } else { "changes" })),
                    Err(e) => details.push(format!("Uncommitted changes could not be checked ({})", e)),
                }
            }
            // A detached HEAD (the usual state of a submodule) with its own commits loses them.
            if sm.pointer_changed {
                match git_count(&dir, &["log", "--oneline", "HEAD", "--not", "--remotes", "--branches"]) {
                    Ok(0) => {}
                    Ok(n) => details.push(format!("{} at HEAD that no branch or remote has", plural_commits(n))),
                    Err(e) => details.push(format!("Commits at HEAD could not be checked ({})", e)),
                }
            }
            out.push(PointerLoss { path: sm.path, recorded_sha: sm.recorded_sha, current_sha: sm.sha, details });
        }
        Ok(out)
    }

    /// Stages the submodule's checked-out commit as the new pointer (`git add <path>`) and
    /// suggests a commit message listing the commits it brings in.
    pub fn stage_pointer(repo_path: &str, path: &str) -> Result<StagedPointer, String> {
        let path = clean_path(path)?;
        let sm = Self::find(repo_path, &path)?;
        if !sm.is_initialized {
            return Err(format!("'{}' is not initialized: update it first", path));
        }
        if !sm.pointer_changed {
            return Err(format!("'{}' already points at the commit the repository records", path));
        }
        run_git(repo_path, &["add", "--", &path]).map_err(|e| format!("Failed to stage the submodule pointer: {}", e))?;
        let dir = std::path::Path::new(repo_path).join(&path).to_string_lossy().to_string();
        let range = format!("{}..{}", sm.recorded_sha, sm.sha);
        let log = run_git(&dir, &["log", "--format=%h %s", "--max-count=10", &range]).unwrap_or_default();
        Ok(StagedPointer { message: pointer_message(&path, &sm.sha, &log), path, sha: sm.sha })
    }

    /// Puts the submodule back at the commit the repository records and drops its uncommitted
    /// changes and untracked files. A submodule already at that commit stays on its branch.
    pub fn discard_changes(repo_path: &str, path: &str) -> Result<(), String> {
        let path = clean_path(path)?;
        let sm = Self::find(repo_path, &path)?;
        if !sm.is_initialized {
            return Err(format!("'{}' is not initialized: there is nothing to discard", path));
        }
        if !sm.pointer_changed && !sm.dirty {
            return Err(format!("'{}' has no changes to discard", path));
        }
        let dir = std::path::Path::new(repo_path).join(&path).to_string_lossy().to_string();
        ensure_own_repository(&dir, &path)?;
        if sm.pointer_changed {
            // `--checkout` whatever `submodule.<name>.update` says: this is a reset, not a merge.
            run_git(repo_path, &["submodule", "update", "--init", "--force", "--checkout", "--", &path])
                .map_err(|e| format!("Failed to move the submodule back to the recorded commit: {}", e))?;
        } else {
            run_git(&dir, &["reset", "--hard"]).map_err(|e| format!("Failed to reset the submodule: {}", e))?;
        }
        run_git(&dir, &["clean", "-fd"]).map(|_| ()).map_err(|e| format!("Failed to remove untracked files of the submodule: {}", e))
    }

    fn find(repo_path: &str, path: &str) -> Result<SubmoduleInfo, String> {
        Self::list_submodules(repo_path)?
            .into_iter()
            .find(|s| s.path == path)
            .ok_or_else(|| format!("'{}' is not a submodule", path))
    }

    /// Changes the URL in `.gitmodules` (staged) and copies it to `.git/config`.
    pub fn set_submodule_url(repo_path: &str, path: &str, url: &str) -> Result<(), String> {
        let path = clean_path(path)?;
        let url = url.trim();
        if url.is_empty() {
            return Err("Enter the submodule URL".to_string());
        }
        run_git(repo_path, &["submodule", "set-url", "--", &path, url])
            .map_err(|e| format!("Failed to change the submodule URL: {}", e))?;
        stage_gitmodules(repo_path);
        run_git(repo_path, &["submodule", "sync", "--", &path])
            .map(|_| ())
            .map_err(|e| format!("Failed to sync submodule: {}", e))
    }

    /// Branch followed by `git submodule update --remote`; None goes back to the default.
    pub fn set_submodule_branch(repo_path: &str, path: &str, branch: Option<&str>) -> Result<(), String> {
        let path = clean_path(path)?;
        let branch = branch.map(str::trim).filter(|b| !b.is_empty());
        let mut args = vec!["submodule", "set-branch"];
        match branch {
            Some(b) => {
                if b.starts_with('-') {
                    return Err(format!("Invalid branch name '{}'", b));
                }
                args.extend(["--branch", b]);
            }
            None => args.push("--default"),
        }
        args.extend(["--", &path]);
        run_git(repo_path, &args).map_err(|e| format!("Failed to change the submodule branch: {}", e))?;
        stage_gitmodules(repo_path);
        Ok(())
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SubmoduleSettings {
    /// Repository overrides (None: the global setting applies), kept with the other
    /// per-repository settings (`repo_prefs`).
    pub auto_update: Option<bool>,
    pub fetch_recursive: Option<bool>,
}

impl SubmoduleSettings {
    fn of(prefs: &crate::repo_prefs::RepoSettings) -> Self {
        SubmoduleSettings { auto_update: prefs.auto_update_submodules, fetch_recursive: prefs.fetch_submodules }
    }

    fn apply_to(&self, prefs: crate::repo_prefs::RepoSettings) -> crate::repo_prefs::RepoSettings {
        crate::repo_prefs::RepoSettings { auto_update_submodules: self.auto_update, fetch_submodules: self.fetch_recursive, ..prefs }
    }
}

pub fn repo_settings(repo_path: &str) -> Result<SubmoduleSettings, String> {
    Ok(SubmoduleSettings::of(&crate::repo_prefs::load(repo_path)))
}

pub fn set_repo_settings(repo_path: &str, settings: &SubmoduleSettings) -> Result<(), String> {
    crate::repo_prefs::save(repo_path, settings.apply_to(crate::repo_prefs::load(repo_path))).map(|_| ())
}

/// The repository's own choice when it made one, else the global setting.
fn enabled(own: Option<bool>, global: impl FnOnce(&crate::settings::Settings) -> bool) -> bool {
    own.unwrap_or_else(|| crate::settings_manager::SettingsManager::load().map(|s| global(&s)).unwrap_or(false))
}

fn has_initialized_submodules(repo_path: &str) -> bool {
    SubmoduleEngine::list_submodules(repo_path).map(|l| l.iter().any(|s| s.is_initialized)).unwrap_or(false)
}

/// After a checkout or pull: moves initialized submodules to the commits the superproject
/// now records, when enabled. Uninitialized ones are left alone. A failure is a warning.
pub fn update_after(repo_path: &str) -> Option<String> {
    let own = repo_settings(repo_path).ok().and_then(|s| s.auto_update);
    if !enabled(own, |s| s.submodule_auto_update) || !has_initialized_submodules(repo_path) {
        return None;
    }
    SubmoduleEngine::update_submodules(repo_path, None, true, false).err()
}

/// After a fetch: fetches every initialized submodule (and theirs), when enabled.
pub fn fetch_after(repo_path: &str) -> Option<String> {
    let own = repo_settings(repo_path).ok().and_then(|s| s.fetch_recursive);
    if !enabled(own, |s| s.submodule_fetch_recursive) {
        return None;
    }
    let errors = fetch_submodules(repo_path, 0);
    (!errors.is_empty()).then(|| errors.join("\n"))
}

fn fetch_submodules(repo_path: &str, depth: usize) -> Vec<String> {
    // Bounded: a submodule cycle (a repository including itself) must not recurse forever.
    if depth > 8 {
        return vec![];
    }
    let Ok(list) = SubmoduleEngine::list_submodules(repo_path) else { return vec![] };
    let mut errors = Vec::new();
    for sm in list.into_iter().filter(|s| s.is_initialized) {
        let dir = std::path::Path::new(repo_path).join(&sm.path);
        let dir = dir.to_string_lossy().to_string();
        if let Err(e) = run_git(&dir, &["fetch", "--quiet"]) {
            errors.push(format!("{}: {}", sm.path, e));
            continue;
        }
        errors.extend(fetch_submodules(&dir, depth + 1));
    }
    errors
}

/// The submodule's own repository, which must lie under this worktree's `modules` folder
/// (`.git/modules` for the main worktree, `.git/worktrees/<id>/modules` for a linked one —
/// never the main worktree's copy). Asked to the submodule itself when it is checked out.
fn submodule_git_dir(repo: &git2::Repository, path: &str, name: &str) -> Option<std::path::PathBuf> {
    let canonical = |p: &std::path::Path| std::fs::canonicalize(p).ok();
    let modules = repo.path().join("modules");
    let root = canonical(&modules)?;
    let from_checkout = repo
        .workdir()
        .and_then(|w| git2::Repository::open(w.join(path)).ok())
        .and_then(|sub| canonical(sub.path()));
    // A name with `..` would point outside the modules folder.
    let safe_name = !name.split(['/', '\\']).any(|c| c == ".." || c.is_empty());
    let by_name = if safe_name { canonical(&modules.join(name)) } else { None };
    from_checkout.or(by_name).filter(|dir| dir.starts_with(&root) && dir != &root)
}

/// `reset --hard` and `clean -fd` act on whatever repository Git finds from `dir`. When the
/// submodule's `.git` link is broken that is the parent repository: refuse unless `dir` is the
/// top level of a repository of its own.
fn ensure_own_repository(dir: &str, label: &str) -> Result<(), String> {
    let top = run_git(dir, &["rev-parse", "--show-toplevel"]).map_err(|_| refuse_foreign(label))?;
    let same = std::fs::canonicalize(top.trim()).ok().zip(std::fs::canonicalize(dir).ok()).is_some_and(|(a, b)| a == b);
    if same { Ok(()) } else { Err(refuse_foreign(label)) }
}

fn refuse_foreign(label: &str) -> String {
    format!("'{}' is not a working repository of its own (its .git link is broken). Nothing was reset or deleted: update the submodule again first.", label)
}

fn short(sha: &str) -> &str {
    &sha[..sha.len().min(7)]
}

fn plural_commits(n: usize) -> String {
    format!("{} {}", n, if n == 1 { "commit" } else { "commits" })
}

fn git_count(dir: &str, args: &[&str]) -> Result<usize, String> {
    run_git(dir, args).map(|out| out.lines().filter(|l| !l.trim().is_empty()).count())
}

/// "Update submodule libs/lib to abc1234", then the commits it brings in (`log` lines).
fn pointer_message(path: &str, sha: &str, log: &str) -> String {
    let head = format!("Update submodule {} to {}", path, short(sha));
    let lines: Vec<String> = log.lines().map(str::trim).filter(|l| !l.is_empty()).map(|l| format!("- {}", l)).collect();
    if lines.is_empty() {
        head
    } else {
        format!("{}\n\n{}", head, lines.join("\n"))
    }
}

/// Submodule edits change `.gitmodules`: staged like `git submodule add` does, ready to commit.
fn stage_gitmodules(repo_path: &str) {
    let _ = run_git(repo_path, &["add", "--", ".gitmodules"]);
}

fn clean_path(path: &str) -> Result<String, String> {
    let p = path.trim().replace('\\', "/").trim_end_matches('/').to_string();
    if p.is_empty() {
        return Err("Enter the submodule path".to_string());
    }
    Ok(p)
}

fn add_submodule_with(repo_path: &str, pre: &[&str], url: &str, path: &str, branch: Option<&str>) -> Result<(), String> {
    let path = clean_path(path)?;
    let url = url.trim();
    if url.is_empty() {
        return Err("Enter the submodule URL".to_string());
    }
    let branch = branch.map(str::trim).filter(|b| !b.is_empty());
    let mut args: Vec<&str> = pre.to_vec();
    args.extend(["submodule", "add"]);
    if let Some(b) = branch {
        args.extend(["-b", b]);
    }
    args.extend(["--", url, &path]);
    run_git(repo_path, &args)
        .map(|_| ())
        .map_err(|e| format!("Failed to add submodule: {}", e))
}

/// Paths always follow `--` so a path starting with `-` is never parsed as an option.
fn update_args(path: Option<&str>, recursive: bool, init: bool) -> Vec<&str> {
    let mut args = vec!["submodule", "update"];
    if init { args.push("--init"); }
    if recursive { args.push("--recursive"); }
    if let Some(p) = path {
        args.extend(["--", p]);
    }
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_follow_double_dash() {
        assert_eq!(
            update_args(Some("-x"), true, true),
            ["submodule", "update", "--init", "--recursive", "--", "-x"]
        );
        assert_eq!(update_args(None, false, false), ["submodule", "update"]);
    }

    fn git(dir: &str, args: &[&str]) -> String {
        let out = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn new_repo(dir: &std::path::Path, name: &str) -> String {
        let p = dir.join(name);
        std::fs::create_dir(&p).unwrap();
        let p = p.to_str().unwrap().to_string();
        git(&p, &["init", "--initial-branch=main"]);
        git(&p, &["config", "user.email", "t@t.com"]);
        git(&p, &["config", "user.name", "T"]);
        std::fs::write(format!("{}/{}.txt", p, name), "x\n").unwrap();
        git(&p, &["add", "-A"]);
        git(&p, &["commit", "-m", "init"]);
        p
    }

    // The file transport is disabled for submodules by default (CVE-2022-39253): tests allow
    // it for their own local repositories only.
    const ALLOW_FILE: [&str; 2] = ["-c", "protocol.file.allow=always"];

    #[test]
    fn add_edit_and_remove_submodule() {
        let dir = tempfile::tempdir().unwrap();
        let lib = new_repo(dir.path(), "lib");
        let app = new_repo(dir.path(), "app");
        add_submodule_with(&app, &ALLOW_FILE, &lib, "libs/lib", Some("main")).unwrap();
        let list = SubmoduleEngine::list_submodules(&app).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].path, "libs/lib");
        assert_eq!(list[0].branch, "main");
        assert!(list[0].is_initialized);
        assert!(std::path::Path::new(&app).join("libs/lib/lib.txt").exists());
        git(&app, &["commit", "-m", "add lib"]);

        SubmoduleEngine::set_submodule_url(&app, "libs/lib", "https://example.com/lib.git").unwrap();
        let gitmodules = std::fs::read_to_string(format!("{}/.gitmodules", app)).unwrap();
        assert!(gitmodules.contains("https://example.com/lib.git"), "{gitmodules}");
        assert_eq!(git(&app, &["config", "submodule.libs/lib.url"]), "https://example.com/lib.git");
        SubmoduleEngine::set_submodule_branch(&app, "libs/lib", None).unwrap();
        assert!(!std::fs::read_to_string(format!("{}/.gitmodules", app)).unwrap().contains("branch"));

        SubmoduleEngine::remove_submodule(&app, "libs/lib", false).unwrap();
        assert!(SubmoduleEngine::list_submodules(&app).unwrap().is_empty());
        assert!(!std::path::Path::new(&app).join("libs/lib").exists());
        assert!(!std::path::Path::new(&app).join(".git/modules/libs/lib").exists());
        // Adding it back works because nothing of the old one is left.
        add_submodule_with(&app, &ALLOW_FILE, &lib, "libs/lib", None).unwrap();
    }

    #[test]
    fn removal_refuses_to_lose_work_unless_forced() {
        let dir = tempfile::tempdir().unwrap();
        let lib = new_repo(dir.path(), "lib");
        let app = new_repo(dir.path(), "app");
        add_submodule_with(&app, &ALLOW_FILE, &lib, "libs/lib", None).unwrap();
        git(&app, &["commit", "-m", "add lib"]);
        assert!(SubmoduleEngine::removal_risks(&app, "libs/lib").unwrap().is_empty());

        let sub = format!("{}/libs/lib", app);
        git(&sub, &["config", "user.email", "t@t.com"]);
        git(&sub, &["config", "user.name", "T"]);
        std::fs::write(format!("{}/lib.txt", sub), "changed\n").unwrap();
        git(&sub, &["stash"]);
        git(&sub, &["checkout", "-b", "work"]);
        std::fs::write(format!("{}/new.txt", sub), "x\n").unwrap();
        git(&sub, &["add", "new.txt"]);
        git(&sub, &["commit", "-m", "local only"]);
        std::fs::write(format!("{}/lib.txt", sub), "dirty\n").unwrap();

        let risks = SubmoduleEngine::removal_risks(&app, "libs/lib").unwrap();
        assert_eq!(risks.len(), 3, "{risks:?}");
        assert!(risks[0].contains("1 uncommitted change"), "{risks:?}");
        assert!(risks[1].contains("1 commit on local branches"), "{risks:?}");
        assert!(risks[2].contains("1 stash"), "{risks:?}");
        let err = SubmoduleEngine::remove_submodule(&app, "libs/lib", false).unwrap_err();
        assert!(err.contains("would be lost"), "{err}");
        assert!(std::path::Path::new(&sub).join("new.txt").exists());
        assert!(std::path::Path::new(&app).join(".git/modules/libs/lib").exists());

        SubmoduleEngine::remove_submodule(&app, "libs/lib", true).unwrap();
        assert!(!std::path::Path::new(&app).join(".git/modules/libs/lib").exists());
    }

    #[test]
    fn deinitialized_submodule_repository_is_inspected_before_removal() {
        let dir = tempfile::tempdir().unwrap();
        let lib = new_repo(dir.path(), "lib");
        let app = new_repo(dir.path(), "app");
        add_submodule_with(&app, &ALLOW_FILE, &lib, "libs/lib", None).unwrap();
        git(&app, &["commit", "-m", "add lib"]);
        let sub = format!("{}/libs/lib", app);
        git(&sub, &["config", "user.email", "t@t.com"]);
        git(&sub, &["config", "user.name", "T"]);
        git(&sub, &["checkout", "-b", "work"]);
        std::fs::write(format!("{}/w.txt", sub), "w\n").unwrap();
        git(&sub, &["add", "-A"]);
        git(&sub, &["commit", "-m", "local only"]);
        std::fs::write(format!("{}/lib.txt", sub), "stashed\n").unwrap();
        git(&sub, &["stash"]);
        git(&app, &["submodule", "deinit", "-f", "--", "libs/lib"]);
        assert!(!std::path::Path::new(&sub).join(".git").exists());
        assert!(std::path::Path::new(&app).join(".git/modules/libs/lib").exists());

        let risks = SubmoduleEngine::removal_risks(&app, "libs/lib").unwrap();
        assert_eq!(risks, vec!["1 commit on local branches that no remote has".to_string(), "1 stash".to_string()]);
        assert!(SubmoduleEngine::remove_submodule(&app, "libs/lib", false).unwrap_err().contains("would be lost"));
        assert!(std::path::Path::new(&app).join(".git/modules/libs/lib").exists());
    }

    #[test]
    fn removal_from_linked_worktree_keeps_the_main_worktree_submodule() {
        let dir = tempfile::tempdir().unwrap();
        let lib = new_repo(dir.path(), "lib");
        let app = new_repo(dir.path(), "app");
        add_submodule_with(&app, &ALLOW_FILE, &lib, "libs/lib", None).unwrap();
        git(&app, &["commit", "-m", "add lib"]);
        let linked = dir.path().join("linked").to_str().unwrap().to_string();
        git(&app, &["worktree", "add", "-b", "side", &linked]);
        let mut update = ALLOW_FILE.to_vec();
        update.extend(["submodule", "update", "--init"]);
        git(&linked, &update);
        let linked_modules = git2::Repository::open(&linked).unwrap().path().join("modules").join("libs").join("lib");
        assert!(linked_modules.exists(), "{}", linked_modules.display());

        SubmoduleEngine::remove_submodule(&linked, "libs/lib", false).unwrap();
        assert!(!linked_modules.exists());
        assert!(std::path::Path::new(&app).join(".git/modules/libs/lib").exists(), "main worktree's submodule repository deleted");
        assert!(std::path::Path::new(&app).join("libs/lib/lib.txt").exists());
    }

    #[test]
    fn repo_settings_live_with_the_other_repository_settings() {
        let prefs = crate::repo_prefs::RepoSettings { skip_hooks: Some(true), auto_update_submodules: Some(false), ..Default::default() };
        assert_eq!(SubmoduleSettings::of(&prefs), SubmoduleSettings { auto_update: Some(false), fetch_recursive: None });
        let next = SubmoduleSettings { auto_update: None, fetch_recursive: Some(true) }.apply_to(prefs);
        assert_eq!((next.auto_update_submodules, next.fetch_submodules), (None, Some(true)));
        assert_eq!(next.skip_hooks, Some(true), "other repository settings are kept");

        // Nothing initialized: no update and no warning, whatever the settings.
        let dir = tempfile::tempdir().unwrap();
        let app = new_repo(dir.path(), "app");
        assert!(update_after(&app).is_none());
    }

    /// An application repository with `libs/lib` committed as a submodule; returns (app, sub).
    fn app_with_lib(dir: &std::path::Path) -> (String, String) {
        let lib = new_repo(dir, "lib");
        let app = new_repo(dir, "app");
        add_submodule_with(&app, &ALLOW_FILE, &lib, "libs/lib", None).unwrap();
        git(&app, &["commit", "-m", "add lib"]);
        let sub = format!("{}/libs/lib", app);
        git(&sub, &["config", "user.email", "t@t.com"]);
        git(&sub, &["config", "user.name", "T"]);
        (app, sub)
    }

    fn commit_in(sub: &str, file: &str, subject: &str) -> String {
        std::fs::write(format!("{}/{}", sub, file), format!("{}\n", subject)).unwrap();
        git(sub, &["add", "-A"]);
        git(sub, &["commit", "-m", subject]);
        git(sub, &["rev-parse", "HEAD"])
    }

    fn info(app: &str) -> SubmoduleInfo {
        SubmoduleEngine::list_submodules(app).unwrap().remove(0)
    }

    #[test]
    fn the_pointer_message_lists_the_commits_brought_in() {
        assert_eq!(pointer_message("libs/lib", "abcdef0123456", ""), "Update submodule libs/lib to abcdef0");
        assert_eq!(
            pointer_message("libs/lib", "abcdef0123456", "abc1234 Second\n\n def5678 First \n"),
            "Update submodule libs/lib to abcdef0\n\n- abc1234 Second\n- def5678 First"
        );
    }

    #[test]
    fn a_moved_submodule_is_a_pointer_change_until_it_is_staged() {
        let dir = tempfile::tempdir().unwrap();
        let (app, sub) = app_with_lib(dir.path());
        let clean = info(&app);
        assert!(!clean.pointer_changed && !clean.pointer_staged && !clean.dirty, "{clean:?}");
        let recorded = clean.sha.clone();
        assert_eq!(clean.recorded_sha, recorded);

        let new_sha = commit_in(&sub, "more.txt", "Add more");
        let moved = info(&app);
        assert!(moved.pointer_changed && !moved.pointer_staged, "{moved:?}");
        assert_eq!((moved.sha.as_str(), moved.recorded_sha.as_str()), (new_sha.as_str(), recorded.as_str()));

        let staged = SubmoduleEngine::stage_pointer(&app, "libs/lib").unwrap();
        assert_eq!(staged.sha, new_sha);
        assert!(staged.message.starts_with(&format!("Update submodule libs/lib to {}", &new_sha[..7])), "{}", staged.message);
        assert!(staged.message.contains("Add more"), "{}", staged.message);
        assert_eq!(git(&app, &["diff", "--cached", "--name-only"]), "libs/lib");
        let after = info(&app);
        assert!(after.pointer_staged && !after.pointer_changed, "{after:?}");
        assert!(SubmoduleEngine::stage_pointer(&app, "libs/lib").unwrap_err().contains("already points"));
    }

    #[test]
    fn staging_a_pointer_needs_an_initialized_moved_submodule() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _sub) = app_with_lib(dir.path());
        assert!(SubmoduleEngine::stage_pointer(&app, "libs/lib").unwrap_err().contains("already points"));
        assert!(SubmoduleEngine::stage_pointer(&app, "nope").unwrap_err().contains("not a submodule"));
        git(&app, &["submodule", "deinit", "-f", "--", "libs/lib"]);
        assert!(SubmoduleEngine::stage_pointer(&app, "libs/lib").unwrap_err().contains("not initialized"));
    }

    #[test]
    fn updating_over_a_moved_pointer_is_reported_with_what_it_leaves_behind() {
        let dir = tempfile::tempdir().unwrap();
        let (app, sub) = app_with_lib(dir.path());
        assert!(SubmoduleEngine::pointer_loss(&app, None, false).unwrap().is_empty());
        // A dirty file alone is not lost by an update.
        std::fs::write(format!("{}/lib.txt", sub), "dirty\n").unwrap();
        assert!(SubmoduleEngine::pointer_loss(&app, None, false).unwrap().is_empty());

        git(&sub, &["checkout", "--", "lib.txt"]);
        git(&sub, &["checkout", "--detach"]);
        let new_sha = commit_in(&sub, "more.txt", "Detached work");
        let loss = SubmoduleEngine::pointer_loss(&app, None, false).unwrap();
        assert_eq!(loss.len(), 1);
        assert_eq!((loss[0].path.as_str(), loss[0].current_sha.as_str()), ("libs/lib", new_sha.as_str()));
        assert!(loss[0].details[0].contains("goes back to the recorded commit"), "{:?}", loss[0].details);
        assert!(loss[0].details.iter().any(|d| d.contains("1 commit at HEAD that no branch or remote has")), "{:?}", loss[0].details);
        assert_eq!(SubmoduleEngine::pointer_loss(&app, Some("libs/lib"), false).unwrap().len(), 1);
        assert!(SubmoduleEngine::pointer_loss(&app, Some("other"), false).unwrap().is_empty());
    }

    #[test]
    fn discarding_puts_the_submodule_back_on_the_recorded_commit() {
        let dir = tempfile::tempdir().unwrap();
        let (app, sub) = app_with_lib(dir.path());
        let recorded = info(&app).sha;
        git(&sub, &["checkout", "--detach"]);
        commit_in(&sub, "more.txt", "Detached work");
        std::fs::write(format!("{}/lib.txt", sub), "dirty\n").unwrap();
        std::fs::write(format!("{}/scratch.txt", sub), "untracked\n").unwrap();

        let loss = SubmoduleEngine::pointer_loss(&app, Some("libs/lib"), true).unwrap();
        let details = loss[0].details.join(" | ");
        assert!(details.contains("uncommitted change") && details.contains("1 commit at HEAD"), "{details}");

        SubmoduleEngine::discard_changes(&app, "libs/lib").unwrap();
        assert_eq!(git(&sub, &["rev-parse", "HEAD"]), recorded);
        assert!(git(&sub, &["status", "--porcelain"]).is_empty(), "clean afterwards");
        assert!(!std::path::Path::new(&sub).join("scratch.txt").exists());
        assert!(!std::path::Path::new(&sub).join("more.txt").exists());
        let after = info(&app);
        assert!(!after.pointer_changed && !after.dirty, "{after:?}");
        assert!(SubmoduleEngine::discard_changes(&app, "libs/lib").unwrap_err().contains("no changes"));
    }

    #[test]
    fn discarding_uncommitted_changes_keeps_the_submodule_on_its_branch() {
        let dir = tempfile::tempdir().unwrap();
        let (app, sub) = app_with_lib(dir.path());
        git(&sub, &["checkout", "-B", "work"]);
        std::fs::write(format!("{}/lib.txt", sub), "dirty\n").unwrap();
        let loss = SubmoduleEngine::pointer_loss(&app, Some("libs/lib"), true).unwrap();
        assert_eq!(loss[0].details, vec!["1 uncommitted change".to_string()]);

        SubmoduleEngine::discard_changes(&app, "libs/lib").unwrap();
        assert_eq!(git(&sub, &["rev-parse", "--abbrev-ref", "HEAD"]), "work");
        assert_eq!(std::fs::read_to_string(format!("{}/lib.txt", sub)).unwrap().replace("\r\n", "\n"), "x\n");
    }

    #[test]
    fn discarding_refuses_a_submodule_whose_git_link_is_broken() {
        let dir = tempfile::tempdir().unwrap();
        let (app, sub) = app_with_lib(dir.path());
        std::fs::write(format!("{}/lib.txt", sub), "dirty\n").unwrap();
        std::fs::write(format!("{}/app.txt", app), "parent edit\n").unwrap();
        ensure_own_repository(&sub, "libs/lib").unwrap();

        // The link points nowhere: Git cannot open the submodule at all.
        let link = std::fs::read_to_string(format!("{}/.git", sub)).unwrap();
        std::fs::write(format!("{}/.git", sub), "gitdir: ../../nowhere\n").unwrap();
        let err = SubmoduleEngine::discard_changes(&app, "libs/lib").unwrap_err();
        // Whichever check stops it first, nothing may be touched.
        assert!(["not a working repository of its own", "not initialized", "no changes", "not a submodule"].iter().any(|m| err.contains(m)), "{err}");
        assert!(ensure_own_repository(&sub, "libs/lib").unwrap_err().contains("not a working repository of its own"));
        assert_eq!(std::fs::read_to_string(format!("{}/lib.txt", sub)).unwrap().replace("\r\n", "\n"), "dirty\n");

        // No link at all: Git falls back to the parent repository, which must stay untouched.
        std::fs::remove_file(format!("{}/.git", sub)).unwrap();
        assert!(ensure_own_repository(&sub, "libs/lib").unwrap_err().contains("not a working repository of its own"));
        let _ = SubmoduleEngine::discard_changes(&app, "libs/lib");
        assert_eq!(std::fs::read_to_string(format!("{}/app.txt", app)).unwrap().replace("\r\n", "\n"), "parent edit\n", "the parent repository was not reset");
        assert!(std::path::Path::new(&app).join("app.txt").exists());
        std::fs::write(format!("{}/.git", sub), link).unwrap();
    }

    #[test]
    fn option_like_path_is_not_an_option() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_str().unwrap();
        git2::Repository::init(dir.path()).unwrap();
        // Without "--", git would treat this as an (unknown) option; with it, it is a pathspec.
        let err = SubmoduleEngine::update_submodules(cwd, Some("--recursive"), false, false).unwrap_err();
        assert!(err.contains("pathspec"), "{err}");
    }
}
