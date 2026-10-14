//! Redo of the last Undo. Undo records the state it left (HEAD, branch) and how to go back
//! (`UndoRecord`); Redo restores the state before the undo, only while HEAD and the branch are
//! still exactly what the undo produced, and never loses working tree content (checkouts are
//! safe, resets are soft or mixed like the undo itself).

use git2::{Oid, Repository};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use super::engine::{commit_label, ensure_clean_state, safe_checkout, GitEngine};
use super::types::{GitError, GitResult};

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum RedoStep {
    /// The undo switched branches (or detached HEAD): check `branch` (full ref) or `oid` out again.
    Checkout { branch: Option<String>, oid: Oid },
    /// The undo moved the branch back with a soft / mixed reset: move it forward again.
    Reset { oid: Oid, soft: bool },
    /// The undo restored the tip before a rebase: move forward with the files checked out.
    Restore { oid: Oid },
}

#[derive(Debug, Clone)]
pub(crate) struct UndoRecord {
    /// HEAD and branch (full ref, None when detached) right after the undo.
    pub after_head: Oid,
    pub after_branch: Option<String>,
    pub step: RedoStep,
    /// What was undone (reflog message), for the description.
    pub operation: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct RedoPlan {
    pub can_redo: bool,
    /// What Redo would do, or why it cannot.
    pub description: String,
    /// The operation that was undone.
    pub operation: String,
}

fn records() -> &'static Mutex<HashMap<String, UndoRecord>> {
    static RECORDS: OnceLock<Mutex<HashMap<String, UndoRecord>>> = OnceLock::new();
    RECORDS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn key(repo_path: &str) -> String {
    crate::repo_manager::path_key(repo_path)
}

/// HEAD commit and checked-out branch (full ref name; None when detached).
pub(crate) fn head_state(repo: &Repository) -> GitResult<(Oid, Option<String>)> {
    let head = repo.head()?;
    let branch = head.is_branch().then(|| head.name().map(str::to_string)).flatten();
    Ok((head.peel_to_commit()?.id(), branch))
}

/// Called by Undo once it succeeded.
pub(crate) fn remember(repo_path: &str, step: RedoStep, operation: &str) {
    let Ok(repo) = Repository::open(repo_path) else { return };
    let Ok((after_head, after_branch)) = head_state(&repo) else { return };
    crate::util::lock(records()).insert(
        key(repo_path),
        UndoRecord { after_head, after_branch, step, operation: operation.to_string() },
    );
}

fn short_branch(full: &str) -> &str {
    full.strip_prefix("refs/heads/").unwrap_or(full)
}

/// What Redo would do now (`record` is the last undo of the repository).
fn plan(repo: &Repository, record: Option<&UndoRecord>) -> RedoPlan {
    let refuse = |why: &str, op: &str| RedoPlan { can_redo: false, description: why.to_string(), operation: op.to_string() };
    let Some(r) = record else { return refuse("Nothing to redo", "") };
    if let Err(e) = ensure_clean_state(repo, "redo") {
        return refuse(&e.to_string(), &r.operation);
    }
    match head_state(repo) {
        Ok((head, branch)) if head == r.after_head && branch == r.after_branch => {}
        _ => return refuse("Cannot redo: HEAD or the branch changed since the undo", &r.operation),
    }
    let description = match &r.step {
        RedoStep::Checkout { branch: Some(b), .. } => format!("Switch to branch '{}' again", short_branch(b)),
        RedoStep::Checkout { branch: None, oid } => format!("Check out {} again (detached HEAD)", commit_label(repo, *oid)),
        RedoStep::Reset { oid, .. } | RedoStep::Restore { oid } => {
            if repo.find_commit(*oid).is_err() {
                return refuse("Cannot redo: the commit is no longer available", &r.operation);
            }
            let on = r.after_branch.as_deref().map(|b| format!("'{}'", short_branch(b))).unwrap_or_else(|| "HEAD".into());
            format!("Move {} forward to {} again", on, commit_label(repo, *oid))
        }
    };
    RedoPlan { can_redo: true, description, operation: r.operation.clone() }
}

pub fn describe_redo(repo_path: &str) -> GitResult<RedoPlan> {
    let repo = Repository::open(repo_path)?;
    let record = crate::util::lock(records()).get(&key(repo_path)).cloned();
    Ok(plan(&repo, record.as_ref()))
}

/// Restores the state before the last undo (see `describe_redo`).
pub fn redo(repo_path: &str) -> GitResult<()> {
    let repo = Repository::open(repo_path)?;
    let record = crate::util::lock(records()).get(&key(repo_path)).cloned();
    let p = plan(&repo, record.as_ref());
    let Some(record) = record.filter(|_| p.can_redo) else { return Err(GitError::Git(p.description)) };
    match record.step {
        RedoStep::Checkout { branch: Some(b), .. } => GitEngine::checkout(repo_path, short_branch(&b))?,
        RedoStep::Checkout { branch: None, oid } => {
            let commit = repo.find_commit(oid)?;
            safe_checkout(&repo, commit.as_object(), "redo")?;
            repo.set_head_detached(oid)?;
        }
        RedoStep::Reset { oid, soft } => {
            let commit = repo.find_commit(oid)?;
            let kind = if soft { git2::ResetType::Soft } else { git2::ResetType::Mixed };
            repo.reset(commit.as_object(), kind, None)?;
        }
        RedoStep::Restore { oid } => super::engine::restore_tip(&repo, oid, "redo")?,
    }
    crate::util::lock(records()).remove(&key(repo_path));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(dir: &str, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().to_string();
        git(&p, &["init", "--initial-branch=main"]);
        git(&p, &["config", "user.email", "me@x.com"]);
        git(&p, &["config", "user.name", "Me"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        for i in 1..=2 {
            std::fs::write(format!("{}/f{}.txt", p, i), format!("{}\n", i)).unwrap();
            git(&p, &["add", "-A"]);
            git(&p, &["commit", "-m", &format!("c{}", i)]);
        }
        (dir, p)
    }

    #[test]
    fn redo_restores_an_undone_commit_and_checkout() {
        let (_d, p) = repo();
        assert!(!describe_redo(&p).unwrap().can_redo);
        let head = git(&p, &["rev-parse", "HEAD"]);
        // Commit undone with a soft reset, then redone.
        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(git(&p, &["log", "-1", "--format=%s"]), "c1");
        let plan = describe_redo(&p).unwrap();
        assert!(plan.can_redo, "{:?}", plan);
        assert!(plan.description.contains("forward"), "{}", plan.description);
        redo(&p).unwrap();
        assert_eq!(git(&p, &["rev-parse", "HEAD"]), head);
        assert_eq!(git(&p, &["status", "--porcelain"]), "", "nothing left staged");
        assert!(!describe_redo(&p).unwrap().can_redo, "one redo per undo");

        // Checkout undone, then redone.
        git(&p, &["checkout", "-b", "topic"]);
        GitEngine::undo_last_operation(&p).unwrap();
        assert_eq!(git(&p, &["rev-parse", "--abbrev-ref", "HEAD"]), "main");
        assert!(describe_redo(&p).unwrap().description.contains("topic"));
        redo(&p).unwrap();
        assert_eq!(git(&p, &["rev-parse", "--abbrev-ref", "HEAD"]), "topic");
    }

    #[test]
    fn redo_refused_once_history_moved_on() {
        let (_d, p) = repo();
        GitEngine::undo_last_operation(&p).unwrap();
        // A new commit after the undo: redoing would drop it.
        std::fs::write(format!("{}/new.txt", p), "n").unwrap();
        git(&p, &["add", "-A"]);
        git(&p, &["commit", "-m", "new"]);
        let plan = describe_redo(&p).unwrap();
        assert!(!plan.can_redo);
        assert!(plan.description.contains("changed since the undo"), "{}", plan.description);
        assert!(redo(&p).is_err());
        assert_eq!(git(&p, &["log", "-1", "--format=%s"]), "new");
    }
}
