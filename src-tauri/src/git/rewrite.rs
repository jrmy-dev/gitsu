//! History rewriting from the graph (reword, drop, move up / down, squash, fixup into
//! parent, edit): each request becomes an interactive rebase plan over the current branch's
//! first-parent chain, run like any other plan by `RebaseEngine::apply_rebase`.

use git2::{Oid, Repository};
use serde::{Deserialize, Serialize};

use super::engine::{ensure_clean_state, head_upstream, published_in, resolve_commit, short_sha};
use super::rebase::plan_commits;
use super::types::*;

#[derive(Debug, Clone, Deserialize)]
pub struct RewriteRequest {
    /// "reword", "drop", "move-up" (later in history), "move-down" (earlier), "squash",
    /// "fixup" (into the parent) or "edit".
    pub kind: String,
    pub shas: Vec<String>,
    /// New message for "reword", combined message for "squash".
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RewritePlan {
    pub plan: RebasePlan,
    /// Remote-tracking branch already containing the oldest rewritten commit: rewriting it
    /// means a force push.
    pub published: Option<String>,
    /// `published` is the current branch's upstream: a plain force push of this branch
    /// overwrites it. False when only another remote branch contains the commit.
    pub published_upstream: bool,
    /// Commits rewritten (from the oldest one up to HEAD).
    pub rewritten: usize,
}

fn err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

/// Builds the rebase plan for `req` (validated against the current branch).
pub fn plan_rewrite(repo_path: &str, req: &RewriteRequest) -> GitResult<RewritePlan> {
    let repo = Repository::open(repo_path)?;
    ensure_clean_state(&repo, "rewrite history")?;
    if req.shas.is_empty() {
        return Err(err("No commit selected"));
    }
    let head = repo.head().map_err(|_| err("The repository has no commits yet"))?;
    let head_ref = if head.is_branch() { head.name().map(str::to_string) } else { None };
    let head_oid = head.peel_to_commit()?.id();
    let targets: Vec<Oid> = req.shas.iter().map(|s| Ok(resolve_commit(&repo, s)?.id())).collect::<GitResult<_>>()?;

    // The current branch's first-parent chain, newest first, down to the deepest target.
    let mut chain: Vec<Oid> = Vec::new();
    let mut found = 0;
    let mut cur = Some(repo.find_commit(head_oid)?);
    while let Some(c) = cur {
        chain.push(c.id());
        if targets.contains(&c.id()) {
            found += 1;
            if found == targets.len() {
                break;
            }
        }
        cur = c.parent(0).ok();
    }
    if let Some(missing) = targets.iter().find(|t| !chain.contains(t)) {
        return Err(err(format!(
            "Commit {} is not on the current branch (its first-parent history): check out its branch first",
            short_sha(*missing)
        )));
    }
    let mut depth = targets.iter().map(|t| chain.iter().position(|c| c == t).unwrap_or(0)).max().unwrap_or(0);
    // Moving a commit below its parent, or melding it into its parent, rewrites the parent too.
    if matches!(req.kind.as_str(), "move-down" | "fixup") {
        let parent = repo.find_commit(chain[depth])?.parent(0).ok();
        match parent {
            Some(p) => {
                if chain.len() <= depth + 1 {
                    chain.push(p.id());
                }
                depth += 1;
            }
            None if req.kind == "fixup" => return Err(err("The first commit has no parent to meld into")),
            None => return Err(err("The first commit cannot move further down")),
        }
    }
    let range: Vec<Oid> = chain[..=depth].iter().rev().copied().collect();
    for oid in &range {
        if repo.find_commit(*oid)?.parent_count() > 1 {
            return Err(err(format!(
                "Cannot rewrite across the merge commit {}: use the interactive rebase (with Keep merges)",
                short_sha(*oid)
            )));
        }
    }
    let oldest = range[0];
    let onto = repo.find_commit(oldest)?.parent(0).ok().map(|p| p.id());
    let mut commits = plan_commits(&repo, &range)?;
    let pos = |oid: Oid, commits: &[RebaseCommitPlan]| commits.iter().position(|c| c.sha == oid.to_string()).expect("in range");
    let message = || {
        req.message
            .as_deref()
            .map(str::trim)
            .filter(|m| !m.is_empty())
            .map(|m| format!("{}\n", m))
            .ok_or_else(|| err("The commit message cannot be empty"))
    };

    match req.kind.as_str() {
        "reword" => {
            let i = pos(targets[0], &commits);
            commits[i].action = RebaseAction::Reword;
            commits[i].new_message = Some(message()?);
        }
        "edit" => {
            let i = pos(targets[0], &commits);
            commits[i].action = RebaseAction::Edit;
        }
        "drop" => {
            for t in &targets {
                let i = pos(*t, &commits);
                commits[i].action = RebaseAction::Drop;
            }
        }
        "move-up" => {
            let i = pos(targets[0], &commits);
            if i + 1 >= commits.len() {
                return Err(err("The newest commit of the branch cannot move up"));
            }
            commits.swap(i, i + 1);
        }
        "move-down" => {
            let i = pos(targets[0], &commits);
            commits.swap(i - 1, i);
        }
        "fixup" => {
            let i = pos(targets[0], &commits);
            commits[i].action = RebaseAction::Fixup;
        }
        "squash" => {
            if targets.len() < 2 {
                return Err(err("Select at least two commits to squash"));
            }
            // Oldest first; the others are moved right after the oldest one and melded into it.
            let mut order: Vec<usize> = targets.iter().map(|t| pos(*t, &commits)).collect();
            order.sort_unstable();
            let head_idx = order[0];
            let mut members: Vec<RebaseCommitPlan> = order[1..].iter().map(|i| commits[*i].clone()).collect();
            for m in &mut members {
                m.action = RebaseAction::Squash;
            }
            let mut rest: Vec<RebaseCommitPlan> = Vec::new();
            for (i, c) in commits.into_iter().enumerate() {
                if !order[1..].contains(&i) {
                    rest.push(c);
                }
            }
            let at = rest.iter().position(|c| c.sha == range[head_idx].to_string()).expect("kept");
            rest[at].new_message = Some(message()?);
            let tail = rest.split_off(at + 1);
            rest.extend(members);
            rest.extend(tail);
            commits = rest;
        }
        other => return Err(err(format!("Unknown rewrite '{}'", other))),
    }
    for (i, c) in commits.iter_mut().enumerate() {
        c.order = i;
    }
    let rewritten = range.len();
    let upstream = head_upstream(&repo);
    let published = published_in(&repo, oldest, upstream.as_deref());
    let published_upstream = published.is_some() && published == upstream;
    Ok(RewritePlan {
        plan: RebasePlan {
            onto_sha: onto.map(|o| o.to_string()).unwrap_or_default(),
            onto_branch: onto.map(short_sha).unwrap_or_default(),
            commits,
            current_idx: None,
            head_sha: Some(head_oid.to_string()),
            head_ref,
        },
        published,
        published_upstream,
        rewritten,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::rebase::RebaseEngine;
    use crate::git::GitEngine;
    use std::process::Command;

    fn git(dir: &str, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    /// main: c1..c4 (file cI.txt each).
    fn repo() -> (tempfile::TempDir, String, Vec<String>) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().to_string();
        git(&p, &["init", "--initial-branch=main"]);
        git(&p, &["config", "user.email", "me@x.com"]);
        git(&p, &["config", "user.name", "Me"]);
        git(&p, &["config", "core.autocrlf", "false"]);
        let mut shas = Vec::new();
        for i in 1..=4 {
            std::fs::write(format!("{}/c{}.txt", p, i), format!("{}\n", i)).unwrap();
            git(&p, &["add", "-A"]);
            git(&p, &["commit", "-m", &format!("c{}", i)]);
            shas.push(git(&p, &["rev-parse", "HEAD"]));
        }
        (dir, p, shas)
    }

    fn run(p: &str, kind: &str, shas: &[&String], message: Option<&str>) -> RebaseResult {
        let req = RewriteRequest { kind: kind.into(), shas: shas.iter().map(|s| s.to_string()).collect(), message: message.map(str::to_string) };
        let plan = plan_rewrite(p, &req).unwrap();
        RebaseEngine::apply_rebase(p, &plan.plan, &RebaseRunOptions::default()).unwrap()
    }

    fn log(p: &str) -> Vec<String> {
        git(p, &["log", "--format=%s", "--reverse"]).lines().map(str::to_string).collect()
    }

    #[test]
    fn reword_drop_and_moves() {
        let (_d, p, s) = repo();
        assert!(run(&p, "reword", &[&s[1]], Some("second\n\nwith body")).success);
        assert_eq!(log(&p), vec!["c1", "second", "c3", "c4"]);
        assert_eq!(git(&p, &["log", "-1", "--format=%b", "HEAD~2"]), "with body");

        let (_d, p, s) = repo();
        assert!(run(&p, "drop", &[&s[1], &s[3]], None).success);
        assert_eq!(log(&p), vec!["c1", "c3"]);

        let (_d, p, s) = repo();
        assert!(run(&p, "move-up", &[&s[1]], None).success);
        assert_eq!(log(&p), vec!["c1", "c3", "c2", "c4"]);

        let (_d, p, s) = repo();
        assert!(run(&p, "move-down", &[&s[2]], None).success);
        assert_eq!(log(&p), vec!["c1", "c3", "c2", "c4"]);
        // The root commit moves too: the rebase starts at --root.
        assert!(run(&p, "move-down", &[&git(&p, &["rev-parse", "HEAD~2"])], None).success);
        assert_eq!(log(&p), vec!["c3", "c1", "c2", "c4"]);
    }

    #[test]
    fn squash_and_fixup() {
        let (_d, p, s) = repo();
        // Not adjacent: c4 is moved next to c2 and melded into it.
        assert!(run(&p, "squash", &[&s[3], &s[1]], Some("c2 and c4")).success);
        assert_eq!(log(&p), vec!["c1", "c2 and c4", "c3"]);
        assert_eq!(git(&p, &["show", "--format=", "--name-only", "HEAD~1"]).lines().count(), 2);

        let (_d, p, s) = repo();
        assert!(run(&p, "fixup", &[&s[2]], None).success);
        assert_eq!(log(&p), vec!["c1", "c2", "c4"]);
        assert!(std::path::Path::new(&format!("{}/c3.txt", p)).exists());
    }

    #[test]
    fn edit_pauses_and_refusals() {
        let (_d, p, s) = repo();
        let res = run(&p, "edit", &[&s[2]], None);
        assert!(!res.success && res.message.starts_with("Stopped to edit"), "{:?}", res);
        GitEngine::abort_rebase(&p).unwrap();

        let req = |kind: &str, sha: &str| RewriteRequest { kind: kind.into(), shas: vec![sha.into()], message: None };
        assert!(plan_rewrite(&p, &req("move-up", &s[3])).unwrap_err().to_string().contains("cannot move up"));
        assert!(plan_rewrite(&p, &req("fixup", &s[0])).unwrap_err().to_string().contains("no parent"));
        assert!(plan_rewrite(&p, &req("reword", &s[0])).unwrap_err().to_string().contains("empty"));

        // A commit of another branch is refused.
        git(&p, &["checkout", "-b", "other", &s[1]]);
        std::fs::write(format!("{}/o.txt", p), "o").unwrap();
        git(&p, &["add", "-A"]);
        git(&p, &["commit", "-m", "o"]);
        let o = git(&p, &["rev-parse", "HEAD"]);
        git(&p, &["checkout", "main"]);
        assert!(plan_rewrite(&p, &req("drop", &o)).unwrap_err().to_string().contains("not on the current branch"));

        // Across a merge commit.
        git(&p, &["merge", "--no-ff", "other", "-m", "merge other"]);
        assert!(plan_rewrite(&p, &req("drop", &s[3])).unwrap_err().to_string().contains("merge commit"));
    }

    #[test]
    fn reports_published_commits() {
        let (_d, p, s) = repo();
        git(&p, &["update-ref", "refs/remotes/origin/main", &s[2]]);
        let req = |sha: &str| RewriteRequest { kind: "drop".into(), shas: vec![sha.into()], message: None };
        assert_eq!(plan_rewrite(&p, &req(&s[1])).unwrap().published.as_deref(), Some("origin/main"));
        let local = plan_rewrite(&p, &req(&s[3])).unwrap();
        assert_eq!(local.published, None);
        assert!(!local.published_upstream);
        assert_eq!(local.rewritten, 1);
    }

    #[test]
    fn prefers_the_upstream_and_flags_other_remote_branches() {
        let (_d, p, s) = repo();
        let req = |sha: &str| RewriteRequest { kind: "drop".into(), shas: vec![sha.into()], message: None };
        // Only another branch's remote ref contains the commit: published, but not upstream.
        git(&p, &["update-ref", "refs/remotes/origin/aaa-other", &s[2]]);
        let other = plan_rewrite(&p, &req(&s[1])).unwrap();
        assert_eq!(other.published.as_deref(), Some("origin/aaa-other"));
        assert!(!other.published_upstream);
        // Once the branch tracks origin/main, that upstream wins over the earlier-sorting ref.
        git(&p, &["update-ref", "refs/remotes/origin/main", &s[2]]);
        git(&p, &["remote", "add", "origin", "https://example.invalid/r.git"]);
        git(&p, &["config", "branch.main.remote", "origin"]);
        git(&p, &["config", "branch.main.merge", "refs/heads/main"]);
        let up = plan_rewrite(&p, &req(&s[1])).unwrap();
        assert_eq!(up.published.as_deref(), Some("origin/main"));
        assert!(up.published_upstream);
    }
}
