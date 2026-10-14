//! Pull / merge request description templates found in the working tree: GitHub's
//! `pull_request_template.md` (root, `.github/`, `docs/`) and `PULL_REQUEST_TEMPLATE/*.md`,
//! GitLab's `.gitlab/merge_request_templates/*.md`.

use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PrTemplate {
    /// File name without `.md` ("bug_fix"), or "Default" for the single template file.
    pub name: String,
    /// Relative to the working tree, `/`-separated.
    pub path: String,
    pub body: String,
}

/// Larger files are not templates anyone fills by hand.
const MAX_TEMPLATE: u64 = 64 * 1024;
const DIRS: [&str; 3] = ["", ".github", "docs"];

fn read(workdir: &Path, rel: &str) -> Option<String> {
    let path = workdir.join(rel);
    let meta = std::fs::symlink_metadata(&path).ok()?;
    // Symlinks could point outside the repository.
    if !meta.is_file() || meta.len() > MAX_TEMPLATE {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

/// Files of `dir` (relative) whose name matches, sorted, case-insensitive.
fn entries(workdir: &Path, dir: &str, matches: impl Fn(&str) -> bool) -> Vec<String> {
    let Ok(list) = std::fs::read_dir(workdir.join(dir)) else { return Vec::new() };
    let mut names: Vec<String> = list
        .filter_map(Result::ok)
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| matches(&n.to_ascii_lowercase()))
        .collect();
    names.sort_by_key(|n| n.to_ascii_lowercase());
    names
}

fn join(dir: &str, name: &str) -> String {
    if dir.is_empty() { name.to_string() } else { format!("{}/{}", dir, name) }
}

fn stem(name: &str) -> String {
    name.strip_suffix(".md").or_else(|| name.strip_suffix(".MD")).unwrap_or(name).to_string()
}

pub fn discover(workdir: &Path) -> Vec<PrTemplate> {
    let mut out: Vec<PrTemplate> = Vec::new();
    let mut push = |name: String, rel: String| {
        if out.iter().any(|t| t.path.eq_ignore_ascii_case(&rel)) {
            return;
        }
        if let Some(body) = read(workdir, &rel) {
            out.push(PrTemplate { name, path: rel, body });
        }
    };
    for dir in DIRS {
        for file in entries(workdir, dir, |n| n == "pull_request_template.md") {
            push("Default".to_string(), join(dir, &file));
        }
    }
    for dir in DIRS {
        for sub in entries(workdir, dir, |n| n == "pull_request_template") {
            let folder = join(dir, &sub);
            for file in entries(workdir, &folder, |n| n.ends_with(".md")) {
                push(stem(&file), join(&folder, &file));
            }
        }
    }
    for file in entries(workdir, ".gitlab/merge_request_templates", |n| n.ends_with(".md")) {
        push(stem(&file), join(".gitlab/merge_request_templates", &file));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, rel: &str, text: &str) {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    #[test]
    fn finds_github_and_gitlab_templates() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(discover(root).is_empty());
        write(root, ".github/PULL_REQUEST_TEMPLATE.md", "## Summary\n");
        write(root, ".github/PULL_REQUEST_TEMPLATE/bug_fix.md", "## Bug\n");
        write(root, ".github/PULL_REQUEST_TEMPLATE/Feature.md", "## Feature\n");
        write(root, ".github/PULL_REQUEST_TEMPLATE/notes.txt", "ignored");
        write(root, ".gitlab/merge_request_templates/Default.md", "## MR\n");
        write(root, "docs/pull_request_template.md", "## Docs\n");
        write(root, "big/pull_request_template.md", "x");
        write(root, "pull_request_template.md", &"x".repeat(70 * 1024));
        let found = discover(root);
        let summary: Vec<(&str, &str)> = found.iter().map(|t| (t.name.as_str(), t.path.as_str())).collect();
        assert_eq!(summary, vec![
            ("Default", ".github/PULL_REQUEST_TEMPLATE.md"),
            ("Default", "docs/pull_request_template.md"),
            ("bug_fix", ".github/PULL_REQUEST_TEMPLATE/bug_fix.md"),
            ("Feature", ".github/PULL_REQUEST_TEMPLATE/Feature.md"),
            ("Default", ".gitlab/merge_request_templates/Default.md"),
        ]);
        assert_eq!(found[0].body, "## Summary\n");
    }
}
