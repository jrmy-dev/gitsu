use super::types::*;

#[allow(dead_code)]
pub struct RepoCache;

#[allow(dead_code)]
impl RepoCache {
    pub fn new() -> Self {
        RepoCache
    }

    pub fn get_commits(&self, _repo_path: &str) -> Option<Vec<CommitInfo>> {
        // TODO: Cache logic
        None
    }

    pub fn set_commits(&mut self, _repo_path: String, _commits: Vec<CommitInfo>) {
        // TODO
    }
}
