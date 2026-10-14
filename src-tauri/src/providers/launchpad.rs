//! Launchpad: the pull requests and issues that concern the account, across its repositories —
//! waiting for my review, assigned to me, opened by me — with CI and review state.
//! GitHub: one GraphQL search request; GitLab: REST lists (CI of up to 10 merge requests);
//! Bitbucket: pull requests I opened.

use super::api::{query, Api, Req};
use super::types::*;
use super::ProviderType;
use serde::Serialize;
use serde_json::{json, Value};

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LaunchItem {
    /// `pr` or `issue`.
    pub kind: String,
    /// `owner/name` (`group/sub/name` on GitLab).
    pub repo: String,
    pub number: u32,
    pub title: String,
    pub url: String,
    pub author: String,
    pub updated_at: u64,
    pub draft: bool,
    /// Why it is listed: `review` (my review is requested), `assigned`, `authored`.
    pub groups: Vec<String>,
    pub checks: Option<StatusState>,
    /// `approved`, `changes_requested` or `review_required` (GitHub).
    pub review: Option<String>,
    pub labels: Vec<String>,
    pub head_branch: Option<String>,
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or("").to_string()
}

/// Adds `item`, or merges its group into the entry already listed.
pub fn merge_into(items: &mut Vec<LaunchItem>, item: LaunchItem) {
    match items.iter_mut().find(|i| i.kind == item.kind && i.repo == item.repo && i.number == item.number) {
        Some(existing) => {
            for g in item.groups {
                if !existing.groups.contains(&g) {
                    existing.groups.push(g);
                }
            }
            if existing.checks.is_none() {
                existing.checks = item.checks;
            }
        }
        None => items.push(item),
    }
}

// ── GitHub ─────────────────────────────────────────────────────────────────

const GH_FIELDS: &str = "nodes { __typename \
 ... on PullRequest { number title url isDraft updatedAt headRefName reviewDecision author { login } repository { nameWithOwner } \
   labels(first: 5) { nodes { name } } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } \
 ... on Issue { number title url updatedAt author { login } repository { nameWithOwner } labels(first: 5) { nodes { name } } } }";

/// The searches and the group each one feeds.
pub const GH_SEARCHES: [(&str, &str, &str); 5] = [
    ("review", "review", "is:pr is:open archived:false review-requested:@me"),
    ("prAssigned", "assigned", "is:pr is:open archived:false assignee:@me"),
    ("prAuthored", "authored", "is:pr is:open archived:false author:@me"),
    ("issueAssigned", "assigned", "is:issue is:open archived:false assignee:@me"),
    ("issueAuthored", "authored", "is:issue is:open archived:false author:@me"),
];

pub fn github_query() -> String {
    let parts: Vec<String> = GH_SEARCHES
        .iter()
        .map(|(alias, _, q)| format!("{}: search(query: \"{} sort:updated-desc\", type: ISSUE, first: 30) {{ {} }}", alias, q, GH_FIELDS))
        .collect();
    format!("query {{ {} }}", parts.join(" "))
}

fn gh_rollup(state: &str) -> Option<StatusState> {
    match state {
        "SUCCESS" => Some(StatusState::Success),
        "FAILURE" | "ERROR" => Some(StatusState::Failure),
        "PENDING" | "EXPECTED" => Some(StatusState::Pending),
        _ => None,
    }
}

pub fn parse_github(data: &Value) -> Vec<LaunchItem> {
    let mut items = Vec::new();
    for (alias, group, _) in GH_SEARCHES {
        for n in data[alias]["nodes"].as_array().into_iter().flatten() {
            let is_pr = n["__typename"] == "PullRequest";
            if !is_pr && n["__typename"] != "Issue" {
                continue;
            }
            let rollup = &n["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["state"];
            merge_into(&mut items, LaunchItem {
                kind: if is_pr { "pr" } else { "issue" }.into(),
                repo: text(&n["repository"]["nameWithOwner"]),
                number: n["number"].as_u64().unwrap_or(0) as u32,
                title: text(&n["title"]),
                url: text(&n["url"]),
                author: text(&n["author"]["login"]),
                updated_at: epoch(&n["updatedAt"]),
                draft: n["isDraft"].as_bool().unwrap_or(false),
                groups: vec![group.to_string()],
                checks: rollup.as_str().and_then(gh_rollup),
                review: n["reviewDecision"].as_str().map(|s| s.to_ascii_lowercase()),
                labels: names(&n["labels"]["nodes"], "name"),
                head_branch: n["headRefName"].as_str().map(str::to_string),
            });
        }
    }
    items
}

// ── GitLab ─────────────────────────────────────────────────────────────────

pub fn gitlab_reqs(me: &str) -> Vec<(String, &'static str, Req)> {
    let list = |kind: &str, pairs: &[(&str, &str)]| Req::get(format!("/{}?{}", kind, query(pairs)));
    vec![
        ("pr".into(), "review", list("merge_requests", &[("scope", "all"), ("state", "opened"), ("reviewer_username", me), ("per_page", "30")])),
        ("pr".into(), "assigned", list("merge_requests", &[("scope", "assigned_to_me"), ("state", "opened"), ("per_page", "30")])),
        ("pr".into(), "authored", list("merge_requests", &[("scope", "created_by_me"), ("state", "opened"), ("per_page", "30")])),
        ("issue".into(), "assigned", list("issues", &[("scope", "assigned_to_me"), ("state", "opened"), ("per_page", "30")])),
        ("issue".into(), "authored", list("issues", &[("scope", "created_by_me"), ("state", "opened"), ("per_page", "30")])),
    ]
}

pub fn parse_gitlab_item(kind: &str, group: &str, v: &Value) -> LaunchItem {
    let reference = v["references"]["full"].as_str().unwrap_or("");
    let repo = reference.rsplit_once(['!', '#']).map(|(p, _)| p.to_string()).unwrap_or_default();
    LaunchItem {
        kind: kind.into(),
        repo,
        number: v["iid"].as_u64().unwrap_or(0) as u32,
        title: text(&v["title"]),
        url: text(&v["web_url"]),
        author: text(&v["author"]["username"]),
        updated_at: epoch(&v["updated_at"]),
        draft: v["draft"].as_bool().or(v["work_in_progress"].as_bool()).unwrap_or(false),
        groups: vec![group.to_string()],
        checks: None,
        review: None,
        labels: v["labels"].as_array().map(|a| a.iter().filter_map(|l| l.as_str().map(str::to_string)).collect()).unwrap_or_default(),
        head_branch: v["source_branch"].as_str().map(str::to_string),
    }
}

/// The lists' items; a list that failed becomes a warning (the others are still shown), and
/// the account fails only when every list did.
pub fn gitlab_collect(results: Vec<(String, &'static str, Result<Value, String>)>) -> Result<Launch, String> {
    let mut items = Vec::new();
    let mut warnings = Vec::new();
    let total = results.len();
    for (kind, group, result) in results {
        match result {
            Ok(body) => {
                for v in body.as_array().into_iter().flatten() {
                    merge_into(&mut items, parse_gitlab_item(&kind, group, v));
                }
            }
            Err(e) => warnings.push(format!("{} ({}) could not be loaded: {}", if kind == "pr" { "Merge requests" } else { "Issues" }, group_label(group), e)),
        }
    }
    if total > 0 && warnings.len() == total {
        return Err(warnings.remove(0));
    }
    Ok(Launch { items, warnings })
}

fn group_label(group: &str) -> &'static str {
    match group {
        "review" => "needing my review",
        "assigned" => "assigned to me",
        _ => "opened by me",
    }
}

async fn gitlab(api: &Api, me: &str) -> Result<Launch, String> {
    let mut results = Vec::new();
    for (kind, group, req) in gitlab_reqs(me) {
        results.push((kind, group, api.send(&req).await));
    }
    let Launch { mut items, warnings } = gitlab_collect(results)?;
    // CI of the merge requests, from their head pipeline (the list does not carry it).
    let mut tasks = tokio::task::JoinSet::new();
    for (i, item) in items.iter().enumerate().filter(|(_, i)| i.kind == "pr").take(10) {
        let Ok(project) = super::path_segment(&item.repo) else { continue };
        let (api, path) = (api.clone(), format!("/projects/{}/merge_requests/{}", project, item.number));
        tasks.spawn(async move { (i, api.send(&Req::get(path)).await) });
    }
    while let Some(Ok((i, result))) = tasks.join_next().await {
        if let Ok(mr) = result {
            items[i].checks = mr["head_pipeline"]["status"].as_str().map(super::gitlab::parse_job_state);
        }
    }
    Ok(Launch { items, warnings })
}

// ── Bitbucket ──────────────────────────────────────────────────────────────

pub fn parse_bitbucket(body: &Value) -> Vec<LaunchItem> {
    body["values"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|v| LaunchItem {
            kind: "pr".into(),
            repo: text(&v["destination"]["repository"]["full_name"]),
            number: v["id"].as_u64().unwrap_or(0) as u32,
            title: text(&v["title"]),
            url: text(&v["links"]["html"]["href"]),
            author: v["author"]["nickname"].as_str().or(v["author"]["display_name"].as_str()).unwrap_or("").to_string(),
            updated_at: epoch(&v["updated_on"]),
            draft: v["draft"].as_bool().unwrap_or(false),
            groups: vec!["authored".into()],
            checks: None,
            review: None,
            labels: Vec::new(),
            head_branch: v["source"]["branch"]["name"].as_str().map(str::to_string),
        })
        .collect()
}

/// The items of one account, with what could not be loaded.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Launch {
    pub items: Vec<LaunchItem>,
    pub warnings: Vec<String>,
}

/// Everything for one connected account. `me`: the account's login (GitLab) / account id
/// (Bitbucket).
pub async fn items(api: &Api, me: &str) -> Result<Launch, String> {
    match api.account.provider {
        ProviderType::GitHub => api.graphql(&github_query(), json!({})).await.map(|d| Launch { items: parse_github(&d), warnings: vec![] }),
        ProviderType::GitLab => gitlab(api, me).await,
        ProviderType::Bitbucket => {
            let user = super::path_segment(me)?;
            let body = api.send(&Req::get(format!("/pullrequests/{}?{}", user, query(&[("state", "OPEN"), ("pagelen", "30")])))).await?;
            Ok(Launch { items: parse_bitbucket(&body), warnings: vec![] })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn github_query_and_parsing() {
        let q = github_query();
        assert!(q.starts_with("query { review: search(query: \"is:pr is:open archived:false review-requested:@me sort:updated-desc\""), "{q}");
        assert_eq!(q.matches("search(").count(), 5);
        let data = json!({
            "review": {"nodes": [{"__typename": "PullRequest", "number": 4, "title": "Fix", "url": "https://github.com/o/r/pull/4", "isDraft": false,
                "updatedAt": "2026-10-01T00:00:00Z", "headRefName": "fix", "reviewDecision": "REVIEW_REQUIRED", "author": {"login": "bob"},
                "repository": {"nameWithOwner": "o/r"}, "labels": {"nodes": [{"name": "bug"}]},
                "commits": {"nodes": [{"commit": {"statusCheckRollup": {"state": "FAILURE"}}}]}}]},
            "prAssigned": {"nodes": [{"__typename": "PullRequest", "number": 4, "repository": {"nameWithOwner": "o/r"}}]},
            "prAuthored": {"nodes": []},
            "issueAssigned": {"nodes": [{"__typename": "Issue", "number": 9, "title": "Crash", "repository": {"nameWithOwner": "o/r"}, "author": {"login": "cid"}}]},
            "issueAuthored": {"nodes": [{"__typename": "Issue", "number": 9, "repository": {"nameWithOwner": "o/r"}}, {}]}
        });
        let items = parse_github(&data);
        assert_eq!(items.len(), 2);
        assert_eq!((items[0].kind.as_str(), items[0].groups.clone()), ("pr", vec!["review".to_string(), "assigned".to_string()]));
        assert_eq!(items[0].checks, Some(StatusState::Failure));
        assert_eq!(items[0].review.as_deref(), Some("review_required"));
        assert_eq!(items[0].head_branch.as_deref(), Some("fix"));
        assert_eq!((items[1].kind.as_str(), items[1].groups.clone()), ("issue", vec!["assigned".to_string(), "authored".to_string()]));
    }

    #[test]
    fn gitlab_requests_and_items() {
        let reqs = gitlab_reqs("ann");
        assert_eq!(reqs[0].2.path, "/merge_requests?scope=all&state=opened&reviewer_username=ann&per_page=30");
        assert_eq!(reqs[4].2.path, "/issues?scope=created_by_me&state=opened&per_page=30");
        let mr = json!({"iid": 3, "title": "T", "references": {"full": "grp/sub/app!3"}, "draft": true, "source_branch": "f", "labels": ["ui"]});
        let item = parse_gitlab_item("pr", "review", &mr);
        assert_eq!((item.repo.as_str(), item.number, item.draft, item.labels.clone()), ("grp/sub/app", 3, true, vec!["ui".to_string()]));
        let issue = json!({"iid": 8, "references": {"full": "grp/app#8"}});
        assert_eq!(parse_gitlab_item("issue", "assigned", &issue).repo, "grp/app");
    }

    #[test]
    fn gitlab_partial_failures_are_warnings() {
        let mr = json!([{"iid": 3, "title": "T", "references": {"full": "g/a!3"}}]);
        let launch = gitlab_collect(vec![
            ("pr".into(), "review", Err("GitLab: 400 reviewer_username is invalid".into())),
            ("pr".into(), "authored", Ok(mr)),
        ])
        .unwrap();
        assert_eq!(launch.items.len(), 1);
        assert_eq!(launch.warnings, vec!["Merge requests (needing my review) could not be loaded: GitLab: 400 reviewer_username is invalid".to_string()]);
        let all_failed = gitlab_collect(vec![("issue".into(), "assigned", Err("GitLab: 401".into()))]);
        assert_eq!(all_failed.unwrap_err(), "Issues (assigned to me) could not be loaded: GitLab: 401");
    }

    #[test]
    fn bitbucket_items() {
        let body = json!({"values": [{"id": 2, "title": "T", "destination": {"repository": {"full_name": "team/api"}}, "source": {"branch": {"name": "f"}},
            "author": {"nickname": "ann"}, "links": {"html": {"href": "https://bitbucket.org/team/api/pull-requests/2"}}}]});
        let items = parse_bitbucket(&body);
        assert_eq!((items[0].repo.as_str(), items[0].number, items[0].groups.clone()), ("team/api", 2, vec!["authored".to_string()]));
    }
}
