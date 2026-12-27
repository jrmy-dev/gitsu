//! Prompt and answer validation for composing commits: the model gets the changes as
//! numbered units (whole files or hunks) and answers with groups of unit ids plus a message.

use serde::Serialize;
use serde_json::Value;

use crate::git::compose::ChangeUnit;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ProposedGroup {
    pub message: String,
    /// Unit ids.
    pub changes: Vec<String>,
}

/// `format`: the commit-format instruction (`prompts::format_instruction`), the one source of the message format.
pub fn compose_prompt(units: &[ChangeUnit], recent: &[String], format: &str, budget: usize) -> (String, String, bool) {
    let system = format!(
        "You split code changes into small, atomic Git commits. Each change below has an id \
         (a whole file, or one hunk of a file). Put changes that form one logical change in the same commit, \
         keep unrelated changes apart, and order the commits so each builds on the previous ones. \
         Write a commit message for each commit (summary line, optionally a blank line and a body). \
         Summary line: {format} \
         Every change id must appear in exactly one commit. \
         Reply with ONLY JSON, no prose and no code fence, exactly in this shape: \
         {{\"commits\":[{{\"message\":\"…\",\"changes\":[\"u1\",\"u2\"]}}]}}"
    );
    let mut user = String::new();
    if !recent.is_empty() {
        user.push_str(&format!("Recent commit messages, for style:\n{}\n\n", recent.join("\n")));
    }
    user.push_str("Changes:\n");
    // Every unit is listed (the answer must place each id), so its header is counted first,
    // at its longest form; diffs share what is left of the budget.
    let omitted = |u: &ChangeUnit| format!("\n### {} — {} ({}) [diff omitted: input limit]\n", u.id, u.path, u.label);
    let headers: usize = units.iter().map(|u| omitted(u).len()).sum();
    let mut room = budget.saturating_sub(headers);
    let mut truncated = headers > budget;
    for u in units {
        if u.patch.len() <= room {
            user.push_str(&format!("\n### {} — {} ({})\n", u.id, u.path, u.label));
            user.push_str(&u.patch);
            room -= u.patch.len();
        } else {
            truncated = true;
            user.push_str(&omitted(u));
        }
    }
    (system, user, truncated)
}

/// Output tokens for a compose answer: enough JSON for every unit id and a message per
/// group, within what common models accept.
pub fn compose_output_tokens(units: usize) -> u32 {
    (1500 + 40 * units as u32).clamp(3000, 8192)
}

/// The JSON object in a model answer (code fences and surrounding prose ignored).
pub fn extract_json(text: &str) -> Option<&str> {
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    (end > start).then(|| &text[start..=end])
}

/// Validates a compose answer against the unit ids sent. Unknown or repeated ids, empty
/// messages or a malformed shape are errors (the caller retries once); ids the model left
/// out are gathered in a last "Update remaining files" group.
pub fn parse_compose_answer(text: &str, ids: &[String]) -> Result<Vec<ProposedGroup>, String> {
    let json = extract_json(text).ok_or("The answer contains no JSON object")?;
    let value: Value = serde_json::from_str(json).map_err(|e| format!("Invalid JSON: {e}"))?;
    let commits = value["commits"].as_array().ok_or("Missing \"commits\" array")?;
    let mut seen: Vec<String> = Vec::new();
    let mut groups = Vec::new();
    for (i, c) in commits.iter().enumerate() {
        let message = c["message"].as_str().map(str::trim).unwrap_or("");
        if message.is_empty() {
            return Err(format!("Commit {} has no message", i + 1));
        }
        let changes = c["changes"].as_array().ok_or_else(|| format!("Commit {} has no \"changes\" array", i + 1))?;
        let mut list = Vec::new();
        for id in changes {
            let id = id.as_str().ok_or_else(|| format!("Commit {} lists a change id that is not a string", i + 1))?.trim();
            if !ids.iter().any(|x| x == id) {
                return Err(format!("Unknown change id \"{id}\""));
            }
            if seen.iter().any(|x| x == id) {
                return Err(format!("Change \"{id}\" is in more than one commit"));
            }
            seen.push(id.to_string());
            list.push(id.to_string());
        }
        if !list.is_empty() {
            groups.push(ProposedGroup { message: message.to_string(), changes: list });
        }
    }
    let missing: Vec<String> = ids.iter().filter(|id| !seen.contains(id)).cloned().collect();
    if groups.is_empty() && missing.is_empty() {
        return Err("No commit proposed".to_string());
    }
    if !missing.is_empty() {
        groups.push(ProposedGroup { message: "Update remaining files".to_string(), changes: missing });
    }
    Ok(groups)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(id: &str, path: &str, patch: &str) -> ChangeUnit {
        ChangeUnit {
            id: id.into(), path: path.into(), hunk: None, label: "modified".into(), patch: patch.into(), added: 1, removed: 0,
        }
    }

    fn ids(n: usize) -> Vec<String> {
        (1..=n).map(|i| format!("u{i}")).collect()
    }

    #[test]
    fn valid_answer_in_a_code_fence() {
        let text = "Here you go:\n```json\n{\"commits\":[{\"message\":\"feat: a\",\"changes\":[\"u1\",\"u3\"]},{\"message\":\"fix: b\",\"changes\":[\"u2\"]}]}\n```";
        let groups = parse_compose_answer(text, &ids(3)).unwrap();
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].changes, vec!["u1", "u3"]);
        assert_eq!(groups[1].message, "fix: b");
    }

    #[test]
    fn missing_ids_go_to_a_last_group() {
        let groups = parse_compose_answer(r#"{"commits":[{"message":"m","changes":["u2"]}]}"#, &ids(3)).unwrap();
        assert_eq!(groups.last().unwrap().changes, vec!["u1", "u3"]);
        assert_eq!(groups.last().unwrap().message, "Update remaining files");
    }

    #[test]
    fn invalid_answers_are_rejected() {
        for (text, want) in [
            ("no json here", "no JSON"),
            ("{\"commits\": [", "no JSON"),
            ("{\"commits\": 3}", "Missing"),
            (r#"{"commits":[{"message":"","changes":["u1"]}]}"#, "no message"),
            (r#"{"commits":[{"message":"m","changes":["u9"]}]}"#, "Unknown change id"),
            (r#"{"commits":[{"message":"m","changes":["u1"]},{"message":"n","changes":["u1"]}]}"#, "more than one"),
            (r#"{"commits":[{"message":"m","changes":[1]}]}"#, "not a string"),
            (r#"{"commits":[{"message":"m"}]}"#, "no \"changes\""),
            (r#"{"commits":{"a":1} x}"#, "Invalid JSON"),
        ] {
            let err = parse_compose_answer(text, &ids(2)).unwrap_err();
            assert!(err.contains(want), "{text}: {err}");
        }
        assert!(parse_compose_answer(r#"{"commits":[]}"#, &[]).is_err());
    }

    #[test]
    fn prompt_omits_diffs_past_the_budget() {
        let units = vec![unit("u1", "a.rs", &"+a\n".repeat(10)), unit("u2", "b.rs", &"+b\n".repeat(1000))];
        let (system, user, truncated) = compose_prompt(&units, &["feat: x".into()], "FORMAT-RULE", 500);
        assert!(system.contains("\"commits\""));
        assert!(system.contains("Summary line: FORMAT-RULE"));
        assert!(user.contains("### u1 — a.rs"));
        assert!(user.contains("### u2 — b.rs (modified) [diff omitted"));
        assert!(user.contains("feat: x"));
        assert!(truncated);
        assert!(user.len() < 1000);
    }

    #[test]
    fn prompt_counts_every_header_within_the_budget() {
        // Many units: headers alone take most of the budget, and they all must be listed.
        let units: Vec<ChangeUnit> = (1..=40).map(|i| unit(&format!("u{i}"), &format!("src/file_{i}.rs"), &"+x\n".repeat(30))).collect();
        let budget = 4000;
        let (_, user, truncated) = compose_prompt(&units, &[], "", budget);
        assert!(truncated);
        assert!(user.len() <= budget + 20, "{} > {budget}", user.len());
        for i in 1..=40 {
            assert!(user.contains(&format!("### u{i} — ")), "u{i} missing");
        }
    }

    #[test]
    fn output_cap_scales_with_the_number_of_changes() {
        assert_eq!(compose_output_tokens(1), 3000);
        assert!(compose_output_tokens(100) > 3000);
        assert_eq!(compose_output_tokens(10_000), 8192);
    }
}
