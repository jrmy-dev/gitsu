//! Per-feature style presets and custom instructions for AI prompts, the input budget, and
//! which features the user has already been shown the "what will be sent" summary for.
//! Stored in `ai_styles.json`, next to the provider settings.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const FEATURES: &[&str] = &["commit", "pr", "explain", "compose", "stash", "conflict"];

pub const DEFAULT_MAX_INPUT_TOKENS: u32 = 8000;
const MIN_INPUT_TOKENS: u32 = 1000;
const MAX_INPUT_TOKENS: u32 = 200_000;
/// Rough size of a token for code and English text.
const CHARS_PER_TOKEN: usize = 4;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct FeatureStyle {
    #[serde(default)]
    pub presets: Vec<String>,
    /// Used by the `language` preset ("French", "Deutsch"…).
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub custom: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AIStyles {
    #[serde(default = "default_max_tokens")]
    pub max_input_tokens: u32,
    #[serde(default)]
    pub features: BTreeMap<String, FeatureStyle>,
    /// Features whose data summary the user has confirmed once.
    #[serde(default)]
    pub acknowledged: Vec<String>,
}

fn default_max_tokens() -> u32 {
    DEFAULT_MAX_INPUT_TOKENS
}

impl Default for AIStyles {
    fn default() -> Self {
        AIStyles { max_input_tokens: DEFAULT_MAX_INPUT_TOKENS, features: BTreeMap::new(), acknowledged: Vec::new() }
    }
}

/// Presets each feature accepts; anything else stored for it is ignored.
pub fn presets_for(feature: &str) -> &'static [&'static str] {
    match feature {
        "commit" | "compose" => &["conventional", "imperative", "summary50", "no_body", "concise", "issue", "language"],
        "stash" => &["imperative", "summary50", "concise", "issue", "language"],
        "pr" => &["concise", "issue", "language"],
        _ => &["concise", "language"],
    }
}

/// Issue key in a branch name: `PROJ-123` as is, otherwise the first number as `#123`.
pub fn issue_from_branch(branch: &str) -> Option<String> {
    let name = branch.rsplit('/').next().unwrap_or(branch);
    for part in name.split(['_', '.']) {
        let bytes: Vec<char> = part.chars().collect();
        // JIRA-like key: letters, a dash, digits.
        for (i, c) in bytes.iter().enumerate() {
            if *c == '-' && i > 0 && bytes[..i].iter().all(|c| c.is_ascii_alphabetic()) {
                let digits: String = bytes[i + 1..].iter().take_while(|c| c.is_ascii_digit()).collect();
                if !digits.is_empty() && bytes[..i].iter().any(|c| c.is_ascii_uppercase()) {
                    return Some(format!("{}-{}", bytes[..i].iter().collect::<String>(), digits));
                }
            }
        }
    }
    let digits: String = name
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(|c| c.is_ascii_digit())
        .collect();
    (!digits.is_empty()).then(|| format!("#{digits}"))
}

impl AIStyles {
    pub fn style(&self, feature: &str) -> FeatureStyle {
        self.features.get(feature).cloned().unwrap_or_default()
    }

    /// Input budget in characters (the prompt's variable part: diffs, files, messages).
    pub fn char_budget(&self) -> usize {
        self.max_input_tokens.clamp(MIN_INPUT_TOKENS, MAX_INPUT_TOKENS) as usize * CHARS_PER_TOKEN
    }

    /// Extra system-prompt lines for `feature`; empty when nothing is selected.
    pub fn instructions(&self, feature: &str, branch: Option<&str>) -> String {
        let style = self.style(feature);
        let allowed = presets_for(feature);
        let mut lines: Vec<String> = Vec::new();
        for preset in allowed {
            if !style.presets.iter().any(|p| p == preset) {
                continue;
            }
            let line = match *preset {
                "conventional" => "Use the Conventional Commits format: type(optional scope): description, with type among feat, fix, refactor, docs, test, chore, style, perf, build, ci.".to_string(),
                "imperative" => "Write the summary in the imperative mood (\"Add\", \"Fix\", not \"Added\" or \"Fixes\").".to_string(),
                "summary50" => "Keep the summary line at 50 characters or fewer.".to_string(),
                "no_body" => "Write only the summary line, without a body.".to_string(),
                "concise" => "Be concise: no filler, no repetition.".to_string(),
                "issue" => match branch.and_then(issue_from_branch) {
                    Some(issue) => format!("Reference the issue {issue} in the message."),
                    None => "If the changes clearly relate to an issue number, reference it.".to_string(),
                },
                "language" => {
                    let lang = style.language.trim();
                    if lang.is_empty() {
                        continue;
                    }
                    format!("Write the answer in {}.", crate::util::truncate_str(lang, 40))
                }
                _ => continue,
            };
            lines.push(line);
        }
        let custom = style.custom.trim();
        if !custom.is_empty() {
            lines.push(format!("Additional instructions from the user:\n{}", crate::util::truncate_str(custom, 2000)));
        }
        if lines.is_empty() {
            return String::new();
        }
        format!("\n\nStyle requirements:\n- {}", lines.join("\n- "))
    }

    pub fn is_acknowledged(&self, feature: &str) -> bool {
        self.acknowledged.iter().any(|f| f == feature)
    }
}

/// `system` with the style requirements of `feature` appended.
pub fn styled(system: &str, styles: &AIStyles, feature: &str, branch: Option<&str>) -> String {
    format!("{system}{}", styles.instructions(feature, branch))
}

fn path() -> Result<std::path::PathBuf, String> {
    crate::settings_manager::config_file("ai_styles.json")
}

pub fn load() -> AIStyles {
    path()
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save(styles: &AIStyles) -> Result<(), String> {
    let json = serde_json::to_string_pretty(styles).map_err(|e| e.to_string())?;
    crate::settings_manager::write_atomic(&path()?, &json)
}

/// Keeps only known features and presets, and a sane token budget.
pub fn sanitize(mut styles: AIStyles) -> AIStyles {
    styles.max_input_tokens = styles.max_input_tokens.clamp(MIN_INPUT_TOKENS, MAX_INPUT_TOKENS);
    styles.features.retain(|f, _| FEATURES.contains(&f.as_str()));
    for (feature, style) in styles.features.iter_mut() {
        let allowed = presets_for(feature);
        style.presets.retain(|p| allowed.contains(&p.as_str()));
        style.presets.dedup();
    }
    styles.acknowledged.retain(|f| FEATURES.contains(&f.as_str()));
    styles.acknowledged.sort();
    styles.acknowledged.dedup();
    styles
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(feature: &str, presets: &[&str], language: &str, custom: &str) -> AIStyles {
        let mut s = AIStyles::default();
        s.features.insert(
            feature.to_string(),
            FeatureStyle {
                presets: presets.iter().map(|p| p.to_string()).collect(),
                language: language.to_string(),
                custom: custom.to_string(),
            },
        );
        s
    }

    #[test]
    fn no_style_adds_nothing() {
        assert_eq!(AIStyles::default().instructions("commit", None), "");
        assert_eq!(styled("SYS", &AIStyles::default(), "explain", None), "SYS");
    }

    #[test]
    fn presets_combine_with_custom_text() {
        let s = with("commit", &["conventional", "summary50", "no_body", "language"], "French", "Mention the module.");
        let text = s.instructions("commit", None);
        assert!(text.contains("Conventional Commits"), "{text}");
        assert!(text.contains("50 characters"), "{text}");
        assert!(text.contains("without a body"), "{text}");
        assert!(text.contains("in French"), "{text}");
        assert!(text.contains("Mention the module."), "{text}");
        assert!(!text.contains("imperative"), "{text}");
    }

    #[test]
    fn presets_not_meant_for_a_feature_are_ignored() {
        let s = with("explain", &["conventional", "concise"], "", "");
        let text = s.instructions("explain", None);
        assert!(!text.contains("Conventional"), "{text}");
        assert!(text.contains("concise"), "{text}");
        // Another feature's style does not leak.
        assert_eq!(s.instructions("commit", None), "");
    }

    #[test]
    fn language_preset_without_language_is_skipped() {
        let s = with("stash", &["language"], "  ", "");
        assert_eq!(s.instructions("stash", None), "");
    }

    #[test]
    fn issue_preset_uses_branch_issue() {
        let s = with("commit", &["issue"], "", "");
        assert!(s.instructions("commit", Some("feat/123-login")).contains("#123"));
        assert!(s.instructions("commit", Some("bugfix/PROJ-42-crash")).contains("PROJ-42"));
        assert!(s.instructions("commit", Some("main")).contains("If the changes clearly relate"));
    }

    #[test]
    fn issue_from_branch_parses_common_names() {
        assert_eq!(issue_from_branch("feature/GIT-77_x").as_deref(), Some("GIT-77"));
        assert_eq!(issue_from_branch("fix/issue-9").as_deref(), Some("#9"));
        assert_eq!(issue_from_branch("12-thing").as_deref(), Some("#12"));
        assert_eq!(issue_from_branch("develop"), None);
    }

    #[test]
    fn budget_follows_max_input_tokens_within_bounds() {
        let mut s = AIStyles::default();
        assert_eq!(s.char_budget(), 32_000);
        s.max_input_tokens = 10;
        assert_eq!(s.char_budget(), 4_000);
        s.max_input_tokens = 10_000_000;
        assert_eq!(s.char_budget(), 800_000);
    }

    #[test]
    fn sanitize_drops_unknown_entries() {
        let mut s = with("commit", &["conventional", "bogus", "conventional"], "", "");
        s.features.insert("nope".into(), FeatureStyle::default());
        s.acknowledged = vec!["explain".into(), "x".into(), "explain".into()];
        s.max_input_tokens = 1;
        let s = sanitize(s);
        assert_eq!(s.style("commit").presets, vec!["conventional"]);
        assert!(!s.features.contains_key("nope"));
        assert_eq!(s.acknowledged, vec!["explain"]);
        assert_eq!(s.max_input_tokens, 1000);
    }

    #[test]
    fn custom_instructions_are_capped() {
        let s = with("pr", &[], "", &"x".repeat(10_000));
        assert!(s.instructions("pr", None).len() < 2200);
    }
}
