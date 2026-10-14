//! Per-repository settings: overrides of global settings for one repository, stored outside
//! the repository in `<config dir>/repo_settings/<hash of the path>.json`.
//!
//! Resolution order: a value set for the repository wins; `None` (or an empty list) follows the
//! global setting (`settings.json`), else the built-in default.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use crate::settings::Settings;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RepoSettings {
    /// The composer's "Skip hooks" default and merges / pulls (`skip_hooks_by_default`).
    pub skip_hooks: Option<bool>,
    /// Commit template file (absolute, `~/…`, or relative to the working tree); replaces
    /// `commit.template` for this repository.
    pub commit_template: Option<String>,
    /// Update the initialized submodules after a checkout or pull; None: Settings
    /// (`submodule_auto_update`).
    pub auto_update_submodules: Option<bool>,
    /// Fetch the initialized submodules after a fetch; None: Settings (`submodule_fetch_recursive`).
    pub fetch_submodules: Option<bool>,
    /// Download the Git LFS objects of the new HEAD after a pull. Default on.
    pub lfs_auto_pull: Option<bool>,
    /// "ff-only", "merge" or "rebase" (`pull_mode`).
    pub pull_mode: Option<String>,
    /// Branches conflict prediction compares with (empty: Settings' target branches, else the
    /// default branch).
    pub conflict_targets: Vec<String>,
    /// `gpg_sign_commits` / `gpg_sign_tags`.
    pub sign_commits: Option<bool>,
    pub sign_tags: Option<bool>,
    /// Left out of the repository management view.
    pub hidden: bool,
}

#[derive(Debug, Serialize, Deserialize)]
struct Stored {
    /// The repository path, so hidden repositories can be listed without knowing them.
    path: String,
    settings: RepoSettings,
}

const PULL_MODES: [&str; 3] = ["ff-only", "merge", "rebase"];

impl RepoSettings {
    /// Drops values that cannot be used (unknown pull mode, blank template, blank targets).
    pub fn normalized(mut self) -> Result<RepoSettings, String> {
        if let Some(mode) = &self.pull_mode {
            if !PULL_MODES.contains(&mode.as_str()) {
                return Err(format!("Unknown pull mode '{}'", mode));
            }
        }
        self.commit_template = self.commit_template.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
        let mut targets: Vec<String> = Vec::new();
        for t in self.conflict_targets.iter().map(|t| t.trim()).filter(|t| !t.is_empty()) {
            if !git2::Reference::is_valid_name(&format!("refs/heads/{}", t)) {
                return Err(format!("'{}' is not a valid branch name", t));
            }
            if !targets.iter().any(|x| x == t) {
                targets.push(t.to_string());
            }
        }
        self.conflict_targets = targets;
        Ok(self)
    }

    /// The global settings with this repository's overrides applied.
    pub fn apply(&self, mut global: Settings) -> Settings {
        if let Some(v) = self.skip_hooks {
            global.skip_hooks_by_default = v;
        }
        if let Some(v) = &self.pull_mode {
            global.pull_mode = v.clone();
        }
        if let Some(v) = self.sign_commits {
            global.gpg_sign_commits = v;
        }
        if let Some(v) = self.sign_tags {
            global.gpg_sign_tags = v;
        }
        global
    }

    pub fn lfs_auto_pull(&self) -> bool {
        self.lfs_auto_pull.unwrap_or(true)
    }
}

fn file_in(dir: &Path, repo_path: &str) -> PathBuf {
    use sha2::{Digest, Sha256};
    let key = crate::repo_manager::path_key(repo_path);
    let digest = Sha256::digest(key.as_bytes());
    let name: String = digest.iter().take(12).map(|b| format!("{:02x}", b)).collect();
    dir.join(format!("{}.json", name))
}

fn read_stored(file: &Path) -> Option<Stored> {
    let text = std::fs::read_to_string(file).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn load_in(dir: &Path, repo_path: &str) -> RepoSettings {
    let key = crate::repo_manager::path_key(repo_path);
    read_stored(&file_in(dir, repo_path))
        .filter(|s| crate::repo_manager::path_key(&s.path) == key)
        .map(|s| s.settings)
        .unwrap_or_default()
}

/// Saves (or, when everything follows the global settings, removes) the repository's file.
pub fn save_in(dir: &Path, repo_path: &str, settings: RepoSettings) -> Result<RepoSettings, String> {
    let settings = settings.normalized()?;
    let file = file_in(dir, repo_path);
    if settings == RepoSettings::default() {
        return match std::fs::remove_file(&file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Cannot remove {}: {}", file.display(), e)),
            _ => Ok(settings),
        };
    }
    let stored = Stored { path: repo_path.to_string(), settings };
    let json = serde_json::to_string_pretty(&stored).map_err(|e| e.to_string())?;
    crate::settings_manager::write_atomic(&file, &json)?;
    Ok(stored.settings)
}

/// Paths of the repositories hidden from the repository management view.
pub fn hidden_in(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| read_stored(&e.path()))
        .filter(|s| s.settings.hidden)
        .map(|s| s.path)
        .collect()
}

fn dir() -> Result<PathBuf, String> {
    crate::settings_manager::config_file("repo_settings")
}

pub fn load(repo_path: &str) -> RepoSettings {
    dir().map(|d| load_in(&d, repo_path)).unwrap_or_default()
}

pub fn save(repo_path: &str, settings: RepoSettings) -> Result<RepoSettings, String> {
    save_in(&dir()?, repo_path, settings)
}

pub fn hidden() -> Vec<String> {
    dir().map(|d| hidden_in(&d)).unwrap_or_default()
}

/// Global settings with the overrides of the repository at `repo_path`, and those overrides.
pub fn effective(repo_path: &str) -> (Settings, RepoSettings) {
    let repo = load(repo_path);
    let global = crate::settings_manager::SettingsManager::load().unwrap_or_default();
    (repo.apply(global), repo)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repository_values_win_and_none_follows_global() {
        let global = Settings { skip_hooks_by_default: true, pull_mode: "rebase".into(), gpg_sign_commits: true, ..Settings::default() };
        let none = RepoSettings::default();
        let s = none.apply(global.clone());
        assert!(s.skip_hooks_by_default && s.gpg_sign_commits && !s.gpg_sign_tags);
        assert_eq!(s.pull_mode, "rebase");
        assert!(none.lfs_auto_pull(), "built-in default");

        let repo = RepoSettings {
            skip_hooks: Some(false),
            pull_mode: Some("ff-only".into()),
            sign_commits: Some(false),
            sign_tags: Some(true),
            lfs_auto_pull: Some(false),
            ..Default::default()
        };
        let s = repo.apply(global);
        assert!(!s.skip_hooks_by_default && !s.gpg_sign_commits && s.gpg_sign_tags);
        assert_eq!(s.pull_mode, "ff-only");
        assert!(!repo.lfs_auto_pull());
    }

    #[test]
    fn persistence_per_repository_and_hidden_listing() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path().join("repo_settings");
        assert_eq!(load_in(&d, "C:/repos/a"), RepoSettings::default());

        let saved = save_in(&d, "C:/repos/a", RepoSettings {
            commit_template: Some("  .gitmessage ".into()),
            conflict_targets: vec![" main ".into(), "".into(), "main".into(), "release/2.0".into()],
            hidden: true,
            ..Default::default()
        })
        .unwrap();
        assert_eq!(saved.commit_template.as_deref(), Some(".gitmessage"));
        assert_eq!(saved.conflict_targets, vec!["main".to_string(), "release/2.0".to_string()]);
        assert_eq!(load_in(&d, "C:/repos/a"), saved);
        assert_eq!(load_in(&d, "C:/repos/b"), RepoSettings::default(), "other repositories are not affected");
        save_in(&d, "C:/repos/b", RepoSettings { pull_mode: Some("merge".into()), ..Default::default() }).unwrap();
        assert_eq!(hidden_in(&d), vec!["C:/repos/a".to_string()]);

        assert!(save_in(&d, "C:/repos/a", RepoSettings { pull_mode: Some("squash".into()), ..Default::default() }).is_err());
        assert_eq!(load_in(&d, "C:/repos/a"), saved, "a refused save keeps the file");

        // Back to all-default: the file goes away.
        save_in(&d, "C:/repos/a", RepoSettings::default()).unwrap();
        assert!(hidden_in(&d).is_empty());
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1);
    }

    #[test]
    fn unknown_fields_and_partial_files_load() {
        let s: RepoSettings = serde_json::from_str(r#"{"pull_mode":"rebase","future":1}"#).unwrap();
        assert_eq!(s.pull_mode.as_deref(), Some("rebase"));
        assert!(s.skip_hooks.is_none() && !s.hidden);
    }
}
