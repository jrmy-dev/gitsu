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
    /// False for working-tree lines that are not in any commit yet (`sha` is all zeros).
    #[serde(default)]
    pub committed: bool,
}

/// A whole file with the blame of every line, for the blame view.
#[derive(Debug, Clone, Serialize)]
pub struct FileBlame {
    /// File lines without their line terminators.
    pub lines: Vec<String>,
    /// One entry per line, same order.
    pub blame: Vec<BlameLine>,
}

/// Blames `file_path` as of `sha` (HEAD when None/empty/"WIP").
/// Returns one entry per line, sorted by `line_number` (1-based).
pub fn get_blame(
    repo_path: &str,
    file_path: &str,
    sha: Option<&str>,
) -> Result<Vec<BlameLine>, String> {
    let repo = Repository::open(repo_path).map_err(crate::error::user_error)?;

    let commit = match sha.map(str::trim).filter(|s| !s.is_empty() && *s != WIP_SHA) {
        Some(rev) => resolve_commit(&repo, rev).map_err(crate::error::user_error)?,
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
        .map_err(crate::error::user_error)?;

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
                committed: true,
            });
        }
    }

    result.sort_by_key(|l| l.line_number);
    Ok(result)
}

const ZERO_SHA: &str = "0000000000000000000000000000000000000000";

fn uncommitted(line_number: usize) -> BlameLine {
    BlameLine {
        line_number,
        sha: ZERO_SHA.to_string(),
        author: String::new(),
        date: 0,
        message: "Not committed yet".to_string(),
        committed: false,
    }
}

fn split_lines(text: &str) -> Vec<String> {
    let mut lines: Vec<String> = text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l).to_string()).collect();
    if text.ends_with('\n') {
        lines.pop();
    }
    lines
}

/// Blames a whole file: in the working tree (`rev` None, "WIP" or "WORKTREE", uncommitted
/// lines reported with `committed: false`) or at any commit.
pub fn file_blame(repo_path: &str, file_path: &str, rev: Option<&str>) -> Result<FileBlame, String> {
    use super::file_content::{is_worktree_rev, looks_binary, read_raw, MAX_VIEW_BYTES};
    let repo = Repository::open(repo_path).map_err(crate::error::user_error)?;
    let rev = rev.unwrap_or("");
    let worktree = is_worktree_rev(rev);
    let (bytes, _, _) = read_raw(&repo, rev, file_path, MAX_VIEW_BYTES).map_err(crate::error::user_error)?;
    let bytes = bytes.ok_or_else(|| format!("'{}' is too large to blame", file_path))?;
    if looks_binary(&bytes, encoding_rs::UTF_8) {
        return Err(format!("'{}' is a binary file", file_path));
    }
    let lines = split_lines(&String::from_utf8_lossy(&bytes));
    let rel = file_path.trim().replace('\\', "/");
    let path = std::path::Path::new(&rel);

    let newest = if worktree {
        repo.head().ok().and_then(|h| h.peel_to_commit().ok())
    } else {
        Some(resolve_commit(&repo, rev.trim()).map_err(crate::error::user_error)?)
    };
    // A file absent from the commit (new file) has no committed line at all.
    let committed_blob = newest
        .as_ref()
        .and_then(|c| c.tree().ok()?.get_path(path).ok())
        .and_then(|e| repo.find_blob(e.id()).ok());
    let (Some(blob), Some(newest)) = (committed_blob, newest) else {
        if !worktree {
            return Err(format!("'{}' does not exist in this commit", file_path));
        }
        let blame = (1..=lines.len()).map(uncommitted).collect();
        return Ok(FileBlame { lines, blame });
    };

    let mut opts = BlameOptions::new();
    opts.newest_commit(newest.id());
    let committed = repo.blame_file(path, Some(&mut opts)).map_err(crate::error::user_error)?;
    let blame = if worktree {
        // With core.autocrlf the checkout has CRLF while the blob has LF: compare like Git does.
        let has_crlf = |b: &[u8]| b.windows(2).any(|w| w == b"\r\n");
        let buffer: Vec<u8> = if has_crlf(&bytes) && !has_crlf(blob.content()) {
            String::from_utf8_lossy(&bytes).replace("\r\n", "\n").into_bytes()
        } else {
            bytes.clone()
        };
        committed.blame_buffer(&buffer).map_err(crate::error::user_error)?
    } else {
        committed
    };

    let mut cache: HashMap<Oid, (String, i64, String)> = HashMap::new();
    let mut out: Vec<BlameLine> = (1..=lines.len()).map(uncommitted).collect();
    for hunk in blame.iter() {
        let id = hunk.final_commit_id();
        if id.is_zero() {
            continue;
        }
        let (author, date, message) = cache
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
            let n = hunk.final_start_line() + i;
            if let Some(slot) = out.get_mut(n.wrapping_sub(1)) {
                *slot = BlameLine {
                    line_number: n,
                    sha: id.to_string(),
                    author: author.clone(),
                    date,
                    message: message.clone(),
                    committed: true,
                };
            }
        }
    }
    Ok(FileBlame { lines, blame: out })
}

#[cfg(test)]
mod user_error_tests {
    use super::*;

    #[test]
    fn errors_are_cleaned_for_the_user() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        std::fs::write(dir.path().join("a.txt"), "a\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(std::path::Path::new("a.txt")).unwrap();
        index.write().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let sig = git2::Signature::now("t", "t@t").unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[]).unwrap();
        let p = dir.path().to_str().unwrap();
        for err in [
            file_blame(p, "a.txt", Some("0123456789abcdef0123456789abcdef01234567")).unwrap_err(),
            file_blame(p, "missing.txt", Some("HEAD")).unwrap_err(),
        ] {
            assert!(!err.contains("class="), "{err}");
            assert!(!err.contains("code="), "{err}");
        }
    }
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

    fn repo_with_history() -> (tempfile::TempDir, String, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_str().unwrap().to_string();
        git(&p, &["init"]);
        git(&p, &["config", "user.email", "t@t.com"]);
        git(&p, &["config", "user.name", "T"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        std::fs::write(format!("{}/a.txt", p), "one\ntwo\nthree\n").unwrap();
        git(&p, &["add", "."]);
        git(&p, &["commit", "-m", "first"]);
        let first = git(&p, &["rev-parse", "HEAD"]);
        (dir, p, first)
    }

    #[test]
    fn working_tree_blame_marks_uncommitted_lines() {
        let (_dir, p, first) = repo_with_history();
        std::fs::write(format!("{}/a.txt", p), "one\nNEW\ntwo\nthree\n").unwrap();
        let b = file_blame(&p, "a.txt", None).unwrap();
        assert_eq!(b.lines, vec!["one", "NEW", "two", "three"]);
        assert_eq!(b.blame.len(), 4);
        assert!(b.blame[0].committed && b.blame[0].sha == first);
        assert!(!b.blame[1].committed);
        assert_eq!(b.blame[1].message, "Not committed yet");
        assert!(b.blame[2].committed && b.blame[3].committed);
        assert_eq!(b.blame[3].line_number, 4);
    }

    #[test]
    fn working_tree_blame_ignores_crlf_checkout() {
        let (_dir, p, first) = repo_with_history();
        std::fs::write(format!("{}/a.txt", p), "one\r\ntwo\r\nthree\r\n").unwrap();
        let b = file_blame(&p, "a.txt", Some("WORKTREE")).unwrap();
        assert_eq!(b.lines, vec!["one", "two", "three"]);
        assert!(b.blame.iter().all(|l| l.committed && l.sha == first));
    }

    #[test]
    fn new_and_committed_files() {
        let (_dir, p, first) = repo_with_history();
        std::fs::write(format!("{}/new.txt", p), "a\nb").unwrap();
        let b = file_blame(&p, "new.txt", None).unwrap();
        assert_eq!(b.lines, vec!["a", "b"]);
        assert!(b.blame.iter().all(|l| !l.committed));
        let at = file_blame(&p, "a.txt", Some(&first)).unwrap();
        assert_eq!(at.lines.len(), 3);
        assert!(at.blame.iter().all(|l| l.sha == first));
        assert!(file_blame(&p, "new.txt", Some(&first)).is_err());
        assert!(file_blame(&p, "../x", None).is_err());
    }
}
