use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub theme: Theme,
    pub font_size: u32,
    pub compact_mode: bool,
    pub auto_fetch_interval_secs: u32,
    pub default_branch: String,
    pub gpg_sign_commits: bool,
    pub gpg_key_id: Option<String>,
    pub author_name: String,
    pub author_email: String,
    pub ai_provider: Option<String>,
    pub ai_model: Option<String>,
    pub commit_message_template: CommitTemplate,
    pub external_editor: Option<String>,
    pub diff_context_lines: u32,
    pub auto_refresh_on_focus: bool,
    pub confirm_destructive_ops: bool,
    pub show_tips_on_startup: bool,
    /// Shell executable for the integrated terminal; `None` picks a platform default.
    pub terminal_shell: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Theme {
    Dark,
    Light,
    System,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CommitTemplate {
    ConventionalCommits,
    Gitmoji,
    Freeform,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            theme: Theme::Dark,
            font_size: 13,
            compact_mode: false,
            auto_fetch_interval_secs: 600,
            default_branch: "main".to_string(),
            gpg_sign_commits: false,
            gpg_key_id: None,
            author_name: String::new(),
            author_email: String::new(),
            ai_provider: None,
            ai_model: None,
            commit_message_template: CommitTemplate::ConventionalCommits,
            external_editor: None,
            diff_context_lines: 3,
            auto_refresh_on_focus: true,
            confirm_destructive_ops: true,
            show_tips_on_startup: true,
            terminal_shell: None,
        }
    }
}

/// Commit identity for `repo`: Git config `user.name` / `user.email` first, falling back
/// per-field to the author configured in Gitsu settings.
pub fn repo_signature(repo: &git2::Repository) -> Result<git2::Signature<'static>, git2::Error> {
    if let Ok(sig) = repo.signature() {
        return Ok(sig.to_owned());
    }
    let config = repo.config().ok();
    let from_config = |key: &str| {
        config
            .as_ref()
            .and_then(|c| c.get_string(key).ok())
            .filter(|v| !v.trim().is_empty())
    };
    let settings = crate::settings_manager::SettingsManager::load().unwrap_or_default();
    let non_empty = |v: &str| Some(v.trim().to_string()).filter(|v| !v.is_empty());

    let name = from_config("user.name").or_else(|| non_empty(&settings.author_name));
    let email = from_config("user.email").or_else(|| non_empty(&settings.author_email));
    match (name, email) {
        (Some(name), Some(email)) => git2::Signature::now(&name, &email),
        _ => Err(git2::Error::from_str(
            "No commit author configured. Set your name and email in Settings (Author) or run `git config user.name` / `git config user.email`.",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_json_uses_defaults() {
        let s: Settings = serde_json::from_str(r#"{"font_size": 16, "theme": "light"}"#).unwrap();
        assert_eq!(s.font_size, 16);
        assert!(matches!(s.theme, Theme::Light));
        assert_eq!(s.diff_context_lines, 3);
        assert_eq!(s.default_branch, "main");
        assert!(s.terminal_shell.is_none());
    }

    #[test]
    fn unknown_fields_ignored_and_empty_object_loads() {
        let s: Settings = serde_json::from_str(r#"{"some_future_field": 1}"#).unwrap();
        assert_eq!(s.font_size, 13);
    }

    #[test]
    fn signature_prefers_repo_config() {
        let dir = tempfile::tempdir().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        let mut cfg = repo.config().unwrap();
        cfg.set_str("user.name", "Repo User").unwrap();
        cfg.set_str("user.email", "repo@example.com").unwrap();
        let sig = repo_signature(&repo).unwrap();
        assert_eq!(sig.name(), Some("Repo User"));
        assert_eq!(sig.email(), Some("repo@example.com"));
    }
}
