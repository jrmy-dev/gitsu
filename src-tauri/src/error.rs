// Future: migrate git commands to use GitsuError for consistent error handling
use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Serialize, Error)]
pub enum GitsuError {
    #[error("Git error: {0}")]
    Git(String),

    #[error("Repository not found at {0}")]
    RepoNotFound(String),

    #[error("No commits in repository")]
    NoCommits,

    #[error("Detached HEAD")]
    DetachedHead,

    #[error("Network error: {0}")]
    Network(String),

    #[error("API error: {0}")]
    Api(String),

    #[error("Request timed out")]
    Timeout,

    #[error("File not found: {0}")]
    FileNotFound(String),

    #[error("Permission denied: {0}")]
    PermissionDenied(String),

    #[error("{0}")]
    Other(String),
}

impl GitsuError {
    pub fn user_message(&self) -> String {
        match self {
            GitsuError::Git(msg) => {
                if msg.contains("not found") {
                    "Repository not found. Check the path.".to_string()
                } else if msg.contains("permission denied") {
                    "Permission denied. Check folder permissions.".to_string()
                } else {
                    format!("Git error: {}", msg)
                }
            }
            GitsuError::Network(_) => "Network error. Check your connection.".to_string(),
            GitsuError::Timeout => "Request timed out. Try again.".to_string(),
            _ => self.to_string(),
        }
    }
}

impl From<GitsuError> for String {
    fn from(e: GitsuError) -> String {
        e.user_message()
    }
}
