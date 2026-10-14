//! Data the commit composer prefills from the repository: the commit template and the
//! authors offered as co-authors.

use git2::{Repository, Sort};
use serde::Serialize;
use std::collections::HashSet;
use std::path::PathBuf;

use super::types::GitResult;

#[derive(Debug, Clone, Serialize)]
pub struct CommitTemplateInfo {
    /// Content of the `commit.template` file; None when unset or unreadable.
    pub template: Option<String>,
    /// `core.commentChar` (`#` by default and for `auto`).
    pub comment_char: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AuthorInfo {
    pub name: String,
    pub email: String,
}

/// Upper bound on the commits scanned for authors, so a huge history stays fast.
const AUTHOR_SCAN_LIMIT: usize = 5000;

/// `custom`: the repository's template from Gitsu's repository settings, used instead of
/// `commit.template` (same path rules).
pub fn commit_template(repo_path: &str, custom: Option<&str>) -> GitResult<CommitTemplateInfo> {
    let repo = Repository::open(repo_path)?;
    let config = repo.config()?;
    let configured = |key: &str| config.get_string(key).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    let path = custom.map(str::trim).filter(|c| !c.is_empty()).map(str::to_string).or_else(|| configured("commit.template"));
    let template = path.and_then(|p| {
        let path: PathBuf = super::hooks::expand_home(&p);
        let path = if path.is_absolute() {
            path
        } else {
            repo.workdir().unwrap_or_else(|| repo.path()).join(path)
        };
        std::fs::read_to_string(path).ok()
    });
    let comment_char = configured("core.commentChar")
        .filter(|c| c != "auto")
        .unwrap_or_else(|| "#".to_string());
    Ok(CommitTemplateInfo { template, comment_char })
}

/// Distinct authors (by e-mail, case-insensitive) of the commits reachable from HEAD,
/// most recent first.
pub fn list_authors(repo_path: &str, limit: usize) -> GitResult<Vec<AuthorInfo>> {
    let repo = Repository::open(repo_path)?;
    let mut walk = repo.revwalk()?;
    if walk.push_head().is_err() {
        return Ok(Vec::new());
    }
    walk.set_sorting(Sort::TIME)?;
    let mut seen = HashSet::new();
    let mut authors = Vec::new();
    for oid in walk.take(AUTHOR_SCAN_LIMIT) {
        if authors.len() >= limit {
            break;
        }
        let Ok(commit) = repo.find_commit(oid?) else { continue };
        let author = commit.author();
        let (Some(name), Some(email)) = (author.name(), author.email()) else { continue };
        let (name, email) = (name.trim(), email.trim());
        if email.is_empty() || !seen.insert(email.to_lowercase()) {
            continue;
        }
        authors.push(AuthorInfo { name: name.to_string(), email: email.to_string() });
    }
    Ok(authors)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo_with_commits(authors: &[(&str, &str)]) -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        let mut parent: Option<git2::Oid> = None;
        for (i, (name, email)) in authors.iter().enumerate() {
            let sig = git2::Signature::new(name, email, &git2::Time::new(1_700_000_000 + i as i64, 0)).unwrap();
            let tree_id = repo.index().unwrap().write_tree().unwrap();
            let tree = repo.find_tree(tree_id).unwrap();
            let parents: Vec<git2::Commit<'_>> = parent.iter().map(|p| repo.find_commit(*p).unwrap()).collect();
            let refs: Vec<&git2::Commit<'_>> = parents.iter().collect();
            parent = Some(repo.commit(Some("HEAD"), &sig, &sig, &format!("c{}", i), &tree, &refs).unwrap());
        }
        let path = dir.path().to_string_lossy().into_owned();
        (dir, path)
    }

    #[test]
    fn authors_are_unique_and_most_recent_first() {
        let (_dir, path) = repo_with_commits(&[
            ("Ann", "ann@x.io"),
            ("Bob", "bob@x.io"),
            ("Ann Again", "ANN@x.io"),
            ("Cid", "cid@x.io"),
        ]);
        let authors = list_authors(&path, 10).unwrap();
        let emails: Vec<&str> = authors.iter().map(|a| a.email.as_str()).collect();
        assert_eq!(emails, ["cid@x.io", "ANN@x.io", "bob@x.io"]);
        assert_eq!(authors[1].name, "Ann Again");
        assert_eq!(list_authors(&path, 2).unwrap().len(), 2);
    }

    #[test]
    fn authors_of_an_empty_repository() {
        let (_dir, path) = repo_with_commits(&[]);
        assert!(list_authors(&path, 10).unwrap().is_empty());
    }

    #[test]
    fn template_relative_to_worktree_and_comment_char() {
        let (dir, path) = repo_with_commits(&[]);
        let info = commit_template(&path, None).unwrap();
        assert!(info.template.is_none());
        assert_eq!(info.comment_char, "#");

        std::fs::write(dir.path().join(".gitmessage"), "Summary\n\n; explain why\n").unwrap();
        let repo = Repository::open(&path).unwrap();
        let mut config = repo.config().unwrap();
        config.set_str("commit.template", ".gitmessage").unwrap();
        config.set_str("core.commentChar", ";").unwrap();
        let info = commit_template(&path, None).unwrap();
        assert_eq!(info.template.as_deref(), Some("Summary\n\n; explain why\n"));
        assert_eq!(info.comment_char, ";");

        // The repository setting replaces commit.template.
        std::fs::write(dir.path().join("team.txt"), "Team template\n").unwrap();
        let info = commit_template(&path, Some("team.txt")).unwrap();
        assert_eq!(info.template.as_deref(), Some("Team template\n"));
        assert_eq!(commit_template(&path, Some("  ")).unwrap().template.as_deref(), Some("Summary\n\n; explain why\n"));

        config.set_str("core.commentChar", "auto").unwrap();
        config.set_str("commit.template", "missing.txt").unwrap();
        let info = commit_template(&path, None).unwrap();
        assert!(info.template.is_none());
        assert_eq!(info.comment_char, "#");
    }
}
