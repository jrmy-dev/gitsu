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

/// For each line as libgit2 counts them (split on 0x0A bytes), the 0-based index of the
/// decoded line it starts in. In UTF-16 a 0x0A byte is not always a line feed (U+010A is
/// 0A 01 in little-endian), so blame lines and decoded lines can drift apart.
fn git_line_to_text_line(bytes: &[u8], enc: &'static encoding_rs::Encoding) -> Vec<usize> {
    let lf_at = |i: usize| -> bool {
        if enc == encoding_rs::UTF_16LE {
            i % 2 == 0 && bytes.get(i + 1) == Some(&0)
        } else if enc == encoding_rs::UTF_16BE {
            i % 2 == 1 && bytes[i - 1] == 0
        } else {
            true
        }
    };
    let mut map = vec![0];
    let mut text_line = 0;
    for (i, _) in bytes.iter().enumerate().filter(|(_, b)| **b == b'\n') {
        if lf_at(i) {
            text_line += 1;
        }
        map.push(text_line);
    }
    map
}

/// Lines as libgit2 counts them, counting a last empty piece after a final 0x0A.
fn line_count(bytes: &[u8]) -> usize {
    bytes.iter().filter(|&&b| b == b'\n').count() + 1
}

/// Carries the blame of the blob's lines over to `buffer` (the working-tree file), like
/// `git_blame_buffer` but diffing as text: libgit2 skips buffers it deems binary (UTF-16).
fn carry_over(
    old: &[Option<BlameLine>],
    blob: &git2::Blob,
    buffer: &[u8],
) -> Result<Vec<Option<BlameLine>>, String> {
    let mut opts = git2::DiffOptions::new();
    opts.context_lines(0).force_text(true);
    let patch = git2::Patch::from_blob_and_buffer(blob, None, buffer, None, Some(&mut opts))
        .map_err(crate::error::user_error)?;
    let new_len = line_count(buffer);
    let mut out = Vec::with_capacity(new_len);
    let mut o = 0;
    for i in 0..patch.num_hunks() {
        let (h, _) = patch.hunk(i).map_err(crate::error::user_error)?;
        // A pure insertion's old_start is the line before it.
        let changed_from = h.old_start() as usize - usize::from(h.old_lines() > 0);
        while o < changed_from {
            out.push(old.get(o).cloned().flatten());
            o += 1;
        }
        out.extend((0..h.new_lines()).map(|_| None));
        o = changed_from + h.old_lines() as usize;
    }
    while out.len() < new_len {
        out.push(old.get(o).cloned().flatten());
        o += 1;
    }
    out.truncate(new_len);
    Ok(out)
}

/// Blames a whole file: in the working tree (`rev` None, "WIP" or "WORKTREE", uncommitted
/// lines reported with `committed: false`) or at any commit. `encoding` is a WHATWG label
/// (default: UTF-8, or UTF-16 when a BOM says so), as in the file view.
pub fn file_blame(
    repo_path: &str,
    file_path: &str,
    rev: Option<&str>,
    encoding: Option<&str>,
) -> Result<FileBlame, String> {
    use super::file_content::{decode, is_worktree_rev, looks_binary, read_raw, MAX_VIEW_BYTES};
    let repo = Repository::open(repo_path).map_err(crate::error::user_error)?;
    let rev = rev.unwrap_or("");
    let worktree = is_worktree_rev(rev);
    let (bytes, _, _) = read_raw(&repo, rev, file_path, MAX_VIEW_BYTES).map_err(crate::error::user_error)?;
    let bytes = bytes.ok_or_else(|| format!("'{}' is too large to blame", file_path))?;
    let decoded = decode(&bytes, encoding).map_err(crate::error::user_error)?;
    if looks_binary(&bytes, decoded.enc) {
        return Err(format!("'{}' is a binary file", file_path));
    }
    let lines = split_lines(&decoded.text);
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

    let mut cache: HashMap<Oid, (String, i64, String)> = HashMap::new();
    // Blame of each line of the blob as libgit2 counts them; None = not committed.
    let mut pieces: Vec<Option<BlameLine>> = vec![None; line_count(blob.content())];
    for hunk in committed.iter() {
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
            if let Some(slot) = pieces.get_mut(n.wrapping_sub(1)) {
                *slot = Some(BlameLine {
                    line_number: n,
                    sha: id.to_string(),
                    author: author.clone(),
                    date,
                    message: message.clone(),
                    committed: true,
                });
            }
        }
    }
    if worktree {
        // With core.autocrlf the checkout has CRLF while the blob has LF: compare like Git does.
        let has_crlf = |b: &[u8]| b.windows(2).any(|w| w == b"\r\n");
        let buffer: Vec<u8> = if has_crlf(&bytes) && !has_crlf(blob.content()) {
            // On bytes, not text: a lossy UTF-8 round trip would alter non-UTF-8 lines.
            let mut out = Vec::with_capacity(bytes.len());
            for (i, &b) in bytes.iter().enumerate() {
                if !(b == b'\r' && bytes.get(i + 1) == Some(&b'\n')) {
                    out.push(b);
                }
            }
            out
        } else {
            bytes.clone()
        };
        pieces = carry_over(&pieces, &blob, &buffer)?;
    }

    let to_text_line = git_line_to_text_line(&bytes, decoded.enc);
    // A decoded line split into several pieces (UTF-16 only) is uncommitted when any piece
    // is, else it takes the newest commit among them.
    let mut out: Vec<BlameLine> = (1..=lines.len()).map(uncommitted).collect();
    let mut seen = vec![false; lines.len()];
    for (piece, idx) in pieces.into_iter().zip(to_text_line) {
        let (Some(slot), Some(seen)) = (out.get_mut(idx), seen.get_mut(idx)) else { continue };
        let first = !std::mem::replace(seen, true);
        match piece {
            None => *slot = uncommitted(idx + 1),
            Some(b) if first || (slot.committed && b.date > slot.date) => {
                *slot = BlameLine { line_number: idx + 1, ..b };
            }
            Some(_) => {}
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
            file_blame(p, "a.txt", Some("0123456789abcdef0123456789abcdef01234567"), None).unwrap_err(),
            file_blame(p, "missing.txt", Some("HEAD"), None).unwrap_err(),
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
        let b = file_blame(&p, "a.txt", None, None).unwrap();
        assert_eq!(b.lines, vec!["one", "NEW", "two", "three"]);
        assert_eq!(b.blame.len(), 4);
        assert!(b.blame[0].committed && b.blame[0].sha == first);
        assert!(!b.blame[1].committed);
        assert_eq!(b.blame[1].message, "Not committed yet");
        assert!(b.blame[2].committed && b.blame[3].committed);
        assert_eq!(b.blame[3].line_number, 4);
    }

    #[test]
    fn working_tree_blame_follows_insertions_and_deletions() {
        let (_dir, p, first) = repo_with_history();
        std::fs::write(format!("{}/a.txt", p), "zero\none\nthree").unwrap();
        let b = file_blame(&p, "a.txt", None, None).unwrap();
        assert_eq!(b.lines, vec!["zero", "one", "three"]);
        assert!(!b.blame[0].committed);
        assert!(b.blame[1].committed && b.blame[1].sha == first);
        // "three" lost its line feed: changed, as Git sees it.
        assert!(!b.blame[2].committed);
        assert_eq!(b.blame.iter().map(|l| l.line_number).collect::<Vec<_>>(), vec![1, 2, 3]);
    }

    #[test]
    fn working_tree_blame_ignores_crlf_checkout() {
        let (_dir, p, first) = repo_with_history();
        std::fs::write(format!("{}/a.txt", p), "one\r\ntwo\r\nthree\r\n").unwrap();
        let b = file_blame(&p, "a.txt", Some("WORKTREE"), None).unwrap();
        assert_eq!(b.lines, vec!["one", "two", "three"]);
        assert!(b.blame.iter().all(|l| l.committed && l.sha == first));
    }

    #[test]
    fn new_and_committed_files() {
        let (_dir, p, first) = repo_with_history();
        std::fs::write(format!("{}/new.txt", p), "a\nb").unwrap();
        let b = file_blame(&p, "new.txt", None, None).unwrap();
        assert_eq!(b.lines, vec!["a", "b"]);
        assert!(b.blame.iter().all(|l| !l.committed));
        let at = file_blame(&p, "a.txt", Some(&first), None).unwrap();
        assert_eq!(at.lines.len(), 3);
        assert!(at.blame.iter().all(|l| l.sha == first));
        assert!(file_blame(&p, "new.txt", Some(&first), None).is_err());
        assert!(file_blame(&p, "../x", None, None).is_err());
    }

    #[test]
    fn windows_1252_is_decoded_with_the_chosen_encoding() {
        let (_dir, p, _) = repo_with_history();
        std::fs::write(format!("{}/w.txt", p), b"caf\xe9\nabc\n").unwrap();
        git(&p, &["add", "."]);
        git(&p, &["commit", "-m", "latin"]);
        let latin = git(&p, &["rev-parse", "HEAD"]);

        let at = file_blame(&p, "w.txt", Some(&latin), Some("windows-1252")).unwrap();
        assert_eq!(at.lines, vec!["caf\u{e9}", "abc"]);
        assert!(at.blame.iter().all(|l| l.committed && l.sha == latin));
        let utf8 = file_blame(&p, "w.txt", Some(&latin), None).unwrap();
        assert_eq!(utf8.lines[0], "caf\u{FFFD}");

        // A CRLF checkout of the same file still matches the committed lines.
        std::fs::write(format!("{}/w.txt", p), b"caf\xe9\r\nNEW\r\nabc\r\n").unwrap();
        let wt = file_blame(&p, "w.txt", None, Some("windows-1252")).unwrap();
        assert_eq!(wt.lines, vec!["caf\u{e9}", "NEW", "abc"]);
        assert!(wt.blame[0].committed && wt.blame[0].sha == latin);
        assert!(!wt.blame[1].committed);
        assert!(wt.blame[2].committed && wt.blame[2].line_number == 3);
    }

    #[test]
    fn utf16_le_with_bom_is_not_binary_and_lines_match() {
        use crate::git::file_content::encode;
        let (_dir, p, _) = repo_with_history();
        // U+010A is 0A 01 in UTF-16 LE: a 0x0A byte that is not a line feed.
        let committed = encode("h\u{e9}\nlast \u{10a}\n", encoding_rs::UTF_16LE, true).unwrap();
        std::fs::write(format!("{}/u.txt", p), &committed).unwrap();
        git(&p, &["add", "."]);
        git(&p, &["commit", "-m", "utf16"]);
        let sha = git(&p, &["rev-parse", "HEAD"]);

        let at = file_blame(&p, "u.txt", Some(&sha), None).unwrap();
        assert_eq!(at.lines, vec!["h\u{e9}", "last \u{10a}"]);
        assert_eq!(at.blame.len(), 2);
        assert!(at.blame.iter().all(|l| l.committed && l.sha == sha));
        assert_eq!(at.blame[1].line_number, 2);

        let edited = encode("h\u{e9}\nNEW \u{10a}\nlast \u{10a}\n", encoding_rs::UTF_16LE, true).unwrap();
        std::fs::write(format!("{}/u.txt", p), &edited).unwrap();
        let wt = file_blame(&p, "u.txt", None, None).unwrap();
        assert_eq!(wt.lines, vec!["h\u{e9}", "NEW \u{10a}", "last \u{10a}"]);
        assert!(wt.blame[0].committed && wt.blame[0].sha == sha);
        assert!(!wt.blame[1].committed);
        assert!(wt.blame[2].committed && wt.blame[2].sha == sha);
        assert_eq!(wt.blame[2].line_number, 3);
    }
}
