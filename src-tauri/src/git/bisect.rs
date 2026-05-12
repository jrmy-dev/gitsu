use git2::Repository;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BisectStatus {
    pub current_sha: String,
    pub remaining_count: usize,
    pub tested_count: usize,
    pub is_complete: bool,
    pub result_sha: Option<String>,
}

pub fn start_bisect(repo_path: &str, bad_sha: &str, good_sha: &str) -> Result<BisectStatus, String> {
    let repo = Repository::open(repo_path).map_err(|e| e.to_string())?;

    // Remove any existing bisect state
    let bisect_path = repo.path().join("BISECT_START");
    if bisect_path.exists() {
        std::fs::remove_file(&bisect_path).ok();
    }

    // Get the bad commit
    let bad_commit = repo
        .find_commit(git2::Oid::from_str(bad_sha).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;

    // Get the good commit
    let good_commit = repo
        .find_commit(git2::Oid::from_str(good_sha).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;

    // Find commits between good and bad
    let mut revwalk = repo.revwalk().map_err(|e| e.to_string())?;
    revwalk
        .push_head()
        .map_err(|e| e.to_string())?;
    revwalk
        .hide(good_commit.id())
        .map_err(|e| e.to_string())?;

    let mut commits = Vec::new();
    for oid in revwalk {
        if let Ok(oid) = oid {
            if oid == bad_commit.id() {
                commits.push(oid);
                break;
            }
            commits.push(oid);
        }
    }

    if commits.is_empty() {
        return Err("No commits between good and bad".to_string());
    }

    // Find the middle commit
    let mid = commits.len() / 2;
    let current_oid = commits[mid];

    // Mark current bisect status
    let bisect_info = format!("{}|{}|{}", bad_sha, good_sha, current_oid);
    std::fs::write(bisect_path, bisect_info).ok();

    Ok(BisectStatus {
        current_sha: current_oid.to_string(),
        remaining_count: commits.len(),
        tested_count: 0,
        is_complete: false,
        result_sha: None,
    })
}

pub fn bisect_good(repo_path: &str) -> Result<BisectStatus, String> {
    get_bisect_status(repo_path, true)
}

pub fn bisect_bad(repo_path: &str) -> Result<BisectStatus, String> {
    get_bisect_status(repo_path, false)
}

pub fn get_bisect_status(
    repo_path: &str,
    mark_good: bool,
) -> Result<BisectStatus, String> {
    let repo = Repository::open(repo_path).map_err(|e| e.to_string())?;
    let bisect_path = repo.path().join("BISECT_START");

    if !bisect_path.exists() {
        return Err("No bisect in progress".to_string());
    }

    let content = std::fs::read_to_string(&bisect_path).map_err(|e| e.to_string())?;
    let parts: Vec<&str> = content.split('|').collect();

    if parts.len() < 3 {
        return Err("Invalid bisect state".to_string());
    }

    let bad_sha = parts[0];
    let good_sha = parts[1];
    let current_sha = parts[2];

    // Update bisect state based on mark_good
    let new_good = if mark_good { current_sha } else { good_sha };
    let new_bad = if !mark_good { current_sha } else { bad_sha };

    // Find commits between new good and new bad
    let mut revwalk = repo.revwalk().map_err(|e| e.to_string())?;
    revwalk.push_head().map_err(|e| e.to_string())?;

    let good_oid = git2::Oid::from_str(new_good).map_err(|e| e.to_string())?;
    revwalk.hide(good_oid).map_err(|e| e.to_string())?;

    let mut commits = Vec::new();
    for oid in revwalk {
        if let Ok(oid) = oid {
            let commit = repo.find_commit(oid).ok();
            if let Some(c) = commit {
                if c.id().to_string().starts_with(new_bad) || oid.to_string() == new_bad {
                    commits.push(oid);
                    break;
                }
                commits.push(oid);
            }
        }
    }

    if commits.len() <= 1 {
        // Bisect complete - found the bad commit
        std::fs::remove_file(&bisect_path).ok();
        return Ok(BisectStatus {
            current_sha: new_bad.to_string(),
            remaining_count: 0,
            tested_count: 0,
            is_complete: true,
            result_sha: Some(new_bad.to_string()),
        });
    }

    // Find next commit to test
    let mid = commits.len() / 2;
    let next_oid = commits[mid];

    // Update bisect file
    let new_state = format!("{}|{}|{}", new_bad, new_good, next_oid);
    std::fs::write(&bisect_path, new_state).ok();

    Ok(BisectStatus {
        current_sha: next_oid.to_string(),
        remaining_count: commits.len(),
        tested_count: 0,
        is_complete: false,
        result_sha: None,
    })
}

pub fn abort_bisect(repo_path: &str) -> Result<(), String> {
    let repo = Repository::open(repo_path).map_err(|e| e.to_string())?;
    let bisect_path = repo.path().join("BISECT_START");

    if bisect_path.exists() {
        std::fs::remove_file(&bisect_path).map_err(|e| e.to_string())?;
    }

    Ok(())
}
