use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use crate::git::types::{GitError, GitResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitProfile {
    pub id: String,
    pub name: String,
    pub email: String,
    pub sign_with_gpg: bool,
    pub gpg_key_id: Option<String>,
}

fn profiles_path() -> PathBuf {
    let mut p = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    p.push(".gitsu");
    p.push("profiles.json");
    p
}

pub fn get_profiles() -> GitResult<Vec<GitProfile>> {
    let path = profiles_path();
    if !path.exists() {
        return Ok(Vec::new());
    }
    let content = std::fs::read_to_string(&path).map_err(GitError::Io)?;
    serde_json::from_str(&content).map_err(|e| GitError::Git(e.to_string()))
}

pub fn save_profile(profile: GitProfile) -> GitResult<()> {
    let mut profiles = get_profiles()?;
    if let Some(existing) = profiles.iter_mut().find(|p| p.id == profile.id) {
        *existing = profile;
    } else {
        profiles.push(profile);
    }
    write_profiles(&profiles)
}

pub fn delete_profile(id: &str) -> GitResult<()> {
    let mut profiles = get_profiles()?;
    profiles.retain(|p| p.id != id);
    write_profiles(&profiles)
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
    let out = std::process::Command::new("git")
        .args(["config", "--local", key, value])
        .current_dir(repo_path)
        .output()
        .map_err(GitError::Io)?;
    if !out.status.success() {
        return Err(GitError::Git(
            String::from_utf8_lossy(&out.stderr).into_owned(),
        ));
    }
    Ok(())
}

fn write_profiles(profiles: &[GitProfile]) -> GitResult<()> {
    let path = profiles_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(GitError::Io)?;
    }
    let content = serde_json::to_string_pretty(profiles)
        .map_err(|e| GitError::Git(e.to_string()))?;
    std::fs::write(&path, content).map_err(GitError::Io)
}
