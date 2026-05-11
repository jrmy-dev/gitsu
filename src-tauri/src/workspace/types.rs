use serde::{Deserialize, Serialize};
use crate::git::types::CommitInfo;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub repos: Vec<WorkspaceRepo>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceRepo {
    pub path: String,
    pub name: String,
    pub color: String,
    pub added_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AggregatedCommit {
    pub commit: CommitInfo,
    pub repo_path: String,
    pub repo_name: String,
    pub repo_color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceStats {
    pub total_repos: usize,
    pub commits_today: usize,
    pub repos_with_changes: usize,
}
