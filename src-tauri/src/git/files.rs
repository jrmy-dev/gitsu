//! Repository file list for the "open file" pickers: tracked paths from the index plus
//! untracked ones from a bounded working-tree walk that respects `.gitignore`.
use serde::Serialize;
use std::collections::HashSet;
use std::path::Path;

/// Paths are relative to the working tree, with `/` separators, sorted.
#[derive(Debug, Serialize)]
pub struct FileList {
    pub tracked: Vec<String>,
    pub untracked: Vec<String>,
    /// Tracked paths added to the index but not in HEAD yet (a subset of `tracked`).
    pub index_only: Vec<String>,
    /// The repository has more than `limit` files: the lists were cut.
    pub truncated: bool,
}

pub fn list_files(repo_path: &str, limit: usize) -> Result<FileList, git2::Error> {
    let repo = git2::Repository::open(repo_path)?;
    let index = repo.index()?;
    let mut seen = HashSet::new();
    let mut tracked = Vec::new();
    let mut truncated = false;
    for entry in index.iter() {
        // Submodule gitlinks have no content to open.
        if entry.mode == GITLINK_MODE {
            continue;
        }
        // A conflicted path has one index entry per stage.
        let path = String::from_utf8_lossy(&entry.path).into_owned();
        if !seen.insert(path.clone()) {
            continue;
        }
        if tracked.len() >= limit {
            truncated = true;
            break;
        }
        tracked.push(path);
    }

    let mut untracked = Vec::new();
    // The index alone fills the list: untracked files could only be cut, so don't walk.
    if tracked.len() >= limit {
        truncated = true;
    } else if let Some(workdir) = repo.workdir() {
        truncated = walk_untracked(&repo, workdir, &seen, limit - tracked.len(), &mut untracked);
    }
    tracked.sort_unstable();
    untracked.sort_unstable();
    let index_only = index_only_paths(&repo, &seen)?;
    Ok(FileList { tracked, untracked, index_only, truncated })
}

const GITLINK_MODE: u32 = 0o160000;

/// Listed tracked paths that are new in the index compared to HEAD (all of them on an unborn branch).
fn index_only_paths(repo: &git2::Repository, listed: &HashSet<String>) -> Result<Vec<String>, git2::Error> {
    let mut opts = git2::StatusOptions::new();
    opts.show(git2::StatusShow::Index).include_untracked(false).exclude_submodules(true);
    let mut out: Vec<String> = repo
        .statuses(Some(&mut opts))?
        .iter()
        .filter(|e| e.status().is_index_new())
        .filter_map(|e| e.path().map(str::to_string))
        .filter(|p| listed.contains(p))
        .collect();
    out.sort_unstable();
    Ok(out)
}

/// Collects untracked, non-ignored files (depth-first, sorted per directory) until `budget`
/// is reached; returns true when more remained. Ignored directories, nested repositories
/// and `.git` are never entered, so the cost is bounded by what is listed, unlike a status
/// scan that classifies the whole tree first.
fn walk_untracked(
    repo: &git2::Repository,
    workdir: &Path,
    tracked: &HashSet<String>,
    budget: usize,
    out: &mut Vec<String>,
) -> bool {
    let mut stack: Vec<String> = vec![String::new()];
    while let Some(rel_dir) = stack.pop() {
        let Ok(read) = std::fs::read_dir(workdir.join(&rel_dir)) else { continue };
        let mut entries: Vec<(String, bool)> = read
            .filter_map(|e| e.ok())
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                // file_type() does not follow symlinks: a linked folder is listed as a file, as Git does.
                let is_dir = e.file_type().ok()?.is_dir();
                Some((name, is_dir))
            })
            .collect();
        entries.sort_unstable();
        let mut subdirs = Vec::new();
        for (name, is_dir) in entries {
            if name == ".git" {
                continue;
            }
            let rel = if rel_dir.is_empty() { name } else { format!("{rel_dir}/{name}") };
            if is_dir {
                if workdir.join(&rel).join(".git").exists() || repo.is_path_ignored(&rel).unwrap_or(false) {
                    continue;
                }
                subdirs.push(rel);
            } else if !tracked.contains(&rel) && !repo.is_path_ignored(&rel).unwrap_or(false) {
                if out.len() >= budget {
                    return true;
                }
                out.push(rel);
            }
        }
        // Reversed so the stack pops them in name order.
        stack.extend(subdirs.into_iter().rev());
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo_with_files() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        std::fs::create_dir_all(dir.path().join("src/deep")).unwrap();
        std::fs::write(dir.path().join("b.txt"), "b").unwrap();
        std::fs::write(dir.path().join("src/deep/a.rs"), "a").unwrap();
        std::fs::write(dir.path().join("new.md"), "n").unwrap();
        std::fs::create_dir_all(dir.path().join("fresh")).unwrap();
        std::fs::write(dir.path().join("fresh/x.txt"), "x").unwrap();
        std::fs::write(dir.path().join(".gitignore"), "*.log\n").unwrap();
        std::fs::write(dir.path().join("debug.log"), "ignored").unwrap();
        let mut index = repo.index().unwrap();
        for p in ["b.txt", "src/deep/a.rs", ".gitignore"] {
            index.add_path(Path::new(p)).unwrap();
        }
        index.write().unwrap();
        dir
    }

    #[test]
    fn lists_tracked_and_untracked_without_ignored() {
        let dir = repo_with_files();
        let list = list_files(dir.path().to_str().unwrap(), 1000).unwrap();
        assert_eq!(list.tracked, vec![".gitignore", "b.txt", "src/deep/a.rs"]);
        assert_eq!(list.untracked, vec!["fresh/x.txt", "new.md"]);
        assert!(!list.truncated);
    }

    #[test]
    fn marks_index_only_files_and_skips_gitlinks() {
        let dir = repo_with_files();
        let repo = git2::Repository::open(dir.path()).unwrap();
        let sig = git2::Signature::now("t", "t@t").unwrap();
        let mut index = repo.index().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[]).unwrap();
        index.add_path(Path::new("new.md")).unwrap();
        let gitlink = git2::IndexEntry {
            ctime: git2::IndexTime::new(0, 0),
            mtime: git2::IndexTime::new(0, 0),
            dev: 0,
            ino: 0,
            mode: GITLINK_MODE,
            uid: 0,
            gid: 0,
            file_size: 0,
            id: tree.id(),
            flags: 0,
            flags_extended: 0,
            path: b"sub".to_vec(),
        };
        index.add(&gitlink).unwrap();
        index.write().unwrap();
        let list = list_files(dir.path().to_str().unwrap(), 1000).unwrap();
        assert_eq!(list.index_only, vec!["new.md"]);
        assert!(list.tracked.contains(&"new.md".to_string()));
        assert!(!list.tracked.contains(&"sub".to_string()));
    }

    #[test]
    fn deleted_tracked_file_is_still_listed() {
        let dir = repo_with_files();
        std::fs::remove_file(dir.path().join("b.txt")).unwrap();
        let list = list_files(dir.path().to_str().unwrap(), 1000).unwrap();
        assert!(list.tracked.contains(&"b.txt".to_string()));
    }

    #[test]
    fn caps_large_repositories() {
        let dir = repo_with_files();
        let list = list_files(dir.path().to_str().unwrap(), 4).unwrap();
        assert!(list.truncated);
        assert_eq!(list.tracked.len() + list.untracked.len(), 4);
        let tiny = list_files(dir.path().to_str().unwrap(), 2).unwrap();
        assert!(tiny.truncated);
        assert_eq!(tiny.tracked.len(), 2);
        assert!(tiny.untracked.is_empty());
    }

    #[test]
    fn walk_skips_ignored_dirs_nested_repos_and_stops_at_the_cap() {
        let dir = repo_with_files();
        std::fs::create_dir_all(dir.path().join("target/sub")).unwrap();
        std::fs::write(dir.path().join("target/sub/out.bin"), "x").unwrap();
        std::fs::write(dir.path().join(".gitignore"), "*.log\ntarget/\n").unwrap();
        let nested = dir.path().join("vendor/lib");
        git2::Repository::init(&nested).unwrap();
        std::fs::write(nested.join("inner.txt"), "i").unwrap();
        let list = list_files(dir.path().to_str().unwrap(), 1000).unwrap();
        assert_eq!(list.untracked, vec!["fresh/x.txt", "new.md"]);

        // Exactly at the cap: nothing more remains, not truncated.
        let exact = list_files(dir.path().to_str().unwrap(), 5).unwrap();
        assert!(!exact.truncated);
        assert_eq!(exact.untracked.len(), 2);
    }

    #[test]
    fn index_at_the_cap_skips_the_walk() {
        let dir = repo_with_files();
        let list = list_files(dir.path().to_str().unwrap(), 3).unwrap();
        assert_eq!(list.tracked.len(), 3);
        assert!(list.untracked.is_empty());
        assert!(list.truncated);
    }

    #[test]
    fn not_a_repository_fails() {
        let dir = tempfile::tempdir().unwrap();
        assert!(list_files(dir.path().to_str().unwrap(), 10).is_err());
    }
}
