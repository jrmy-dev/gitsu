use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub theme: Theme,
    pub font_size: u32,
    pub compact_mode: bool,
    pub auto_fetch_interval_secs: u32,
    pub default_branch: String,
    pub gpg_sign_commits: bool,
    /// Annotated tags created in Gitsu are signed (like `tag.gpgSign`).
    pub gpg_sign_tags: bool,
    pub gpg_key_id: Option<String>,
    pub author_name: String,
    pub author_email: String,
    pub ai_provider: Option<String>,
    pub ai_model: Option<String>,
    pub commit_message_template: CommitTemplate,
    /// External editor: a detected editor id ("vscode", "jetbrains:idea"…) or "custom".
    pub external_editor: Option<String>,
    /// Custom editor command (`$REPO`, `$FILE`, `$LINE`), run without a shell.
    pub external_editor_command: String,
    /// External terminal: a detected terminal id or "custom"; none uses the first detected one.
    pub external_terminal: Option<String>,
    /// Custom terminal command (`$REPO`).
    pub external_terminal_command: String,
    /// Diff tool: "git-config" (Git's `diff.tool`), a Git tool name ("meld", "bc"…) or "custom".
    pub diff_tool: Option<String>,
    /// Custom diff command (`$LOCAL`, `$REMOTE`, `$MERGED`, `$FILE`).
    pub diff_tool_command: String,
    /// Merge tool: "git-config" (Git's `merge.tool`), a Git tool name or "custom".
    pub merge_tool: Option<String>,
    /// Custom merge command (`$BASE`, `$LOCAL`, `$REMOTE`, `$MERGED`).
    pub merge_tool_command: String,
    pub diff_context_lines: u32,
    pub auto_refresh_on_focus: bool,
    pub confirm_destructive_ops: bool,
    pub show_tips_on_startup: bool,
    /// Shell executable for the integrated terminal; `None` picks a platform default.
    pub terminal_shell: Option<String>,
    /// The composer's "Skip hooks" option starts on.
    pub skip_hooks_by_default: bool,
    /// Lines starting with the comment character (commit templates) are removed before committing.
    pub strip_comment_lines: bool,
    /// Predict conflicts of the current branch with its upstream and targets (status bar).
    pub conflict_prediction: bool,
    /// Branches the current branch is compared with, comma-separated; empty: the remote's
    /// default branch, else main / master / develop.
    pub conflict_prediction_targets: String,
    /// Offer the keys of the running SSH agent (Pageant / OpenSSH agent / ssh-agent).
    pub use_ssh_agent: bool,
    /// Private key tried before the agent and `~/.ssh/id_*`; its public key is `<path>.pub`.
    pub ssh_private_key: Option<String>,
    /// Ask the Git credential helper for HTTPS credentials, and let "Remember" store them there.
    pub use_credential_helper: bool,
    /// Offer Windows integrated authentication (NTLM / Kerberos, the signed-in account) to
    /// HTTPS servers that ask for it. Off: any server could otherwise request it.
    pub use_integrated_auth: bool,
    /// How Pull integrates a diverged upstream: "ff-only", "merge" or "rebase".
    pub pull_mode: String,
    /// Stash tracked changes before a pull and restore them after.
    pub pull_autostash: bool,
    /// Fetch and Pull fetch every remote, not only the upstream's.
    pub fetch_all_remotes: bool,
    /// Prune remote branches deleted on the server when fetching; `None` follows `fetch.prune`.
    pub prune_on_fetch: Option<bool>,
    /// Self-hosted GitHub / GitLab / Bitbucket servers, for links to commits and files.
    pub hosting_hosts: Vec<crate::providers::links::HostingHost>,
    /// How dates are shown: "relative", "date", "datetime", "iso" or "custom".
    pub date_format: String,
    /// Pattern of the "custom" date format (`YYYY-MM-DD HH:mm`…).
    pub date_format_custom: String,
    /// Toolbar captions: "auto" (wide windows), "on" or "off".
    pub toolbar_labels: String,
    /// "bottom-right", "bottom-left", "top-right" or "top-left".
    pub toast_position: String,
    /// Spell checking in commit and tag messages.
    pub commit_spellcheck: bool,
    /// Legacy flag, read only to migrate profiles that predate `motion`.
    pub reduce_motion: bool,
    /// "system" (follow the OS), "on" or "off"; None until the user picks one.
    pub motion: Option<String>,
    /// Interface zoom in percent.
    pub ui_scale: u32,
    /// OS notification when a long operation ends while the window is in the background.
    pub notify_background_ops: bool,
    /// Look for a newer Gitsu shortly after startup and every 6 hours.
    pub check_for_updates: bool,
    /// Keep tabs of worktrees of the same repository next to each other, visually grouped.
    pub group_worktree_tabs: bool,
    /// User key bindings by action id, replacing that action's defaults; an empty list unbinds it.
    pub key_bindings: BTreeMap<String, Vec<String>>,
    /// Syntax highlighting in diffs, file, blame and editor views.
    pub syntax_highlighting: bool,
    /// Font of code views; empty uses the app's monospace font.
    pub editor_font_family: String,
    pub editor_font_size: u32,
    pub editor_tab_size: u32,
    pub editor_line_numbers: bool,
    /// Default word wrap of diffs and file views.
    pub editor_word_wrap: bool,
    /// Line ending for files that have none yet: "auto" (platform), "lf" or "crlf".
    pub editor_eol: String,
    /// Commits loaded when the graph opens (more are loaded on demand).
    pub graph_initial_commits: u32,
    /// Load the next commits while scrolling near the end of the graph.
    pub graph_lazy_loading: bool,
    /// Author avatars: "blobatar" (generated locally from the e-mail address) or "initials".
    pub avatar_style: String,
    /// One row per other worktree with uncommitted changes.
    pub graph_worktree_wip: bool,
    /// Integrated terminal font; empty uses the app's monospace font.
    pub terminal_font_family: String,
    pub terminal_font_size: f32,
    pub terminal_line_height: f32,
    /// "block", "underline" or "bar".
    pub terminal_cursor_style: String,
    /// Lines kept above the screen per session.
    pub terminal_scrollback: u32,
    /// Terminal sessions without keyboard focus are drawn dimmed.
    pub terminal_dim_unfocused: bool,
    /// Completion popup for `git …` command lines typed in the terminal.
    pub terminal_git_autocomplete: bool,
    /// Agent preselected for new agent sessions: an agent id ("claude", "codex"…) or "custom".
    pub agent_default: String,
    /// Custom agent: program, and its arguments as one line (quotes group words).
    pub agent_custom_command: String,
    pub agent_custom_args: String,
    /// Update initialized submodules after a checkout or pull (a repository can override it).
    pub submodule_auto_update: bool,
    /// Fetch initialized submodules after fetching the repository (a repository can override it).
    pub submodule_fetch_recursive: bool,
    /// Delete the `.orig` backup an external merge tool leaves next to a file once it is resolved.
    pub delete_orig_after_merge: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Theme {
    Dark,
    Light,
    System,
    // Colour palettes over the dark or light base (see `src/styles/palettes.css`).
    Nord,
    Dracula,
    TokyoNight,
    GruvboxDark,
    CatppuccinMocha,
    CatppuccinLatte,
    GruvboxLight,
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
            theme: Theme::System,
            font_size: 13,
            compact_mode: false,
            auto_fetch_interval_secs: 600,
            default_branch: "main".to_string(),
            gpg_sign_commits: false,
            gpg_sign_tags: false,
            gpg_key_id: None,
            author_name: String::new(),
            author_email: String::new(),
            ai_provider: None,
            ai_model: None,
            commit_message_template: CommitTemplate::ConventionalCommits,
            external_editor: None,
            external_editor_command: String::new(),
            external_terminal: None,
            external_terminal_command: String::new(),
            diff_tool: None,
            diff_tool_command: String::new(),
            merge_tool: None,
            merge_tool_command: String::new(),
            diff_context_lines: 3,
            auto_refresh_on_focus: true,
            confirm_destructive_ops: true,
            show_tips_on_startup: true,
            terminal_shell: None,
            skip_hooks_by_default: false,
            strip_comment_lines: true,
            conflict_prediction: true,
            conflict_prediction_targets: String::new(),
            use_ssh_agent: true,
            ssh_private_key: None,
            use_credential_helper: true,
            use_integrated_auth: false,
            pull_mode: "merge".to_string(),
            pull_autostash: false,
            fetch_all_remotes: false,
            prune_on_fetch: None,
            hosting_hosts: Vec::new(),
            date_format: "relative".to_string(),
            date_format_custom: String::new(),
            toolbar_labels: "auto".to_string(),
            toast_position: "bottom-right".to_string(),
            commit_spellcheck: true,
            reduce_motion: false,
            motion: None,
            ui_scale: 100,
            notify_background_ops: true,
            check_for_updates: true,
            group_worktree_tabs: true,
            key_bindings: BTreeMap::new(),
            syntax_highlighting: true,
            editor_font_family: String::new(),
            editor_font_size: 12,
            editor_tab_size: 4,
            editor_line_numbers: true,
            editor_word_wrap: false,
            editor_eol: "auto".to_string(),
            graph_initial_commits: 2000,
            graph_lazy_loading: true,
            avatar_style: "blobatar".to_string(),
            graph_worktree_wip: true,
            terminal_font_family: String::new(),
            terminal_font_size: 12.5,
            terminal_line_height: 1.35,
            terminal_cursor_style: "block".to_string(),
            terminal_scrollback: 5000,
            terminal_dim_unfocused: true,
            terminal_git_autocomplete: true,
            agent_default: "claude".to_string(),
            agent_custom_command: String::new(),
            agent_custom_args: String::new(),
            submodule_auto_update: false,
            submodule_fetch_recursive: false,
            delete_orig_after_merge: true,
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
        let fresh: Settings = serde_json::from_str("{}").unwrap();
        assert!(matches!(fresh.theme, Theme::System));
        assert_eq!(s.diff_context_lines, 3);
        assert_eq!(s.default_branch, "main");
        assert!(s.terminal_shell.is_none());
        assert!(!s.skip_hooks_by_default);
        assert!(s.strip_comment_lines);
        assert!(s.conflict_prediction && s.conflict_prediction_targets.is_empty());
        assert!(s.use_ssh_agent && s.use_credential_helper);
        assert!(!s.use_integrated_auth);
        assert!(s.ssh_private_key.is_none());
        assert!(!s.gpg_sign_tags);
        assert_eq!(s.pull_mode, "merge");
        assert!(!s.pull_autostash && !s.fetch_all_remotes);
        assert_eq!(s.prune_on_fetch, None);
        assert_eq!(s.date_format, "relative");
        assert_eq!(s.toolbar_labels, "auto");
        assert!(s.commit_spellcheck && !s.reduce_motion);
        assert!(s.motion.is_none());
        assert_eq!(s.ui_scale, 100);
        assert!(s.notify_background_ops && s.check_for_updates);
        assert!(s.group_worktree_tabs);
        assert!(s.key_bindings.is_empty());
        assert!(s.syntax_highlighting);
        assert_eq!((s.editor_font_size, s.editor_tab_size), (12, 4));
        assert!(s.editor_line_numbers && !s.editor_word_wrap);
        assert_eq!(s.editor_eol, "auto");
        assert_eq!(s.graph_initial_commits, 2000);
        assert!(s.graph_lazy_loading && s.graph_worktree_wip);
        assert_eq!(s.avatar_style, "blobatar");
        assert_eq!((s.terminal_font_size, s.terminal_line_height, s.terminal_scrollback), (12.5, 1.35, 5000));
        assert_eq!(s.terminal_cursor_style, "block");
        assert!(s.terminal_font_family.is_empty() && s.terminal_dim_unfocused && s.terminal_git_autocomplete);
        assert_eq!(s.agent_default, "claude");
        assert!(s.agent_custom_command.is_empty() && s.agent_custom_args.is_empty());
    }

    #[test]
    fn key_bindings_round_trip() {
        let s: Settings = serde_json::from_str(
            r#"{"key_bindings": {"fetch": ["Mod+Alt+F"], "push": []}, "group_worktree_tabs": false}"#,
        )
        .unwrap();
        assert_eq!(s.key_bindings["fetch"], vec!["Mod+Alt+F".to_string()]);
        assert!(s.key_bindings["push"].is_empty());
        assert!(!s.group_worktree_tabs);
        let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        assert_eq!(back.key_bindings, s.key_bindings);
    }

    #[test]
    fn motion_round_trips_next_to_legacy_flag() {
        let s: Settings = serde_json::from_str(r#"{"reduce_motion": true}"#).unwrap();
        assert!(s.reduce_motion && s.motion.is_none());
        let s: Settings = serde_json::from_str(r#"{"motion": "off"}"#).unwrap();
        assert_eq!(s.motion.as_deref(), Some("off"));
        let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        assert_eq!(back.motion.as_deref(), Some("off"));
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
