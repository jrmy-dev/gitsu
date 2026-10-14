//! History of one file, following renames, through `git log --follow` (libgit2 has no
//! rename-following log). The output is NUL / record-separator delimited, so paths and
//! subjects with any character parse safely.
use serde::Serialize;

/// One commit that touched the file, with the file's path in that commit.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FileHistoryEntry {
    pub sha: String,
    pub parents: Vec<String>,
    pub author: String,
    pub author_email: String,
    /// Author time, seconds since the Unix epoch.
    pub date: i64,
    pub message: String,
    /// Path of the file in this commit.
    pub path: String,
    /// Path before this commit when it renamed or copied the file.
    pub old_path: Option<String>,
    /// Git status letter: A, M, D, R, C, T.
    pub status: String,
}

const RECORD: char = '\u{1e}';
const FIELD: char = '\u{1f}';

pub fn file_history(repo_path: &str, path: &str, skip: usize, limit: usize) -> Result<Vec<FileHistoryEntry>, String> {
    let path = path.trim().replace('\\', "/");
    if path.is_empty() {
        return Err("No file given".to_string());
    }
    let skip = format!("--skip={skip}");
    let max = format!("--max-count={}", limit.max(1));
    let out = crate::util::run_git(
        repo_path,
        &[
            "--literal-pathspecs",
            "-c",
            "core.quotePath=false",
            "log",
            "--follow",
            "--name-status",
            "-z",
            "--no-color",
            "--format=%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s",
            &skip,
            &max,
            "--",
            &path,
        ],
    )?;
    Ok(parse_log(&out))
}

fn parse_log(out: &str) -> Vec<FileHistoryEntry> {
    out.split(RECORD).filter_map(parse_record).collect()
}

fn parse_record(record: &str) -> Option<FileHistoryEntry> {
    // The header ends at the first newline or NUL (neither can appear in a subject).
    let (header, changes) = match record.find(['\n', '\0']) {
        Some(i) => (&record[..i], &record[i + 1..]),
        None => (record, ""),
    };
    let mut f = header.split(FIELD);
    let sha = f.next()?.trim().to_string();
    if sha.is_empty() {
        return None;
    }
    let parents = f.next().unwrap_or("").split_whitespace().map(str::to_string).collect();
    let author = f.next().unwrap_or("").to_string();
    let author_email = f.next().unwrap_or("").to_string();
    let date = f.next().and_then(|d| d.trim().parse().ok()).unwrap_or(0);
    let message = f.next().unwrap_or("").to_string();

    let mut tokens = changes.split('\0').map(|t| t.trim_matches('\n')).filter(|t| !t.is_empty());
    let code = tokens.next().unwrap_or("");
    let status = code.chars().next().map(|c| c.to_string()).unwrap_or_default();
    let (path, old_path) = if matches!(status.as_str(), "R" | "C") {
        let old = tokens.next()?.to_string();
        (tokens.next()?.to_string(), Some(old))
    } else {
        (tokens.next().unwrap_or("").to_string(), None)
    };
    Some(FileHistoryEntry { sha, parents, author, author_email, date, message, path, old_path, status })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(dir: &str, args: &[&str]) {
        let ok = Command::new("git").args(args).current_dir(dir).output().unwrap().status.success();
        assert!(ok, "git {:?} failed", args);
    }

    #[test]
    fn follows_renames_with_the_path_at_each_commit() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_str().unwrap();
        git(p, &["init", "-q"]);
        git(p, &["config", "user.email", "t@t.com"]);
        git(p, &["config", "user.name", "Tester"]);
        std::fs::write(dir.path().join("old name.txt"), "one\ntwo\nthree\nfour\n").unwrap();
        std::fs::write(dir.path().join("other.txt"), "x\n").unwrap();
        git(p, &["add", "."]);
        git(p, &["commit", "-qm", "first: add"]);
        git(p, &["mv", "old name.txt", "new.txt"]);
        git(p, &["commit", "-qm", "rename it"]);
        std::fs::write(dir.path().join("new.txt"), "one\ntwo\nthree\nfour\nfive\n").unwrap();
        std::fs::write(dir.path().join("other.txt"), "y\n").unwrap();
        git(p, &["commit", "-qam", "edit both"]);

        let h = file_history(p, "new.txt", 0, 50).unwrap();
        assert_eq!(h.len(), 3);
        assert_eq!(h[0].message, "edit both");
        assert_eq!((h[0].status.as_str(), h[0].path.as_str()), ("M", "new.txt"));
        assert_eq!(h[1].status, "R");
        assert_eq!(h[1].path, "new.txt");
        assert_eq!(h[1].old_path.as_deref(), Some("old name.txt"));
        assert_eq!((h[2].status.as_str(), h[2].path.as_str()), ("A", "old name.txt"));
        assert!(h[2].parents.is_empty());
        assert_eq!(h[0].parents, vec![h[1].sha.clone()]);
        assert_eq!(h[0].author, "Tester");
        assert!(h[0].date > 0);

        let page = file_history(p, "new.txt", 1, 1).unwrap();
        assert_eq!(page.len(), 1);
        assert_eq!(page[0].sha, h[1].sha);
    }

    #[test]
    fn parses_subjects_with_separators_and_unicode_paths() {
        let raw = "\u{1e}abc\u{1f}p1 p2\u{1f}Zoé\u{1f}z@e\u{1f}42\u{1f}fix: a\tb\n\nM\0dir/é.txt\0";
        let h = parse_log(raw);
        assert_eq!(h.len(), 1);
        assert_eq!(h[0].parents, vec!["p1", "p2"]);
        assert_eq!(h[0].message, "fix: a\tb");
        assert_eq!(h[0].path, "dir/é.txt");
        assert_eq!(h[0].date, 42);
    }
}
