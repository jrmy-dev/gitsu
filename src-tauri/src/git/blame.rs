use git2::Repository;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlameLine {
    pub line_number: usize,
    pub sha: String,
    pub author: String,
    pub date: i64,
    pub message: String,
}

pub fn get_blame(
    repo_path: &str,
    file_path: &str,
    sha: Option<&str>,
) -> Result<HashMap<usize, BlameLine>, String> {
    let repo = Repository::open(repo_path).map_err(|e| e.to_string())?;

    // Get the commit object
    let _commit = if let Some(sha_str) = sha {
        repo.find_commit(git2::Oid::from_str(sha_str).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?
    } else {
        repo.head()
            .map_err(|e| e.to_string())?
            .peel_to_commit()
            .map_err(|e| e.to_string())?
    };

    // Get the blame object
    let blame = repo
        .blame_file(std::path::Path::new(file_path), None)
        .map_err(|e| e.to_string())?;

    let mut result = HashMap::new();

    // Iterate through blame hunks
    for hunk in blame.iter() {
        if let Ok(sig) = repo.find_commit(hunk.final_commit_id()) {
            let author = sig
                .author()
                .name()
                .unwrap_or("Unknown")
                .to_string();

            let message = sig
                .message()
                .unwrap_or("")
                .lines()
                .next()
                .unwrap_or("")
                .to_string();

            let line_info = BlameLine {
                line_number: hunk.final_start_line(),
                sha: hunk.final_commit_id().to_string(),
                author,
                date: sig.time().seconds(),
                message,
            };

            // All lines in this hunk have the same blame info
            for i in 0..hunk.lines_in_hunk() {
                let line_num = hunk.final_start_line() + i - 1;
                result.insert(line_num, line_info.clone());
            }
        }
    }

    Ok(result)
}
