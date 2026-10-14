//! The pull request of each branch (open, else merged) with its CI state, for the pills next
//! to branch names. One list call per repository, cached a few minutes; the UI asks again
//! with `refresh` after a fetch.

use super::api::Api;
use super::types::*;
use super::{bitbucket, github, gitlab, pulls, ProviderType};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BranchPr {
    pub branch: String,
    pub number: u32,
    pub state: PRState,
    pub title: String,
    pub url: String,
    /// CI of the head commit, open pull requests only.
    pub checks: Option<StatusState>,
}

/// Open pull requests win over merged ones; closed-unmerged ones and forks (whose branch names
/// mean nothing here) are left out. The list comes newest first.
pub fn pick(prs: &[PR]) -> Vec<BranchPr> {
    let mut by_branch: HashMap<&str, &PR> = HashMap::new();
    for pr in prs.iter().filter(|p| !p.from_fork && p.state != PRState::Closed) {
        let open = |p: &PR| matches!(p.state, PRState::Open | PRState::Draft);
        match by_branch.get(pr.head_branch.as_str()) {
            Some(existing) if open(existing) || !open(pr) => {}
            _ => {
                by_branch.insert(&pr.head_branch, pr);
            }
        }
    }
    let mut out: Vec<BranchPr> = by_branch
        .into_values()
        .map(|p| BranchPr { branch: p.head_branch.clone(), number: p.number, state: p.state.clone(), title: p.title.clone(), url: p.url.clone(), checks: None })
        .collect();
    out.sort_by(|a, b| a.branch.cmp(&b.branch));
    out
}

pub const TTL: Duration = Duration::from_secs(300);
/// Commit status lookups per refresh (one request each).
const MAX_CHECKS: usize = 12;

/// Results per repository with the time they were loaded.
#[derive(Default)]
pub struct PillCache {
    entries: HashMap<String, (Instant, Vec<BranchPr>)>,
}

impl PillCache {
    pub fn get(&self, key: &str, now: Instant, ttl: Duration) -> Option<Vec<BranchPr>> {
        self.entries.get(key).filter(|(at, _)| now.duration_since(*at) < ttl).map(|(_, v)| v.clone())
    }

    pub fn put(&mut self, key: String, now: Instant, value: Vec<BranchPr>) {
        // Bounded: a long session visits many repositories.
        if self.entries.len() >= 64 && !self.entries.contains_key(&key) {
            if let Some(oldest) = self.entries.iter().min_by_key(|(_, (at, _))| *at).map(|(k, _)| k.clone()) {
                self.entries.remove(&oldest);
            }
        }
        self.entries.insert(key, (now, value));
    }
}

fn cache() -> &'static Mutex<PillCache> {
    static CACHE: OnceLock<Mutex<PillCache>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

pub fn cache_key(api: &Api, owner: &str, repo: &str, branches: &[String]) -> String {
    format!("{:?}|{}|{}/{}|{}", api.account.provider, api.account.host.as_deref().unwrap_or(""), owner, repo, branches.join("\u{1f}"))
}

/// Open pull requests read at once; when there are this many, branches without a pill are
/// asked one by one.
const OPEN_PAGE: u32 = 100;
/// Branches asked one by one at most.
const MAX_LOOKUPS: usize = 20;

/// Local branches the lists did not cover (when the open list may be incomplete).
pub fn missing_branches<'a>(branches: &'a [String], picked: &[BranchPr], open_full: bool) -> Vec<&'a String> {
    if !open_full {
        return Vec::new();
    }
    branches.iter().filter(|b| !picked.iter().any(|p| &p.branch == *b)).take(MAX_LOOKUPS).collect()
}

async fn status_of(api: Api, owner: String, repo: String, sha: String) -> StatusState {
    let r = match api.account.provider {
        ProviderType::GitHub => github::get_commit_status(&api, &owner, &repo, &sha).await,
        ProviderType::GitLab => gitlab::get_commit_status(&api, &owner, &repo, &sha).await,
        ProviderType::Bitbucket => bitbucket::get_commit_status(&api, &owner, &repo, &sha).await,
    };
    r.map(|s| s.state).unwrap_or(StatusState::Unknown)
}

/// `branches`: the local branches that should get a pill.
pub async fn branch_prs(api: &Api, owner: &str, repo: &str, branches: &[String], refresh: bool) -> Result<Vec<BranchPr>, String> {
    let mut branches: Vec<String> = branches.iter().take(500).cloned().collect();
    branches.sort();
    let key = cache_key(api, owner, repo, &branches);
    if !refresh {
        if let Some(hit) = crate::util::lock(cache()).get(&key, Instant::now(), TTL) {
            return Ok(hit);
        }
    }
    let provider = api.account.provider.clone();
    let open_req = pulls::with_page_size(pulls::list_req(&provider, owner, repo, "open")?, OPEN_PAGE);
    let (open, recent) = tokio::join!(api.send(&open_req), pulls::list(api, owner, repo, "all"));
    let open = pulls::parse_list(&provider, &open?, "open");
    let page = if provider == ProviderType::Bitbucket { 50 } else { OPEN_PAGE };
    let open_full = open.len() as u32 >= page;
    let mut prs = open;
    prs.extend(recent.unwrap_or_default());
    let mut picked = pick(&prs);
    // Old open pull requests beyond the first page: ask for the remaining branches directly.
    let mut lookups = tokio::task::JoinSet::new();
    for b in missing_branches(&branches, &picked, open_full) {
        let (api, owner, repo, b) = (api.clone(), owner.to_string(), repo.to_string(), b.clone());
        lookups.spawn(async move {
            let req = super::pull_detail::by_branch_req(&api.account.provider, &owner, &repo, &b).ok()?;
            let body = api.send(&req).await.ok()?;
            Some(super::pull_detail::parse_by_branch(&api.account.provider, &body))
        });
    }
    while let Some(done) = lookups.join_next().await {
        if let Ok(Some(found)) = done {
            prs.extend(found);
        }
    }
    picked = pick(&prs);
    let sha_of: HashMap<u32, String> = prs.iter().filter_map(|p| p.head_sha.clone().map(|s| (p.number, s))).collect();
    let mut tasks = tokio::task::JoinSet::new();
    for (i, bp) in picked.iter().enumerate().filter(|(_, b)| matches!(b.state, PRState::Open | PRState::Draft)).take(MAX_CHECKS) {
        if let Some(sha) = sha_of.get(&bp.number) {
            let (api, owner, repo, sha) = (api.clone(), owner.to_string(), repo.to_string(), sha.clone());
            tasks.spawn(async move { (i, status_of(api, owner, repo, sha).await) });
        }
    }
    while let Some(done) = tasks.join_next().await {
        if let Ok((i, state)) = done {
            picked[i].checks = Some(state);
        }
    }
    crate::util::lock(cache()).put(key, Instant::now(), picked.clone());
    Ok(picked)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pr(number: u32, branch: &str, state: PRState, fork: bool) -> PR {
        PR {
            id: number.to_string(),
            number,
            title: format!("PR {}", number),
            description: None,
            state,
            author: String::new(),
            head_branch: branch.into(),
            base_branch: "main".into(),
            url: String::new(),
            created_at: 0,
            updated_at: 0,
            draft: false,
            head_sha: None,
            author_login: String::new(),
            assignees: vec![],
            reviewers: vec![],
            labels: vec![],
            from_fork: fork,
        }
    }

    #[test]
    fn open_beats_merged_and_forks_are_ignored() {
        let list = vec![
            pr(9, "feat/a", PRState::Merged, false),
            pr(8, "feat/a", PRState::Open, false),
            pr(7, "feat/b", PRState::Closed, false),
            pr(6, "main", PRState::Open, true),
            pr(5, "feat/c", PRState::Merged, false),
            pr(4, "feat/c", PRState::Merged, false),
            pr(3, "feat/d", PRState::Draft, false),
        ];
        let picked: Vec<(String, u32)> = pick(&list).into_iter().map(|b| (b.branch, b.number)).collect();
        assert_eq!(picked, vec![("feat/a".into(), 8), ("feat/c".into(), 5), ("feat/d".into(), 3)]);
    }

    #[test]
    fn missing_branches_are_asked_only_when_the_open_list_was_full() {
        let picked = vec![BranchPr { branch: "a".into(), number: 1, state: PRState::Open, title: String::new(), url: String::new(), checks: None }];
        let branches: Vec<String> = ["a", "b", "c"].iter().map(|s| s.to_string()).collect();
        assert!(missing_branches(&branches, &picked, false).is_empty());
        assert_eq!(missing_branches(&branches, &picked, true), vec!["b", "c"]);
        let many: Vec<String> = (0..50).map(|i| format!("b{}", i)).collect();
        assert_eq!(missing_branches(&many, &[], true).len(), MAX_LOOKUPS);
    }

    #[test]
    fn cache_expires_and_stays_bounded() {
        let mut c = PillCache::default();
        let t0 = Instant::now();
        let v = vec![BranchPr { branch: "x".into(), number: 1, state: PRState::Open, title: "t".into(), url: "u".into(), checks: None }];
        c.put("k".into(), t0, v.clone());
        assert_eq!(c.get("k", t0 + Duration::from_secs(10), TTL), Some(v));
        assert_eq!(c.get("k", t0 + TTL + Duration::from_secs(1), TTL), None);
        assert_eq!(c.get("other", t0, TTL), None);
        for i in 0..70 {
            c.put(format!("r{}", i), t0 + Duration::from_secs(i), vec![]);
        }
        assert_eq!(c.entries.len(), 64);
        assert!(c.get("k", t0, Duration::from_secs(1_000)).is_none(), "oldest evicted");
    }
}
