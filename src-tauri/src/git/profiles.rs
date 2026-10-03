use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use crate::git::types::{GitError, GitResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitProfile {
    pub id: String,
    pub name: String,
    pub email: String,
    pub sign_with_gpg: bool,
    pub gpg_key_id: Option<String>,
}

fn profiles_path() -> GitResult<PathBuf> {
    crate::settings_manager::config_file("profiles.json").map_err(GitError::Git)
}

pub fn get_profiles() -> GitResult<Vec<GitProfile>> {
    read_profiles(&profiles_path()?)
}

fn read_profiles(path: &Path) -> GitResult<Vec<GitProfile>> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let content = std::fs::read_to_string(path).map_err(GitError::Io)?;
    serde_json::from_str(&content).map_err(|e| GitError::Git(e.to_string()))
}

/// Read-modify-write under the per-file lock so concurrent saves never drop a profile.
fn update_profiles(f: impl FnOnce(&mut Vec<GitProfile>)) -> GitResult<()> {
    update_profiles_at(&profiles_path()?, f)
}

fn update_profiles_at(path: &Path, f: impl FnOnce(&mut Vec<GitProfile>)) -> GitResult<()> {
    let lock = crate::settings_manager::file_lock(path);
    let _guard = crate::util::lock(&lock);
    let mut profiles = read_profiles(path)?;
    f(&mut profiles);
    let content = serde_json::to_string_pretty(&profiles)
        .map_err(|e| GitError::Git(e.to_string()))?;
    crate::settings_manager::write_atomic_locked(path, &content).map_err(GitError::Git)
}

pub fn save_profile(profile: GitProfile) -> GitResult<()> {
    update_profiles(|profiles| {
        if let Some(existing) = profiles.iter_mut().find(|p| p.id == profile.id) {
            *existing = profile;
        } else {
            profiles.push(profile);
        }
    })
}

pub fn delete_profile(id: &str) -> GitResult<()> {
    update_profiles(|profiles| profiles.retain(|p| p.id != id))
}

pub fn apply_profile(repo_path: &str, profile_id: &str) -> GitResult<()> {
    let profiles = get_profiles()?;
    let profile = profiles
        .iter()
        .find(|p| p.id == profile_id)
        .ok_or_else(|| GitError::Git(format!("Profile '{}' not found", profile_id)))?;
    run_git_config(repo_path, "user.name", &profile.name)?;
    run_git_config(repo_path, "user.email", &profile.email)?;
    if profile.sign_with_gpg {
        run_git_config(repo_path, "commit.gpgsign", "true")?;
        if let Some(key) = &profile.gpg_key_id {
            run_git_config(repo_path, "user.signingkey", key)?;
        }
    } else {
        run_git_config(repo_path, "commit.gpgsign", "false")?;
    }
    Ok(())
}

fn run_git_config(repo_path: &str, key: &str, value: &str) -> GitResult<()> {
    if value.starts_with('-') {
        return Err(GitError::Git(format!("Invalid config value: '{}'", value)));
    }
    crate::util::run_git(repo_path, &["config", "--local", key, value])
        .map(|_| ())
        .map_err(GitError::Git)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concurrent_saves_keep_every_profile() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("profiles.json");
        let handles: Vec<_> = (0..16)
            .map(|i| {
                let path = path.clone();
                std::thread::spawn(move || {
                    update_profiles_at(&path, |profiles| {
                        profiles.push(GitProfile {
                            id: i.to_string(),
                            name: format!("n{i}"),
                            email: format!("{i}@x"),
                            sign_with_gpg: false,
                            gpg_key_id: None,
                        })
                    })
                    .unwrap();
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(read_profiles(&path).unwrap().len(), 16);
    }
}
