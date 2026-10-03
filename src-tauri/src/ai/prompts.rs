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

pub fn commit_prompt(diff: &str, recent: &[String], template: CommitTemplate) -> (String, String) {
    let format_instruction = match template {
        CommitTemplate::Conventional => {
            "Format: type(scope): description — where type is one of feat/fix/refactor/docs/test/chore/style/perf. Example: feat(diff): add syntax highlighting"
        }
        CommitTemplate::Gitmoji => {
            "Start with a relevant emoji then a space then the description. Examples: ✨ Add syntax highlighting  🐛 Fix scroll position  📝 Update README"
        }
        CommitTemplate::Freeform => {
            "Write a clear, descriptive message in imperative mood (no period at end)."
        }
    };

    let system = format!(
        "You are a Git commit message expert. {format_instruction}\n\
         Reply with ONLY the commit message — one line, no quotes, no explanation."
    );

    let context = if recent.is_empty() {
        String::new()
    } else {
        format!("Recent commits for style context:\n{}\n\n", recent.join("\n"))
    };

    // Truncate diff to keep tokens reasonable
    let diff_trimmed = truncate_str(diff, 6000);
    let user = format!("{context}Staged diff:\n{diff_trimmed}");

    (system, user)
}

pub fn pr_summary_prompt(commits: &[String], diff_summary: &str) -> (String, String) {
    let system = "You are a technical writer creating GitHub PR descriptions. \
                  Reply with ONLY the markdown, no preamble.".to_string();

    let diff_trimmed = truncate_str(diff_summary, 4000);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_commit_prompt_conventional() {
        let diff = "diff --git a/src/main.rs b/src/main.rs\n+fn hello() {}";
        let recent = vec!["feat: add login".to_string()];
        let (system, user) = commit_prompt(diff, &recent, CommitTemplate::Conventional);
        assert!(system.contains("type(scope)"));
        assert!(user.contains("feat: add login"));
        assert!(user.contains("fn hello()"));
    }

    #[test]
    fn test_commit_prompt_truncates_large_diff() {
        let big_diff = "x".repeat(10_000);
        let (_, user) = commit_prompt(&big_diff, &[], CommitTemplate::Freeform);
        assert!(user.len() < 7000);
    }

    #[test]
    fn test_prompts_truncate_multibyte_without_panic() {
        // 'é' is 2 bytes: byte 6000 / 4000 falls inside a char when prefixed by one ASCII byte.
        let diff = format!("x{}", "é".repeat(5000));
        let (_, user) = commit_prompt(&diff, &[], CommitTemplate::Conventional);
        assert!(user.len() < 6100);
        let (_, user) = pr_summary_prompt(&["c".to_string()], &diff);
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
}
