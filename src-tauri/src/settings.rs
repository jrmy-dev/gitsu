use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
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
        }
    }
}
