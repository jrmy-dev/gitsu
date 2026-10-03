use git2::{BlameOptions, Oid, Repository};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use super::engine::{resolve_commit, WIP_SHA};

/// Blame information for one line of the file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlameLine {
    /// 1-based line number in the file at the blamed revision.
    pub line_number: usize,
    pub sha: String,
    pub author: String,
    /// Commit time, seconds since the Unix epoch.
    pub date: i64,
    /// Commit summary (first line of the message).
    pub message: String,
}

/// Blames `file_path` as of `sha` (HEAD when None/empty/"WIP").
/// Returns one entry per line, sorted by `line_number` (1-based).
pub fn get_blame(
    repo_path: &str,
    file_path: &str,
    sha: Option<&str>,
) -> Result<Vec<BlameLine>, String> {
    let repo = Repository::open(repo_path).map_err(|e| e.to_string())?;

    let commit = match sha.map(str::trim).filter(|s| !s.is_empty() && *s != WIP_SHA) {
        Some(rev) => resolve_commit(&repo, rev).map_err(|e| e.to_string())?,
        None => repo
            .head()
            .and_then(|h| h.peel_to_commit())
            .map_err(|_| "Cannot blame: the repository has no commits yet".to_string())?,
    };

    let path = std::path::Path::new(file_path);
    if commit.tree().and_then(|t| t.get_path(path)).is_err() {
        return Err(format!(
            "'{}' does not exist in commit {}",
            file_path,
            &commit.id().to_string()[..7]
        ));
    }

    let mut opts = BlameOptions::new();
    opts.newest_commit(commit.id());
    let blame = repo
        .blame_file(path, Some(&mut opts))
        .map_err(|e| e.to_string())?;

    let mut commit_cache: HashMap<Oid, (String, i64, String)> = HashMap::new();
    let mut result = Vec::new();

    for hunk in blame.iter() {
        let id = hunk.final_commit_id();
        let (author, date, message) = commit_cache
            .entry(id)
            .or_insert_with(|| match repo.find_commit(id) {
                Ok(c) => (
                    c.author().name().unwrap_or("Unknown").to_string(),
                    c.time().seconds(),
                    c.summary().unwrap_or("").to_string(),
                ),
                Err(_) => ("Unknown".to_string(), 0, String::new()),
            })
            .clone();

        for i in 0..hunk.lines_in_hunk() {
            result.push(BlameLine {
                line_number: hunk.final_start_line() + i,
                sha: id.to_string(),
                author: author.clone(),
                date,
                message: message.clone(),
            });
        }
    }

    result.sort_by_key(|l| l.line_number);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(dir: &str, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    #[test]
    fn blame_is_one_based_and_honors_sha() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_str().unwrap();
        git(p, &["init"]);
        git(p, &["config", "user.email", "t@t.com"]);
        git(p, &["config", "user.name", "T"]);
        std::fs::write(format!("{}/a.txt", p), "one\ntwo\n").unwrap();
        git(p, &["add", "."]);
        git(p, &["commit", "-m", "first"]);
        let first = git(p, &["rev-parse", "HEAD"]);
        std::fs::write(format!("{}/a.txt", p), "one\ntwo\nthree\n").unwrap();
        git(p, &["commit", "-am", "second"]);
        let second = git(p, &["rev-parse", "HEAD"]);

        let head = get_blame(p, "a.txt", None).unwrap();
        assert_eq!(head.len(), 3);
        assert_eq!(head[0].line_number, 1);
        assert_eq!(head[0].sha, first);
        assert_eq!(head[2].line_number, 3);
        assert_eq!(head[2].sha, second);

        let old = get_blame(p, "a.txt", Some(&first[..7])).unwrap();
        assert_eq!(old.len(), 2, "blame at the first commit only sees 2 lines");
        assert!(old.iter().all(|l| l.sha == first));
    }
}
