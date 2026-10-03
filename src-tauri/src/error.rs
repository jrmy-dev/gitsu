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

/// Converts any error into a message fit for the UI: no libgit2 `; class=..; code=..` suffix,
/// no redundant "Git error: " prefix.
pub fn user_error(e: impl std::fmt::Display) -> String {
    clean_error_message(&e.to_string())
}

pub fn clean_error_message(msg: &str) -> String {
    let mut s = msg.trim();
    if let Some(i) = s.find("; class=") {
        s = s[..i].trim_end();
    }
    while let Some(rest) = s.strip_prefix("Git error: ") {
        s = rest;
    }
    if s.is_empty() {
        "Unknown error".to_string()
    } else {
        redact_url_credentials(s)
    }
}

/// Kept here so error formatting and its callers share one implementation.
pub fn redact_url_credentials(s: &str) -> String {
    crate::util::redact_url_credentials(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_libgit2_noise() {
        let raw = "Git error: could not find repository at 'C:/x'; class=Repository (6); code=NotFound (-3)";
        assert_eq!(clean_error_message(raw), "could not find repository at 'C:/x'");
    }

    #[test]
    fn git2_error_display_is_cleaned() {
        let err = git2::Repository::open("Z:/definitely/not/a/repo/gitsu").err().unwrap();
        let msg = user_error(err);
        assert!(!msg.contains("class="), "{msg}");
        assert!(!msg.contains("code="), "{msg}");
    }

    #[test]
    fn url_credentials_are_redacted() {
        assert_eq!(
            redact_url_credentials("failed to fetch 'https://user:ghp_secret@github.com/a/b.git': 401"),
            "failed to fetch 'https://github.com/a/b.git': 401"
        );
        assert_eq!(redact_url_credentials("ssh://git@host:22/x"), "ssh://host:22/x");
        assert_eq!(redact_url_credentials("no url here"), "no url here");
        assert_eq!(
            clean_error_message("Push to 'origin' failed: https://tok@gitlab.com/x; class=Net (12)"),
            "Push to 'origin' failed: https://gitlab.com/x"
        );
    }

    #[test]
    fn credentials_in_urls_are_redacted() {
        let raw = "failed to resolve address for https://me:tok@github.com/o/r.git; class=Net (12)";
        assert_eq!(clean_error_message(raw), "failed to resolve address for https://github.com/o/r.git");
    }

    #[test]
    fn plain_messages_untouched() {
        assert_eq!(clean_error_message("Repo 'x' not found"), "Repo 'x' not found");
        assert_eq!(clean_error_message("  "), "Unknown error");
    }
}
