//! AI help for a conflicted text file: the conflict blocks (`<<<<<<<` … `>>>>>>>`) are sent
//! with some context, and the model proposes a resolution per block with an explanation and
//! a confidence. Nothing is written: the resolver shows the suggestions for the user to accept.

use serde::Serialize;
use serde_json::Value;

const CONTEXT_LINES: usize = 8;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ConflictHunk {
    pub index: usize,
    pub ours: String,
    pub base: Option<String>,
    pub theirs: String,
    /// The block exactly as in the file, markers included (what an accepted suggestion replaces).
    pub block: String,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HunkSuggestion {
    pub index: usize,
    pub resolution: String,
    pub explanation: String,
    /// "high" | "medium" | "low".
    pub confidence: String,
}

fn is_marker(line: &str, c: char) -> bool {
    let t = line.trim_end_matches(['\r', '\n']);
    t.len() >= 7 && t.chars().take(7).all(|x| x == c) && t[7..].chars().next().map_or(true, |n| n == ' ')
}

/// The conflict blocks of a file with merge markers (diff3 base sections supported).
pub fn parse_conflicts(text: &str) -> Vec<ConflictHunk> {
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    let mut hunks = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        if !is_marker(lines[i], '<') {
            i += 1;
            continue;
        }
        let start = i;
        let (mut ours, mut base, mut theirs) = (String::new(), None::<String>, String::new());
        let mut section = 0; // 0 ours, 1 base, 2 theirs
        let mut end = None;
        let mut j = i + 1;
        while j < lines.len() {
            let l = lines[j];
            if section == 0 && is_marker(l, '|') {
                section = 1;
                base = Some(String::new());
            } else if section < 2 && is_marker(l, '=') {
                section = 2;
            } else if section == 2 && is_marker(l, '>') {
                end = Some(j);
                break;
            } else if is_marker(l, '<') {
                break;
            } else {
                match section {
                    0 => ours.push_str(l),
                    1 => base.get_or_insert_with(String::new).push_str(l),
                    _ => theirs.push_str(l),
                }
            }
            j += 1;
        }
        let Some(end) = end else {
            i = j.max(i + 1);
            continue;
        };
        let before_start = start.saturating_sub(CONTEXT_LINES);
        let after_end = (end + 1 + CONTEXT_LINES).min(lines.len());
        hunks.push(ConflictHunk {
            index: hunks.len(),
            ours,
            base,
            theirs,
            block: lines[start..=end].concat(),
            before: lines[before_start..start].concat(),
            after: lines[end + 1..after_end].concat(),
        });
        i = end + 1;
    }
    hunks
}

pub fn conflict_prompt(path: &str, hunks: &[ConflictHunk], budget: usize) -> Result<(String, String), String> {
    let system = "You resolve Git merge conflicts. For each conflict, combine the intent of both sides \
                  (\"ours\" is the current branch, \"theirs\" the incoming change, \"base\" their common ancestor when given) \
                  into the code that should replace the whole conflict block. Keep the file's indentation and style. \
                  Never output conflict markers. Reply with ONLY JSON, no prose and no code fence, in this shape: \
                  {\"hunks\":[{\"index\":0,\"resolution\":\"the replacement text\",\"explanation\":\"one or two sentences\",\"confidence\":\"high|medium|low\"}]}"
        .to_string();
    let mut user = format!("File: {path}\n");
    for h in hunks {
        user.push_str(&format!("\n## Conflict {}\n### Context before\n{}", h.index, h.before));
        user.push_str(&format!("### Ours\n{}", h.ours));
        if let Some(base) = &h.base {
            user.push_str(&format!("### Base\n{base}"));
        }
        user.push_str(&format!("### Theirs\n{}### Context after\n{}", h.theirs, h.after));
    }
    if user.len() > budget {
        return Err(format!(
            "The conflicts of {path} are too large for the AI input limit ({} KB > {} KB): raise \"Max input tokens\" in Settings · AI or resolve them by hand",
            user.len() / 1024,
            budget / 1024
        ));
    }
    Ok((system, user))
}

fn confidence(v: &Value) -> String {
    if let Some(n) = v.as_f64() {
        let n = if n > 1.0 { n / 100.0 } else { n };
        return if n >= 0.75 { "high" } else if n >= 0.4 { "medium" } else { "low" }.to_string();
    }
    match v.as_str().map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("high") => "high".into(),
        Some("low") => "low".into(),
        _ => "medium".into(),
    }
}

/// Matches the block's line endings and final newline, so the accepted text fits in place.
pub fn fit_resolution(block: &str, resolution: &str) -> String {
    let crlf = block.contains("\r\n");
    let mut text = resolution.replace("\r\n", "\n");
    if !text.is_empty() && !text.ends_with('\n') && block.ends_with('\n') {
        text.push('\n');
    }
    if crlf {
        text = text.replace('\n', "\r\n");
    }
    text
}

/// Validates the model's answer for `hunks`. Out-of-range or repeated indexes, missing
/// resolutions or resolutions still holding conflict markers are errors (the caller retries
/// once); conflicts the model skipped simply get no suggestion.
pub fn parse_conflict_answer(text: &str, hunks: &[ConflictHunk]) -> Result<Vec<HunkSuggestion>, String> {
    let json = crate::ai::compose::extract_json(text).ok_or("The answer contains no JSON object")?;
    let value: Value = serde_json::from_str(json).map_err(|e| format!("Invalid JSON: {e}"))?;
    let list = value["hunks"].as_array().ok_or("Missing \"hunks\" array")?;
    let mut out: Vec<HunkSuggestion> = Vec::new();
    for item in list {
        let index = item["index"].as_u64().ok_or("A suggestion has no numeric \"index\"")? as usize;
        let hunk = hunks.get(index).ok_or_else(|| format!("Conflict {index} does not exist"))?;
        if out.iter().any(|s| s.index == index) {
            return Err(format!("Conflict {index} is answered twice"));
        }
        let resolution = item["resolution"].as_str().ok_or_else(|| format!("Conflict {index} has no \"resolution\" text"))?;
        if resolution.lines().any(|l| is_marker(l, '<') || is_marker(l, '>') || is_marker(l, '=')) {
            return Err(format!("The resolution of conflict {index} still contains conflict markers"));
        }
        out.push(HunkSuggestion {
            index,
            resolution: fit_resolution(&hunk.block, resolution),
            explanation: item["explanation"].as_str().unwrap_or("").trim().to_string(),
            confidence: confidence(&item["confidence"]),
        });
    }
    if out.is_empty() {
        return Err("No suggestion in the answer".to_string());
    }
    out.sort_by_key(|s| s.index);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = "fn a() {}\n<<<<<<< HEAD\nlet x = 1;\n=======\nlet x = 2;\n>>>>>>> feature\nmid\n<<<<<<< ours\nA\n||||||| base\nO\n=======\nB\n>>>>>>> theirs\nend\n";

    #[test]
    fn parses_blocks_with_and_without_base() {
        let h = parse_conflicts(FILE);
        assert_eq!(h.len(), 2);
        assert_eq!((h[0].ours.as_str(), h[0].theirs.as_str(), h[0].base.as_deref()), ("let x = 1;\n", "let x = 2;\n", None));
        assert_eq!(h[0].before, "fn a() {}\n");
        assert!(h[0].block.starts_with("<<<<<<< HEAD\n") && h[0].block.ends_with(">>>>>>> feature\n"));
        assert_eq!((h[1].ours.as_str(), h[1].base.as_deref(), h[1].theirs.as_str()), ("A\n", Some("O\n"), "B\n"));
        assert_eq!(h[1].after, "end\n");
        assert_eq!(h[1].index, 1);
    }

    #[test]
    fn unterminated_or_lookalike_markers_are_not_conflicts() {
        assert!(parse_conflicts("<<<<<<< HEAD\nx\n=======\ny\n").is_empty());
        assert!(parse_conflicts("<<<<<<<<<< not a marker\n").is_empty());
        assert!(parse_conflicts("plain\n").is_empty());
    }

    #[test]
    fn answer_is_validated_and_fitted() {
        let hunks = parse_conflicts(FILE);
        let answer = r#"{"hunks":[{"index":1,"resolution":"AB","explanation":"keeps both","confidence":0.9},{"index":0,"resolution":"let x = 2;","explanation":"theirs wins","confidence":"LOW"}]}"#;
        let s = parse_conflict_answer(answer, &hunks).unwrap();
        assert_eq!(s[0].index, 0);
        assert_eq!(s[0].resolution, "let x = 2;\n");
        assert_eq!(s[0].confidence, "low");
        assert_eq!((s[1].resolution.as_str(), s[1].confidence.as_str(), s[1].explanation.as_str()), ("AB\n", "high", "keeps both"));
    }

    #[test]
    fn invalid_answers_are_rejected() {
        let hunks = parse_conflicts(FILE);
        for (text, want) in [
            ("nothing", "no JSON"),
            (r#"{"hunks":[{"index":5,"resolution":"x"}]}"#, "does not exist"),
            (r#"{"hunks":[{"index":0,"resolution":"x"},{"index":0,"resolution":"y"}]}"#, "twice"),
            (r#"{"hunks":[{"index":0}]}"#, "no \"resolution\""),
            (r#"{"hunks":[{"index":0,"resolution":"<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> b"}]}"#, "markers"),
            (r#"{"hunks":[]}"#, "No suggestion"),
            (r#"{"x":1}"#, "Missing"),
        ] {
            let e = parse_conflict_answer(text, &hunks).unwrap_err();
            assert!(e.contains(want), "{text}: {e}");
        }
    }

    #[test]
    fn crlf_blocks_get_crlf_resolutions() {
        assert_eq!(fit_resolution("<<<<<<< a\r\nx\r\n>>>>>>> b\r\n", "one\ntwo"), "one\r\ntwo\r\n");
        assert_eq!(fit_resolution("<<<<<<< a\nx\n>>>>>>> b", "one"), "one");
        assert_eq!(fit_resolution("<<<<<<< a\n>>>>>>> b\n", ""), "");
    }

    #[test]
    fn prompt_includes_sides_and_refuses_oversized_input() {
        let hunks = parse_conflicts(FILE);
        let (system, user) = conflict_prompt("src/a.rs", &hunks, 10_000).unwrap();
        assert!(system.contains("\"hunks\""));
        assert!(user.contains("## Conflict 1") && user.contains("### Base\nO\n") && user.contains("### Theirs\nlet x = 2;"));
        assert!(conflict_prompt("src/a.rs", &hunks, 50).unwrap_err().contains("too large"));
    }
}
