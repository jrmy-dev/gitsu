use git2::{Oid, Repository, Sort};
use std::collections::{HashMap, HashSet};
use super::types::*;
use crate::util::truncate_str;
use super::engine::{ensure_clean_state, ensure_no_tracked_changes, resolve_commit, safe_checkout, signature};
use super::signing::{create_signed_commit, sign_enabled};

pub struct RebaseEngine;

impl RebaseEngine {
    pub fn prepare_rebase(repo_path: &str, onto_ref: String) -> GitResult<RebasePlan> {
        let repo = Repository::open(repo_path)?;

        let onto_obj = repo
            .revparse_single(&onto_ref)
            .map_err(|e| GitError::Git(format!("Cannot find ref '{}': {}", onto_ref, e.message())))?;
        let onto_commit = onto_obj.peel_to_commit()?;
        let onto_sha = onto_commit.id().to_string();

        let head = repo.head()?;
        let head_oid = head
            .target()
            .ok_or_else(|| GitError::Git("HEAD has no target".to_string()))?;
        let head_ref = if head.is_branch() { head.name().map(str::to_string) } else { None };

        let mut commits: Vec<RebaseCommitPlan> = Vec::new();
        for oid in rebasable_commits(&repo, head_oid, onto_commit.id())? {
            let commit = repo.find_commit(oid)?;
            let message = commit.summary().unwrap_or("").to_string();
            let author = commit.author().name().unwrap_or("Unknown").to_string();
            commits.push(RebaseCommitPlan {
                sha: oid.to_string(),
                message,
                author,
                action: RebaseAction::Pick,
                order: commits.len(),
            });
        }

        for (i, c) in commits.iter_mut().enumerate() {
            c.order = i;
        }

        Ok(RebasePlan {
            onto_sha,
            onto_branch: onto_ref,
            commits,
            current_idx: None,
            head_sha: Some(head_oid.to_string()),
            head_ref,
        })
    }

    pub fn generate_preview(plan: &RebasePlan) -> RebasePreview {
        let mut estimated_result_commits = 0usize;
        let mut squashed_into: HashMap<String, Vec<String>> = HashMap::new();
        let mut removed_commits: Vec<String> = Vec::new();
        let mut last_pick_sha: Option<String> = None;

        for commit in &plan.commits {
            match commit.action {
                RebaseAction::Pick | RebaseAction::Reword | RebaseAction::Edit => {
                    estimated_result_commits += 1;
                    last_pick_sha = Some(commit.sha.clone());
                }
                RebaseAction::Squash | RebaseAction::Fixup => {
                    if let Some(ref key) = last_pick_sha {
                        squashed_into
                            .entry(key.clone())
                            .or_default()
                            .push(commit.sha.clone());
                    } else {
                        // First commit is squash — treat as pick
                        estimated_result_commits += 1;
                        last_pick_sha = Some(commit.sha.clone());
                    }
                }
                RebaseAction::Drop => {
                    removed_commits.push(commit.sha.clone());
                    last_pick_sha = None;
                }
            }
        }

        RebasePreview {
            plan: plan.clone(),
            estimated_result_commits,
            squashed_into,
            removed_commits,
        }
    }

    /// Rewrites history according to `plan`. New commits are built in memory first;
    /// the branch only moves (with a safe checkout) once every step succeeded, so a
    /// conflict leaves the repository untouched.
    pub fn apply_rebase(repo_path: &str, plan: &RebasePlan) -> GitResult<()> {
        let repo = Repository::open(repo_path)?;
        ensure_clean_state(&repo, "rebase")?;
        ensure_no_tracked_changes(&repo, "rebase")?;
        if let Some(c) = plan.commits.iter().find(|c| c.action == RebaseAction::Edit) {
            return Err(GitError::Git(format!(
                "The 'edit' action is not supported yet (commit {}). Use pick or reword instead.",
                truncate_str(&c.sha, 7)
            )));
        }

        let head = repo.head()?;
        let orig_branch_ref = if head.is_branch() {
            head.name().map(|s| s.to_string())
        } else {
            None
        };

        let onto_oid = resolve_commit(&repo, &plan.onto_sha)?.id();
        validate_plan(&repo, plan, orig_branch_ref.as_deref(), onto_oid)?;
        // Rewritten commits are committed now, by the current user (git's behavior).
        let committer = signature(&repo)?;

        let mut current_oid = onto_oid;
        let mut has_pick = false;

        for commit_plan in &plan.commits {
            match commit_plan.action {
                RebaseAction::Drop => continue,

                RebaseAction::Pick | RebaseAction::Reword | RebaseAction::Edit => {
                    current_oid = Self::cherry_pick_onto(
                        &repo,
                        &committer,
                        &commit_plan.sha,
                        current_oid,
                        if matches!(commit_plan.action, RebaseAction::Reword) {
                            Some(&commit_plan.message)
                        } else {
                            None
                        },
                    )?;
                    has_pick = true;
                }

                RebaseAction::Squash | RebaseAction::Fixup => {
                    if !has_pick {
                        // Treat first squash/fixup as pick
                        current_oid = Self::cherry_pick_onto(
                            &repo,
                            &committer,
                            &commit_plan.sha,
                            current_oid,
                            None,
                        )?;
                        has_pick = true;
                    } else {
                        current_oid = Self::squash_onto(
                            &repo,
                            &committer,
                            &commit_plan.sha,
                            current_oid,
                            matches!(commit_plan.action, RebaseAction::Squash),
                        )?;
                    }
                }
            }
        }

        // Update the working tree first: refuses (without side effects) if it would
        // overwrite anything, e.g. an untracked file in the way.
        let final_commit = repo.find_commit(current_oid)?;
        safe_checkout(&repo, final_commit.as_object(), "rebase")?;

        // Point branch (or detached HEAD) at the final result
        if let Some(ref ref_name) = orig_branch_ref {
            let mut reference = repo.find_reference(ref_name)?;
            reference.set_target(current_oid, "gitsu: interactive rebase")?;
            repo.set_head(ref_name)?;
        } else {
            repo.set_head_detached(current_oid)?;
        }
        Ok(())
    }

    // Cherry-pick `commit_sha` on top of `onto_oid`.
    // If `override_msg` is Some, the new commit uses that message instead.
    fn cherry_pick_onto(
        repo: &Repository,
        committer: &git2::Signature<'_>,
        commit_sha: &str,
        onto_oid: Oid,
        override_msg: Option<&str>,
    ) -> GitResult<Oid> {
        let commit = resolve_commit(repo, commit_sha)?;
        let onto = repo.find_commit(onto_oid)?;

        let base_tree = Self::parent_tree(repo, &commit)?;
        let commit_tree = commit.tree()?;
        let onto_tree = onto.tree()?;

        let mut idx = repo.merge_trees(&base_tree, &onto_tree, &commit_tree, None)?;

        if idx.has_conflicts() {
            return Err(GitError::Git(format!(
                "Conflict cherry-picking {} — rebase aborted",
                truncate_str(commit_sha, 7)
            )));
        }

        let tree_oid = idx.write_tree_to(repo)?;
        if tree_oid == onto_tree.id() {
            // The change is already there: drop the now-empty commit, like git rebase.
            return Ok(onto_oid);
        }
        let tree = repo.find_tree(tree_oid)?;
        let original = commit.message().unwrap_or("");
        let msg = match override_msg {
            Some(m) => reworded_message(original, m),
            None => original.to_string(),
        };

        let new_oid = write_commit(
            repo,
            &commit.author(),
            committer,
            &msg,
            &tree,
            &[&onto],
        )?;
        Ok(new_oid)
    }

    // Squash `commit_sha` into `current_oid`.
    // The resulting commit replaces `current_oid` and has its parents.
    fn squash_onto(
        repo: &Repository,
        committer: &git2::Signature<'_>,
        commit_sha: &str,
        current_oid: Oid,
        append_message: bool,
    ) -> GitResult<Oid> {
        let commit = resolve_commit(repo, commit_sha)?;
        let current = repo.find_commit(current_oid)?;

        // 3-way merge: base = commit's original parent, ours = current, theirs = commit
        let base_tree = Self::parent_tree(repo, &commit)?;
        let commit_tree = commit.tree()?;
        let current_tree = current.tree()?;

        let mut idx = repo.merge_trees(&base_tree, &current_tree, &commit_tree, None)?;

        if idx.has_conflicts() {
            return Err(GitError::Git(format!(
                "Conflict squashing {} — rebase aborted",
                truncate_str(commit_sha, 7)
            )));
        }

        let tree_oid = idx.write_tree_to(repo)?;
        let tree = repo.find_tree(tree_oid)?;

        let current_msg = current.message().unwrap_or("").to_string();
        let msg = if append_message {
            format!(
                "{}\n\n{}",
                current_msg.trim_end(),
                commit.message().unwrap_or("").trim_end()
            )
        } else {
            current_msg
        };

        // New commit replaces current: same parents as current
        let current_parents: Vec<git2::Commit<'_>> = current.parents().collect();
        let parents_refs: Vec<&git2::Commit<'_>> = current_parents.iter().collect();

        let new_oid = write_commit(
            repo,
            &current.author(),
            committer,
            &msg,
            &tree,
            &parents_refs,
        )?;
        Ok(new_oid)
    }

    fn parent_tree<'r>(repo: &'r Repository, commit: &git2::Commit<'r>) -> GitResult<git2::Tree<'r>> {
        if commit.parent_count() > 0 {
            Ok(commit.parent(0)?.tree()?)
        } else {
            // Root commit: use the empty tree
            let empty_oid = repo.treebuilder(None)?.write()?;
            Ok(repo.find_tree(empty_oid)?)
        }
    }
}

/// Commits `git rebase -i` would offer: in HEAD but not in `onto`, oldest first,
/// merge commits left out (they are linearized, as git does by default).
fn rebasable_commits(repo: &Repository, head: Oid, onto: Oid) -> GitResult<Vec<Oid>> {
    let mut revwalk = repo.revwalk()?;
    revwalk.push(head)?;
    revwalk.hide(onto)?;
    revwalk.set_sorting(Sort::TOPOLOGICAL | Sort::REVERSE)?;
    let mut out = Vec::new();
    for oid in revwalk {
        let oid = oid?;
        if repo.find_commit(oid)?.parent_count() <= 1 {
            out.push(oid);
        }
    }
    Ok(out)
}

/// The plan comes back from the UI: make sure it still describes this branch exactly,
/// so a stale or edited plan can neither drop commits silently nor import foreign ones.
fn validate_plan(repo: &Repository, plan: &RebasePlan, head_ref: Option<&str>, onto: Oid) -> GitResult<()> {
    let stale = || {
        GitError::Git("The branch has changed since this rebase was prepared. Reopen the interactive rebase.".to_string())
    };
    let head = repo.head()?.peel_to_commit()?.id();
    if let Some(expected) = &plan.head_sha {
        if Oid::from_str(expected).ok() != Some(head) {
            return Err(stale());
        }
    }
    if plan.head_ref.is_some() && plan.head_ref.as_deref() != head_ref {
        return Err(stale());
    }
    let range: HashSet<Oid> = rebasable_commits(repo, head, onto)?.into_iter().collect();
    let mut planned = HashSet::new();
    for c in &plan.commits {
        let oid = resolve_commit(repo, &c.sha)?.id();
        if !range.contains(&oid) {
            return Err(GitError::Git(format!(
                "Commit {} is not part of the commits being rebased",
                truncate_str(&c.sha, 7)
            )));
        }
        if !planned.insert(oid) {
            return Err(GitError::Git(format!("Commit {} appears twice in the plan", truncate_str(&c.sha, 7))));
        }
    }
    if planned.len() != range.len() {
        return Err(stale());
    }
    Ok(())
}

/// The plan carries only the subject line: a reword that keeps a single line
/// replaces the subject and preserves the original body.
fn reworded_message(original: &str, new_msg: &str) -> String {
    let new_msg = new_msg.trim_end();
    if new_msg.contains('\n') {
        return format!("{}\n", new_msg);
    }
    let body = original
        .split_once('\n')
        .map(|(_, rest)| rest.trim())
        .unwrap_or("");
    if body.is_empty() {
        format!("{}\n", new_msg)
    } else {
        format!("{}\n\n{}\n", new_msg, body)
    }
}

/// Rewritten commits are signed when `commit.gpgsign` is set, like `git rebase`.
fn write_commit(
    repo: &Repository,
    author: &git2::Signature<'_>,
    committer: &git2::Signature<'_>,
    message: &str,
    tree: &git2::Tree<'_>,
    parents: &[&git2::Commit<'_>],
) -> GitResult<Oid> {
    if sign_enabled(repo, false) {
        create_signed_commit(repo, author, committer, message, tree, parents)
    } else {
        Ok(repo.commit(None, author, committer, message, tree, parents)?)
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

    fn commit(dir: &str, file: &str, content: &str, msg: &str) {
        std::fs::write(format!("{}/{}", dir, file), content).unwrap();
        git(dir, &["add", "-A"]);
        git(dir, &["-c", "user.name=Original", "-c", "user.email=orig@x.com", "commit", "-m", msg]);
    }

    /// main: base, m1; topic (from base): t1, t2, merge of `side`, t3.
    fn setup() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().to_string();
        git(&p, &["init", "--initial-branch=main"]);
        git(&p, &["config", "user.email", "me@x.com"]);
        git(&p, &["config", "user.name", "Me"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        commit(&p, "base.txt", "base\n", "base");
        git(&p, &["checkout", "-b", "side"]);
        commit(&p, "side.txt", "side\n", "side");
        git(&p, &["checkout", "main"]);
        git(&p, &["checkout", "-b", "topic"]);
        commit(&p, "t1.txt", "t1\n", "t1");
        commit(&p, "t2.txt", "t2\n", "t2");
        git(&p, &["-c", "user.name=Original", "-c", "user.email=orig@x.com", "merge", "--no-ff", "side", "-m", "merge side"]);
        commit(&p, "t3.txt", "t3\n", "t3");
        git(&p, &["checkout", "main"]);
        commit(&p, "m1.txt", "m1\n", "m1");
        git(&p, &["checkout", "topic"]);
        (dir, p)
    }

    #[test]
    fn prepare_skips_merge_commits_and_records_head() {
        let (_dir, p) = setup();
        let plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        let messages: Vec<&str> = plan.commits.iter().map(|c| c.message.as_str()).collect();
        assert_eq!(messages.len(), 4, "{:?}", messages);
        assert!(!messages.contains(&"merge side"));
        let pos = |m: &str| messages.iter().position(|x| *x == m).unwrap();
        assert!(pos("t1") < pos("t2") && pos("t2") < pos("t3"), "oldest first: {:?}", messages);
        assert!(messages.contains(&"side"));
        assert_eq!(plan.head_sha.as_deref(), Some(git(&p, &["rev-parse", "HEAD"]).as_str()));
        assert_eq!(plan.head_ref.as_deref(), Some("refs/heads/topic"));
    }

    #[test]
    fn apply_uses_current_committer_and_keeps_author() {
        let (_dir, p) = setup();
        let plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        RebaseEngine::apply_rebase(&p, &plan).unwrap();
        let repo = Repository::open(&p).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.summary(), Some("t3"));
        assert_eq!(head.author().name(), Some("Original"));
        assert_eq!(head.committer().name(), Some("Me"));
        assert_eq!(head.parent_count(), 1, "history linearized");
    }

    #[test]
    fn apply_refuses_stale_or_tampered_plans() {
        let (_dir, p) = setup();
        let plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();

        let mut missing = plan.clone();
        missing.commits.pop();
        assert!(RebaseEngine::apply_rebase(&p, &missing).is_err(), "a commit missing from the plan");

        let mut foreign = plan.clone();
        foreign.commits[0].sha = git(&p, &["rev-parse", "main"]);
        let err = RebaseEngine::apply_rebase(&p, &foreign).unwrap_err().to_string();
        assert!(err.contains("not part of"), "{}", err);

        commit(&p, "t4.txt", "t4\n", "t4");
        let err = RebaseEngine::apply_rebase(&p, &plan).unwrap_err().to_string();
        assert!(err.contains("changed since"), "{}", err);
        assert_eq!(git(&p, &["log", "-1", "--format=%s"]), "t4", "nothing rewritten");
    }

    #[test]
    fn apply_drops_commits_that_become_empty() {
        let (_dir, p) = setup();
        git(&p, &["checkout", "main"]);
        commit(&p, "t1.txt", "t1\n", "same as t1 on main");
        git(&p, &["checkout", "topic"]);
        let plan = RebaseEngine::prepare_rebase(&p, "main".to_string()).unwrap();
        RebaseEngine::apply_rebase(&p, &plan).unwrap();
        let log = git(&p, &["log", "--format=%s", "main..topic"]);
        assert!(!log.lines().any(|l| l == "t1"), "{}", log);
        assert!(log.contains("t2") && log.contains("t3"), "{}", log);
    }
}
