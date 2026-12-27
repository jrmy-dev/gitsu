use crate::util::truncate_str;

pub enum CommitTemplate {
    Conventional,
    Gitmoji,
    Freeform,
}

impl CommitTemplate {
    pub fn from_str(s: &str) -> Self {
        match s {
            "gitmoji" => Self::Gitmoji,
            "freeform" => Self::Freeform,
            _ => Self::Conventional,
        }
    }
}

/// The message format the commit-format setting asks for, shared by commit messages and Compose commits.
pub fn format_instruction(template: CommitTemplate) -> &'static str {
    match template {
        CommitTemplate::Conventional => {
            "Format: type(scope): description — where type is one of feat/fix/refactor/docs/test/chore/style/perf. Example: feat(diff): add syntax highlighting"
        }
        CommitTemplate::Gitmoji => {
            "Start with a relevant emoji then a space then the description. Examples: ✨ Add syntax highlighting  🐛 Fix scroll position  📝 Update README"
        }
        CommitTemplate::Freeform => {
            "Write a clear, descriptive message in imperative mood (no period at end)."
        }
    }
}

/// `budget`: bytes of diff kept (the AI input limit).
pub fn commit_prompt(diff: &str, recent: &[String], template: CommitTemplate, budget: usize) -> (String, String) {
    let format_instruction = format_instruction(template);

    let system = format!(
        "You are a Git commit message expert. {format_instruction}\n\
         Reply with ONLY the commit message — one line, no quotes, no explanation."
    );

    let context = if recent.is_empty() {
        String::new()
    } else {
        format!("Recent commits for style context:\n{}\n\n", recent.join("\n"))
    };

    let (diff_trimmed, _) = fit(diff, budget);
    let user = format!("{context}Staged diff:\n{diff_trimmed}");

    (system, user)
}

pub fn pr_summary_prompt(commits: &[String], diff_summary: &str, budget: usize) -> (String, String) {
    let system = "You are a technical writer creating GitHub PR descriptions. \
                  Reply with ONLY the markdown, no preamble.".to_string();

    let (diff_trimmed, _) = fit(diff_summary, budget);
    let user = format!(
        "Generate a GitHub PR description for these commits:\n{}\n\nChanges:\n{}\n\n\
         Format:\n## Summary\n(2–3 sentences)\n\n## Changes\n- bullets\n\n## Testing\n(brief notes)",
        commits.join("\n"),
        diff_trimmed
    );

    (system, user)
}

pub fn changelog_prompt(commits: &[String]) -> (String, String) {
    let system = "You are a technical writer creating changelog entries. \
                  Reply with ONLY the markdown, no preamble.".to_string();

    // Full messages of a long range can be huge: keep the prompt within a sane token budget.
    let joined = commits.join("\n");
    let user = format!(
        "Generate a changelog entry from these commits.\n{}\n\n\
         Format with sections ### Features / ### Bug Fixes / ### Other — skip empty sections. \
         Past tense. Bullet points.",
        truncate_str(&joined, 8000)
    );

    (system, user)
}

/// `text` cut to `budget` bytes (on a char boundary) and whether it was cut.
pub fn fit(text: &str, budget: usize) -> (String, bool) {
    if text.len() <= budget {
        return (text.to_string(), false);
    }
    (format!("{}
[… truncated to fit the input limit …]
", truncate_str(text, budget)), true)
}

/// Explanation of commits, a stash, working changes or a branch, as Markdown.
pub fn explain_prompt(subject: &str, content: &str, budget: usize) -> (String, String, bool) {
    let system = "You are a senior software engineer explaining Git changes to a teammate.                   Answer in Markdown: a short summary paragraph first, then the notable changes as bullet points                   grouped by area, then anything risky or worth reviewing (omit that section when there is nothing).                   Explain the intent, not line-by-line edits. Never invent changes that are not in the input."
        .to_string();
    let (body, truncated) = fit(content, budget);
    (system, format!("Explain {subject}.

{body}"), truncated)
}

/// One-line description of the changes about to be stashed.
pub fn stash_prompt(diff: &str, budget: usize) -> (String, String, bool) {
    let system = "You write short descriptions for Git stashes, so the user recognizes the work later.                   Reply with ONLY the description: one line, under 72 characters, no quotes, no trailing period."
        .to_string();
    let (body, truncated) = fit(diff, budget);
    (system, format!("Changes being stashed:
{body}"), truncated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_commit_prompt_conventional() {
        let diff = "diff --git a/src/main.rs b/src/main.rs\n+fn hello() {}";
        let recent = vec!["feat: add login".to_string()];
        let (system, user) = commit_prompt(diff, &recent, CommitTemplate::Conventional, 6000);
        assert!(system.contains("type(scope)"));
        assert!(user.contains("feat: add login"));
        assert!(user.contains("fn hello()"));
    }

    #[test]
    fn test_commit_prompt_truncates_large_diff() {
        let big_diff = "x".repeat(10_000);
        let (_, user) = commit_prompt(&big_diff, &[], CommitTemplate::Freeform, 6000);
        assert!(user.len() < 7000);
    }

    #[test]
    fn test_prompts_truncate_multibyte_without_panic() {
        // 'é' is 2 bytes: byte 6000 / 4000 falls inside a char when prefixed by one ASCII byte.
        let diff = format!("x{}", "é".repeat(5000));
        let (_, user) = commit_prompt(&diff, &[], CommitTemplate::Conventional, 6000);
        assert!(user.len() < 6100);
        let (_, user) = pr_summary_prompt(&["c".to_string()], &diff, 4000);
        assert!(user.len() < 4300);
    }

    #[test]
    fn test_changelog_prompt_truncates_long_ranges() {
        let commits: Vec<String> = (0..2000).map(|i| format!("feat: change number {i} with é")).collect();
        let (_, user) = changelog_prompt(&commits);
        assert!(user.len() < 8300, "{}", user.len());
        assert!(user.contains("change number 0 "));
    }

    #[test]
    fn test_changelog_prompt() {
        let commits = vec!["feat: add search".to_string(), "fix: crash on empty repo".to_string()];
        let (_, user) = changelog_prompt(&commits);
        assert!(user.contains("feat: add search"));
        assert!(user.contains("fix: crash"));
    }

    #[test]
    fn fit_marks_truncation_on_char_boundary() {
        let (t, cut) = fit("abc", 10);
        assert_eq!((t.as_str(), cut), ("abc", false));
        let (t, cut) = fit(&"é".repeat(100), 51);
        assert!(cut && t.starts_with(&"é".repeat(25)) && t.contains("truncated"));
    }

    #[test]
    fn explain_and_stash_prompts_respect_budget() {
        let big = "x".repeat(50_000);
        let (system, user, cut) = explain_prompt("commit abc", &big, 1000);
        assert!(system.contains("Markdown"));
        assert!(user.starts_with("Explain commit abc."));
        assert!(cut && user.len() < 1200, "{}", user.len());
        let (_, user, cut) = stash_prompt("diff", 1000);
        assert!(!cut && user.contains("diff"));
    }
}
