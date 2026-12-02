//! Local side of a pull request: its head branch fetched into a local branch (a fork gets its
//! own remote), checked out or opened in a new worktree; and branches for issues.

use super::GitEngine;
use git2::{BranchType, Repository};

fn open(repo_path: &str) -> Result<Repository, String> {
    Repository::open(repo_path).map_err(crate::error::user_error)
}

/// Same repository whatever the URL spelling (`.git` suffix, trailing slash, case of the host).
pub fn same_url(a: &str, b: &str) -> bool {
    let norm = |u: &str| u.trim().trim_end_matches('/').trim_end_matches(".git").to_ascii_lowercase();
    norm(a) == norm(b)
}

/// A remote name derived from the fork owner (`jane.doe` → `jane.doe`, `team/sub` → `team-sub`).
pub fn remote_name_for(owner: &str) -> String {
    let cleaned: String = owner
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '-' })
        .collect::<String>()
        .trim_matches(|c| c == '-' || c == '.')
        .to_string();
    if cleaned.is_empty() { "fork".to_string() } else { cleaned }
}

/// Host of a remote URL a hosting service hands out: `https://host/…`, `ssh://[user@]host[:port]/…`
/// or scp-like `user@host:path`. Anything else (plain HTTP, `file://`, local paths) is None.
pub fn url_host(url: &str) -> Option<String> {
    let url = url.trim();
    if url.starts_with('-') {
        return None;
    }
    if let Some(rest) = url.strip_prefix("https://").or_else(|| url.strip_prefix("ssh://")) {
        let authority = rest.split('/').next()?;
        let host_port = authority.rsplit('@').next()?;
        let host = host_port.split(':').next()?;
        return (!host.is_empty()).then(|| host.to_ascii_lowercase());
    }
    if url.contains("://") {
        return None;
    }
    // scp-like: user@host:path (no scheme, a single ':' after the host).
    let (user_host, path) = url.split_once(':')?;
    let (user, host) = user_host.split_once('@')?;
    let valid = !user.is_empty() && !user.contains(['/', '\\']) && !host.is_empty() && !path.is_empty() && !host.contains('/') && !path.starts_with("//");
    valid.then(|| host.to_ascii_lowercase())
}

/// The remote to fetch a fork from: any remote already pointing at `url`, else a new remote
/// (named `remote`, or `remote-2`… when taken). The URL must be on the same host as `base_remote`.
pub fn ensure_fork_remote(repo_path: &str, base_remote: &str, remote: &str, url: &str) -> Result<String, String> {
    let repo = open(repo_path)?;
    let base_url = repo.find_remote(base_remote).ok().and_then(|r| r.url().map(str::to_string)).ok_or_else(|| format!("Remote '{}' not found", base_remote))?;
    let (Some(host), Some(base_host)) = (url_host(url), url_host(&base_url)) else {
        return Err(format!("Unexpected repository URL '{}'", url));
    };
    if host != base_host {
        return Err(format!("The fork is on {}, not on {} like '{}'", host, base_host, base_remote));
    }
    let names: Vec<String> = repo.remotes().map_err(crate::error::user_error)?.iter().flatten().map(str::to_string).collect();
    for name in &names {
        if repo.find_remote(name).ok().and_then(|r| r.url().map(|u| same_url(u, url))).unwrap_or(false) {
            return Ok(name.clone());
        }
    }
    let base = remote_name_for(remote);
    let mut name = base.clone();
    let mut n = 2;
    while names.contains(&name) {
        name = format!("{}-{}", base, n);
        n += 1;
    }
    repo.remote(&name, url.trim()).map_err(crate::error::user_error)?;
    Ok(name)
}

/// Where a pull request's head comes from.
#[derive(Debug, Clone, Default, serde::Deserialize)]
pub struct PrSource {
    /// The remote of the repository the pull request targets.
    pub base_remote: String,
    /// `refs/pull/<n>/head` (GitHub) / `refs/merge-requests/<n>/head` (GitLab): the head as the
    /// service has it, even when the fork is gone.
    pub pr_ref: Option<String>,
    /// The fork as `(remote name, URL)`; None for a branch of the base repository or a deleted fork.
    pub fork: Option<(String, String)>,
    /// The head branch is a branch of the base repository.
    pub same_repo: bool,
    pub branch: String,
    pub number: u32,
}

/// Only the service's own pull request refs may be fetched this way.
pub fn valid_pr_ref(r: &str, number: u32) -> bool {
    r == format!("refs/pull/{}/head", number) || r == format!("refs/merge-requests/{}/head", number)
}

fn tip_of(repo: &Repository, name: &str, kind: BranchType) -> Option<git2::Oid> {
    repo.find_branch(name, kind).ok()?.get().peel_to_commit().ok().map(|c| c.id())
}

/// Puts `local` at `target`: created (tracking `upstream` when known), or an existing branch
/// fast-forwarded. An existing branch must track the same upstream, and is never moved back
/// or across: local commits on top are kept, a diverged branch is refused.
pub fn prepare_local(repo_path: &str, local: &str, target: git2::Oid, upstream: Option<&str>) -> Result<(), String> {
    if local.starts_with('-') || !git2::Reference::is_valid_name(&format!("refs/heads/{}", local)) {
        return Err(format!("'{}' is not a valid branch name", local));
    }
    let repo = open(repo_path)?;
    let Ok(existing) = repo.find_branch(local, BranchType::Local) else {
        let commit = repo.find_commit(target).map_err(crate::error::user_error)?;
        let mut created = repo.branch(local, &commit, false).map_err(crate::error::user_error)?;
        if let Some(u) = upstream {
            created.set_upstream(Some(u)).map_err(crate::error::user_error)?;
        }
        return Ok(());
    };
    let current_upstream = existing.upstream().ok().and_then(|u| u.name().ok().flatten().map(str::to_string));
    if current_upstream.as_deref() != upstream {
        return Err(match upstream {
            Some(u) => format!("A local branch '{}' already exists and does not track {}. Rename it or pick another name.", local, u),
            None => format!("A local branch '{}' already exists. Rename it or pick another name.", local),
        });
    }
    let tip = existing.get().peel_to_commit().map_err(crate::error::user_error)?.id();
    let descends = |from: git2::Oid, to: git2::Oid| from == to || repo.graph_descendant_of(to, from).unwrap_or(false);
    if descends(target, tip) {
        // Up to date, or local commits on top of the pull request: keep them.
        return Ok(());
    }
    if !descends(tip, target) {
        return Err(format!("'{}' has commits that are not in the pull request (it diverged). Push or move them first.", local));
    }
    let sha = target.to_string();
    if existing.is_head() {
        crate::util::run_git(repo_path, &["merge", "--ff-only", &sha]).map_err(|e| format!("Could not fast-forward '{}': {}", local, e))?;
    } else {
        // Refused by Git when the branch is checked out in another worktree.
        crate::util::run_git(repo_path, &["branch", "-f", "--", local, &sha]).map_err(|e| format!("Could not fast-forward '{}': {}", local, e))?;
    }
    Ok(())
}

/// What the compare view needs from a pull request that may not be fetched yet.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct PrHeadFetch {
    pub head: String,
    /// Where the head branched off the base: the "base...head" left side.
    pub merge_base: Option<String>,
}

/// Fetches the pull request's head (without checking anything out) and finds its merge base with
/// `base_sha` (fetching the base remote once when that commit is missing). The head stays
/// referenced by `refs/gitsu/pr-head/<n>` so its objects are not collected.
pub fn fetch_pr_head(repo_path: &str, src: &PrSource, base_sha: Option<&str>, known_head: Option<&str>) -> Result<PrHeadFetch, String> {
    let scratch = format!("refs/gitsu/pr-head/{}", src.number);
    let local = known_head.and_then(|s| git2::Oid::from_str(s).ok()).filter(|oid| open(repo_path).ok().is_some_and(|r| r.find_commit(*oid).is_ok()));
    let mut head = local;
    if let Some(oid) = local {
        // Already fetched: nothing to download, but keep the commit referenced.
        if let Ok(repo) = open(repo_path) {
            let _ = repo.reference(&scratch, oid, true, "gitsu: pull request head");
        }
    } else if let Some(pr_ref) = &src.pr_ref {
        if !valid_pr_ref(pr_ref, src.number) {
            return Err(format!("Unexpected pull request ref '{}'", pr_ref));
        }
        GitEngine::fetch_refspecs(repo_path, &src.base_remote, &[format!("+{}:{}", pr_ref, scratch)]).map_err(crate::error::user_error)?;
        head = open(repo_path)?.find_reference(&scratch).ok().and_then(|r| r.peel_to_commit().ok()).map(|c| c.id());
    } else {
        // No service ref (Bitbucket): the branch itself, on the base repository or on the fork.
        let remote = match &src.fork {
            Some((name, url)) => Some(ensure_fork_remote(repo_path, &src.base_remote, name, url)?),
            None if src.same_repo => Some(src.base_remote.clone()),
            None => None,
        };
        if let Some(remote) = remote {
            GitEngine::fetch(repo_path, Some(&remote)).map_err(crate::error::user_error)?;
            head = tip_of(&open(repo_path)?, &format!("{}/{}", remote, src.branch), BranchType::Remote);
        }
    }
    let head = head.ok_or_else(|| format!("The head of this pull request cannot be fetched: '{}' may have been deleted, or it comes from a fork without a service ref", src.branch))?;
    let merge_base = match base_sha.and_then(|s| git2::Oid::from_str(s).ok()) {
        Some(base) => {
            let find = |repo: &Repository| repo.merge_base(base, head).ok();
            let repo = open(repo_path)?;
            match find(&repo) {
                Some(mb) => Some(mb),
                None => {
                    GitEngine::fetch(repo_path, Some(&src.base_remote)).map_err(crate::error::user_error)?;
                    find(&open(repo_path)?)
                }
            }
        }
        None => None,
    };
    Ok(PrHeadFetch { head: head.to_string(), merge_base: merge_base.map(|o| o.to_string()) })
}

/// Fetches the pull request's head (its service ref when there is one, the branch otherwise),
/// prepares `local` (see `prepare_local`), then checks it out or adds a worktree for it.
/// Returns the upstream of the local branch ("" when there is none: deleted fork).
pub fn checkout_pr(repo_path: &str, src: &PrSource, local: &str, worktree: Option<&str>) -> Result<String, String> {
    let scratch = format!("refs/gitsu/pr-head/{}", src.number);
    let mut target = None;
    if let Some(pr_ref) = &src.pr_ref {
        if !valid_pr_ref(pr_ref, src.number) {
            return Err(format!("Unexpected pull request ref '{}'", pr_ref));
        }
        GitEngine::fetch_refspecs(repo_path, &src.base_remote, &[format!("+{}:{}", pr_ref, scratch)]).map_err(crate::error::user_error)?;
        let repo = open(repo_path)?;
        target = repo.find_reference(&scratch).ok().and_then(|r| r.peel_to_commit().ok()).map(|c| c.id());
        let scratch_ref = repo.find_reference(&scratch);
        if let Ok(mut r) = scratch_ref {
            let _ = r.delete();
        }
    }
    // The upstream: the fork's branch, the base repository's for a branch of it, none for a
    // deleted fork (a same-named branch of the base repository is another branch).
    let upstream_remote = match &src.fork {
        Some((name, url)) => Some(ensure_fork_remote(repo_path, &src.base_remote, name, url)?),
        None if src.same_repo => Some(src.base_remote.clone()),
        None => None,
    };
    let mut upstream = None;
    if let Some(remote) = &upstream_remote {
        let fetched = GitEngine::fetch(repo_path, Some(remote)).map_err(crate::error::user_error);
        let tracking = format!("{}/{}", remote, src.branch);
        let repo = open(repo_path)?;
        match (fetched, tip_of(&repo, &tracking, BranchType::Remote)) {
            (Ok(()), Some(tip)) => {
                upstream = Some(tracking);
                target.get_or_insert(tip);
            }
            // The fork or its branch is gone: the service ref alone still has the head.
            (Err(e), _) if target.is_none() => return Err(e),
            _ => {}
        }
    }
    let target = target.ok_or_else(|| format!("'{}' was not found: the branch may have been deleted", src.branch))?;
    prepare_local(repo_path, local, target, upstream.as_deref())?;
    match worktree.map(str::trim).filter(|w| !w.is_empty()) {
        Some(path) => crate::git::worktrees::WorktreeEngine::add_worktree(repo_path, path, local)?,
        None => GitEngine::checkout(repo_path, local).map_err(crate::error::user_error)?,
    }
    Ok(upstream.unwrap_or_default())
}

/// `<number>-<slug of the title>`, at most 60 characters, ASCII only.
pub fn issue_branch_name(number: u32, title: &str) -> String {
    let mut slug = String::new();
    for c in title.chars().flat_map(|c| c.to_lowercase()) {
        let c = match c {
            'à' | 'á' | 'â' | 'ä' | 'ã' | 'å' => 'a',
            'ç' => 'c',
            'è' | 'é' | 'ê' | 'ë' => 'e',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'ñ' => 'n',
            'ò' | 'ó' | 'ô' | 'ö' | 'õ' => 'o',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            c => c,
        };
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
    }
    let prefix = format!("{}-", number);
    let mut name = format!("{}{}", prefix, slug.trim_end_matches('-'));
    if name.len() > 60 {
        name.truncate(60);
        name = name.trim_end_matches('-').to_string();
    }
    name.trim_end_matches('-').to_string()
}

/// Creates `name` from `base` (a branch, remote branch or commit) and checks it out, or adds a
/// worktree for it at `worktree`.
pub fn create_issue_branch(repo_path: &str, name: &str, base: &str, worktree: Option<&str>) -> Result<(), String> {
    if base.starts_with('-') {
        return Err(format!("Invalid base '{}'", base));
    }
    match worktree.map(str::trim).filter(|w| !w.is_empty()) {
        Some(path) => crate::git::worktrees::WorktreeEngine::add_worktree_at(repo_path, path, Some(name), base),
        None => {
            if name.starts_with('-') || !git2::Reference::is_valid_name(&format!("refs/heads/{}", name)) {
                return Err(format!("'{}' is not a valid branch name", name));
            }
            GitEngine::create_branch(repo_path, name, Some(base)).map_err(crate::error::user_error)?;
            GitEngine::checkout(repo_path, name).map_err(crate::error::user_error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(dir: &str, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn repo(dir: &std::path::Path, name: &str) -> String {
        let p = dir.join(name);
        std::fs::create_dir(&p).unwrap();
        let p = p.to_str().unwrap().to_string();
        git(&p, &["init", "--initial-branch=main"]);
        git(&p, &["config", "user.email", "t@t.com"]);
        git(&p, &["config", "user.name", "T"]);
        git(&p, &["config", "commit.gpgsign", "false"]);
        std::fs::write(format!("{}/a.txt", p), "a\n").unwrap();
        git(&p, &["add", "-A"]);
        git(&p, &["commit", "-m", "init"]);
        p
    }

    #[test]
    fn names() {
        assert_eq!(issue_branch_name(42, "Fix: crash when opening a *huge* repo!"), "42-fix-crash-when-opening-a-huge-repo");
        assert_eq!(issue_branch_name(7, "Éditer l'été"), "7-editer-l-ete");
        assert_eq!(issue_branch_name(3, "日本語"), "3");
        let long = issue_branch_name(1, &"word ".repeat(30));
        assert!(long.len() <= 60 && !long.ends_with('-'), "{long}");
        assert_eq!(remote_name_for("jane.doe"), "jane.doe");
        assert_eq!(remote_name_for("team/sub"), "team-sub");
        assert_eq!(remote_name_for("--"), "fork");
        assert!(same_url("https://github.com/A/b.git", "https://github.com/a/b/"));
    }

    fn commit_file(dir: &str, file: &str, msg: &str) -> String {
        std::fs::write(format!("{}/{}", dir, file), msg).unwrap();
        git(dir, &["add", "-A"]);
        git(dir, &["commit", "-m", msg]);
        git(dir, &["rev-parse", "HEAD"])
    }

    /// An "upstream" repository with pull request #5 (`refs/pull/5/head`) whose branch name is
    /// `develop`, like a branch of the upstream itself; and a clone of it.
    fn pr_setup() -> (tempfile::TempDir, String, String, String) {
        let dir = tempfile::tempdir().unwrap();
        let upstream = repo(dir.path(), "upstream");
        git(&upstream, &["checkout", "-b", "develop"]);
        commit_file(&upstream, "dev.txt", "upstream develop");
        git(&upstream, &["checkout", "main"]);
        git(&upstream, &["checkout", "-b", "pr-work"]);
        let pr_head = commit_file(&upstream, "pr.txt", "pr work");
        git(&upstream, &["update-ref", "refs/pull/5/head", &pr_head]);
        git(&upstream, &["checkout", "main"]);
        git(&upstream, &["branch", "-D", "pr-work"]);
        let clone = dir.path().join("clone").to_str().unwrap().to_string();
        git(dir.path().to_str().unwrap(), &["clone", &upstream, &clone]);
        git(&clone, &["config", "user.email", "t@t.com"]);
        git(&clone, &["config", "user.name", "T"]);
        (dir, upstream, clone, pr_head)
    }

    #[test]
    fn deleted_fork_checks_out_the_pull_request_head_not_a_same_named_branch() {
        let (_d, _up, clone, pr_head) = pr_setup();
        let src = PrSource {
            base_remote: "origin".into(),
            pr_ref: Some("refs/pull/5/head".into()),
            fork: None,
            same_repo: false,
            branch: "develop".into(),
            number: 5,
        };
        assert_eq!(checkout_pr(&clone, &src, "pr-5-develop", None).unwrap(), "");
        assert_eq!(git(&clone, &["rev-parse", "HEAD"]), pr_head);
        assert!(std::path::Path::new(&clone).join("pr.txt").exists());
        assert!(!std::path::Path::new(&clone).join("dev.txt").exists(), "origin/develop is another branch");
        assert!(git(&clone, &["for-each-ref", "refs/gitsu"]).is_empty(), "scratch ref removed");
        let bad = PrSource { pr_ref: Some("refs/heads/main".into()), ..src };
        assert!(checkout_pr(&clone, &bad, "x", None).unwrap_err().contains("Unexpected"));
    }

    #[test]
    fn pr_head_is_fetched_without_touching_the_checkout() {
        let (_d, up, clone, pr_head) = pr_setup();
        let main_tip = git(&up, &["rev-parse", "main"]);
        let src = PrSource {
            base_remote: "origin".into(),
            pr_ref: Some("refs/pull/5/head".into()),
            fork: None,
            same_repo: false,
            branch: "pr-work".into(),
            number: 5,
        };
        let fetched = fetch_pr_head(&clone, &src, Some(&main_tip), None).unwrap();
        assert_eq!(fetched.head, pr_head);
        assert_eq!(fetched.merge_base.as_deref(), Some(main_tip.as_str()));
        assert_eq!(git(&clone, &["rev-parse", "refs/gitsu/pr-head/5"]), pr_head);
        assert_eq!(git(&clone, &["symbolic-ref", "--short", "HEAD"]), "main");
        let no_ref = PrSource { pr_ref: None, same_repo: false, ..src.clone() };
        assert!(fetch_pr_head(&clone, &no_ref, None, None).unwrap_err().contains("cannot be fetched"));
        // Without a service ref (Bitbucket) a branch of the base repository is fetched by name.
        let branch_only = PrSource { pr_ref: None, same_repo: true, branch: "develop".into(), ..src.clone() };
        assert_eq!(fetch_pr_head(&clone, &branch_only, None, None).unwrap().head, git(&clone, &["rev-parse", "origin/develop"]));
        // A fork without a service ref needs a remote on the base host: a local path is refused.
        let fork_only = PrSource { pr_ref: None, same_repo: false, fork: Some(("jane".into(), "https://example.com/jane/r.git".into())), ..src.clone() };
        assert!(fetch_pr_head(&clone, &fork_only, None, None).is_err());
        // A head that is already local is used as is, without a fetch.
        let again = fetch_pr_head(&clone, &no_ref, Some(&main_tip), Some(&pr_head)).unwrap();
        assert_eq!(again.head, pr_head);
        assert_eq!(again.merge_base.as_deref(), Some(main_tip.as_str()));
        let bad = PrSource { pr_ref: Some("refs/heads/main".into()), ..src };
        assert!(fetch_pr_head(&clone, &bad, None, None).unwrap_err().contains("Unexpected"));
    }

    #[test]
    fn existing_branch_is_fast_forwarded_or_refused_when_diverged() {
        let (_d, up, clone, _) = pr_setup();
        let src = PrSource { base_remote: "origin".into(), pr_ref: None, fork: None, same_repo: true, branch: "develop".into(), number: 7 };
        assert_eq!(checkout_pr(&clone, &src, "develop", None).unwrap(), "origin/develop");
        git(&clone, &["checkout", "main"]);
        // The author pushed again: the stale local branch moves forward.
        git(&up, &["checkout", "develop"]);
        let newer = commit_file(&up, "more.txt", "more");
        checkout_pr(&clone, &src, "develop", None).unwrap();
        assert_eq!(git(&clone, &["rev-parse", "develop"]), newer);
        // Checked out and behind: fast-forwarded in place.
        let newest = commit_file(&up, "again.txt", "again");
        checkout_pr(&clone, &src, "develop", None).unwrap();
        assert_eq!(git(&clone, &["rev-parse", "HEAD"]), newest);
        // Local work on top is kept; a diverged branch is refused.
        let mine = commit_file(&clone, "mine.txt", "mine");
        checkout_pr(&clone, &src, "develop", None).unwrap();
        assert_eq!(git(&clone, &["rev-parse", "develop"]), mine);
        commit_file(&up, "theirs.txt", "theirs");
        assert!(checkout_pr(&clone, &src, "develop", None).unwrap_err().contains("diverged"));
        // A same-named branch tracking something else is never taken over.
        git(&clone, &["branch", "other", "main"]);
        let named = PrSource { branch: "develop".into(), ..src.clone() };
        assert!(checkout_pr(&clone, &named, "other", None).unwrap_err().contains("does not track"));
    }

    #[test]
    fn fork_urls_must_be_hosting_urls_on_the_base_host() {
        assert_eq!(url_host("https://GitHub.com/o/r.git").as_deref(), Some("github.com"));
        assert_eq!(url_host("ssh://git@gitlab.corp:2222/g/r.git").as_deref(), Some("gitlab.corp"));
        assert_eq!(url_host("git@github.com:o/r.git").as_deref(), Some("github.com"));
        for bad in ["http://x@github.com/o/r", "file:///a@b:c", "/tmp/a@b:c", "--upload-pack=x", "git@github.com://x", "C:\\a@b:c"] {
            assert!(url_host(bad).is_none(), "{bad}");
        }
        let dir = tempfile::tempdir().unwrap();
        let p = repo(dir.path(), "r");
        let r = Repository::open(&p).unwrap();
        r.remote("origin", "https://example.com/o/r.git").unwrap();
        r.remote("jane", "https://example.com/other/r.git").unwrap();
        assert_eq!(ensure_fork_remote(&p, "origin", "jane", "https://example.com/jane/r.git").unwrap(), "jane-2");
        assert_eq!(ensure_fork_remote(&p, "origin", "whatever", "https://example.com/jane/r").unwrap(), "jane-2", "same URL reused");
        assert!(ensure_fork_remote(&p, "origin", "x", "https://evil.io/jane/r.git").unwrap_err().contains("not on example.com"));
        assert!(ensure_fork_remote(&p, "origin", "x", "http://x@example.com/jane/r").is_err());
        assert!(ensure_fork_remote(&p, "origin", "x", "file:///a@b:c").is_err());
    }

    #[test]
    fn issue_branch_from_base() {
        let dir = tempfile::tempdir().unwrap();
        let p = repo(dir.path(), "r");
        create_issue_branch(&p, "12-fix-it", "main", None).unwrap();
        assert_eq!(git(&p, &["symbolic-ref", "--short", "HEAD"]), "12-fix-it");
        assert!(create_issue_branch(&p, "12-fix-it", "main", None).is_err());
        assert!(create_issue_branch(&p, "x", "--orphan", None).is_err());
        let wt = dir.path().join("wt").to_str().unwrap().to_string();
        create_issue_branch(&p, "13-other", "main", Some(&wt)).unwrap();
        assert_eq!(git(&wt, &["symbolic-ref", "--short", "HEAD"]), "13-other");
    }
}
