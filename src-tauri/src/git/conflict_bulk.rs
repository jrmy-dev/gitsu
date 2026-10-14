//! Conflict actions on several files at once (take ours / theirs, mark resolved) and "mark as
//! conflicted again", which brings back the conflict stages Git keeps after a resolution (the
//! index's resolve-undo data, written by Git and libgit2 when a conflicted path is resolved).

use git2::{Repository, RepositoryState};
use std::collections::BTreeSet;

use super::engine::{conflicted_paths, list_paths, validate_workdir_path, GitEngine};
use super::types::*;

fn git_err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

fn workdir(repo: &Repository) -> GitResult<String> {
    repo.workdir()
        .map(|w| w.to_string_lossy().into_owned())
        .ok_or_else(|| git_err("Bare repositories have no working tree"))
}

/// Runs `action` on every path, going on after a failure; the error lists what failed.
fn each(paths: &[String], action: impl Fn(&str) -> GitResult<()>) -> GitResult<()> {
    if paths.is_empty() {
        return Err(git_err("No file selected"));
    }
    let mut failed: Vec<String> = Vec::new();
    let mut first_error = String::new();
    for p in paths {
        if let Err(e) = action(p) {
            if first_error.is_empty() {
                first_error = e.to_string();
            }
            failed.push(p.clone());
        }
    }
    if failed.is_empty() {
        return Ok(());
    }
    let done = paths.len() - failed.len();
    Err(git_err(format!(
        "{} of {} files could not be handled ({}): {}",
        failed.len(),
        paths.len(),
        list_paths(&failed),
        first_error
    ) + &if done > 0 { format!(" The other {} were.", done) } else { String::new() }))
}

/// Takes our or their side for each conflicted path (Git LFS files included: their pointer is
/// staged, the caller materializes the content).
pub fn resolve_many(repo_path: &str, paths: &[String], strategy: ConflictStrategy) -> GitResult<()> {
    if !matches!(strategy, ConflictStrategy::Ours | ConflictStrategy::Theirs) {
        return Err(git_err("Only Ours or Theirs can be applied to several files"));
    }
    each(paths, |p| GitEngine::resolve_conflict(repo_path, p, strategy.clone()))
}

/// Stages each path as it is on disk (`git add`), ending its conflict.
pub fn mark_resolved_many(repo_path: &str, paths: &[String]) -> GitResult<()> {
    each(paths, |p| GitEngine::mark_resolved(repo_path, p))
}

/// Paths resolved during the current operation whose conflict can be brought back: listed in
/// the index's resolve-undo data and not conflicted now. Empty outside a merge, rebase,
/// cherry-pick, revert or `git am` unless conflicts remain (a stash applied with conflicts),
/// since Git keeps that data after the operation's commit.
pub fn resolved_paths(repo_path: &str) -> GitResult<Vec<String>> {
    let repo = Repository::open(repo_path)?;
    let conflicted = conflicted_paths(&repo)?;
    if repo.state() == RepositoryState::Clean && conflicted.is_empty() {
        return Ok(Vec::new());
    }
    let out = crate::util::run_git(&workdir(&repo)?, &["ls-files", "--resolve-undo", "-z"]).map_err(git_err)?;
    let current: BTreeSet<&str> = conflicted.iter().map(String::as_str).collect();
    Ok(parse_resolve_undo(&out).into_iter().filter(|p| !current.contains(p.as_str())).collect())
}

/// Paths of `git ls-files --resolve-undo -z` (`<mode> <id> <stage>\t<path>` records).
fn parse_resolve_undo(out: &str) -> Vec<String> {
    out.split('\0')
        .filter_map(|r| r.split_once('\t').map(|(_, p)| p.to_string()))
        .filter(|p| !p.is_empty())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

/// Puts the conflict stages of `paths` back in the index (`git update-index --unresolve`); the
/// working files are left as they are. Refused for paths without resolve-undo data.
pub fn unresolve(repo_path: &str, paths: &[String]) -> GitResult<()> {
    let rels = paths.iter().map(|p| validate_workdir_path(p)).collect::<GitResult<Vec<_>>>()?;
    if rels.is_empty() {
        return Err(git_err("No file selected"));
    }
    let available = resolved_paths(repo_path)?;
    let missing: Vec<String> = rels.iter().filter(|p| !available.contains(p)).cloned().collect();
    if !missing.is_empty() {
        return Err(git_err(format!(
            "Git kept no conflict information for {}: it can only be marked as conflicted again while the operation that resolved it is in progress",
            list_paths(&missing)
        )));
    }
    let repo = Repository::open(repo_path)?;
    let mut args: Vec<&str> = vec!["update-index", "--unresolve", "--"];
    args.extend(rels.iter().map(String::as_str));
    crate::util::run_git(&workdir(&repo)?, &args).map_err(git_err)?;
    let now = conflicted_paths(&Repository::open(repo_path)?)?;
    let still: Vec<String> = rels.iter().filter(|p| !now.contains(p)).cloned().collect();
    if !still.is_empty() {
        return Err(git_err(format!("Git could not bring back the conflict of {}", list_paths(&still))));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn git(dir: &str, args: &[&str]) -> String {
        let out = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    fn conflicted_repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().into_owned();
        git(&p, &["init", "-q", "-b", "main"]);
        git(&p, &["config", "user.name", "T"]);
        git(&p, &["config", "user.email", "t@example.com"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        for f in ["a.txt", "b.txt", "c.txt"] {
            std::fs::write(Path::new(&p).join(f), "base\n").unwrap();
        }
        git(&p, &["add", "."]);
        git(&p, &["commit", "-q", "-m", "base"]);
        git(&p, &["checkout", "-q", "-b", "topic"]);
        for f in ["a.txt", "b.txt", "c.txt"] {
            std::fs::write(Path::new(&p).join(f), "theirs\n").unwrap();
        }
        git(&p, &["commit", "-q", "-am", "theirs"]);
        git(&p, &["checkout", "-q", "main"]);
        for f in ["a.txt", "b.txt", "c.txt"] {
            std::fs::write(Path::new(&p).join(f), "ours\n").unwrap();
        }
        git(&p, &["commit", "-q", "-am", "ours"]);
        git(&p, &["merge", "-q", "topic"]);
        (dir, p)
    }

    fn read(dir: &str, f: &str) -> String {
        std::fs::read_to_string(Path::new(dir).join(f)).unwrap()
    }

    #[test]
    fn bulk_ours_theirs_and_mark_resolved() {
        let (_d, p) = conflicted_repo();
        resolve_many(&p, &["a.txt".into(), "b.txt".into()], ConflictStrategy::Ours).unwrap();
        assert_eq!((read(&p, "a.txt").as_str(), read(&p, "b.txt").as_str()), ("ours\n", "ours\n"));
        std::fs::write(Path::new(&p).join("c.txt"), "hand merged\n").unwrap();
        mark_resolved_many(&p, &["c.txt".into()]).unwrap();
        let repo = Repository::open(&p).unwrap();
        assert!(conflicted_paths(&repo).unwrap().is_empty());
        assert_eq!(git(&p, &["show", ":c.txt"]), "hand merged\n");
        assert!(resolve_many(&p, &["a.txt".into()], ConflictStrategy::Both).is_err());
        let e = resolve_many(&p, &["a.txt".into()], ConflictStrategy::Theirs).unwrap_err().to_string();
        assert!(e.contains("1 of 1") && e.contains("a.txt"), "{}", e);
    }

    #[test]
    fn resolved_files_can_be_marked_as_conflicted_again() {
        let (_d, p) = conflicted_repo();
        resolve_many(&p, &["a.txt".into()], ConflictStrategy::Theirs).unwrap();
        mark_resolved_many(&p, &["b.txt".into()]).unwrap();
        assert_eq!(resolved_paths(&p).unwrap(), vec!["a.txt".to_string(), "b.txt".to_string()]);
        unresolve(&p, &["a.txt".into(), "b.txt".into()]).unwrap();
        let repo = Repository::open(&p).unwrap();
        assert_eq!(conflicted_paths(&repo).unwrap(), vec!["a.txt", "b.txt", "c.txt"]);
        assert_eq!(read(&p, "a.txt"), "theirs\n", "the working file is kept");
        assert!(unresolve(&p, &["c.txt".into()]).is_err(), "still conflicted: nothing to bring back");

        // After the merge is committed, nothing is offered any more.
        resolve_many(&p, &["a.txt".into(), "b.txt".into(), "c.txt".into()], ConflictStrategy::Ours).unwrap();
        GitEngine::complete_merge(&p, None, true).unwrap();
        assert!(resolved_paths(&p).unwrap().is_empty());
        assert!(unresolve(&p, &["a.txt".into()]).is_err());
    }

    #[test]
    fn parses_resolve_undo_records() {
        let out = "100644 aaaa 1\ta b.txt\x00100644 bbbb 2\ta b.txt\x00100644 cccc 3\tdir/c.txt\x00";
        assert_eq!(parse_resolve_undo(out), vec!["a b.txt".to_string(), "dir/c.txt".to_string()]);
        assert!(parse_resolve_undo("").is_empty());
    }
}
