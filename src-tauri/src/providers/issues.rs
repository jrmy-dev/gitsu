//! Issues of GitHub, GitLab and Bitbucket Cloud: list with filters, view with comments,
//! comment, create, close / reopen.

use super::api::{has_next, page_path, query, Api, Method, Req, Response};
use super::pull_detail::PrComment;
use super::types::*;
use super::{bitbucket, github, gitlab, ProviderType};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Issue {
    pub number: u32,
    pub title: String,
    pub body: Option<String>,
    /// `open` or `closed`.
    pub state: String,
    pub author: String,
    pub assignees: Vec<String>,
    pub labels: Vec<String>,
    pub milestone: Option<String>,
    pub comments: u32,
    pub url: String,
    pub created_at: u64,
    pub updated_at: u64,
    /// `owner/name` of the repository (set by cross-repository searches).
    pub repo: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct IssueDetail {
    pub issue: Issue,
    pub comments: Vec<PrComment>,
    /// Comments that could not be loaded or were cut.
    pub warnings: Vec<String>,
}

/// List filters. `filter`: `all`, `assigned`, `created` or `mentioned` (relative to `me`).
#[derive(Debug, Clone, Default, Deserialize)]
pub struct IssueFilter {
    #[serde(default)]
    pub filter: String,
    /// `open` (default), `closed` or `all`.
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub search: String,
    /// The account's login; needed by `assigned` / `created` / `mentioned`.
    #[serde(default)]
    pub me: Option<String>,
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::to_string).filter(|s| !s.is_empty())
}

pub fn parse_github(v: &Value) -> Issue {
    Issue {
        number: v["number"].as_u64().unwrap_or(0) as u32,
        title: text(&v["title"]).unwrap_or_default(),
        body: text(&v["body"]),
        state: if v["state"].as_str() == Some("closed") { "closed".into() } else { "open".into() },
        author: text(&v["user"]["login"]).unwrap_or_default(),
        assignees: names(&v["assignees"], "login"),
        labels: v["labels"].as_array().map(|a| a.iter().filter_map(|l| l["name"].as_str().or(l.as_str()).map(str::to_string)).collect()).unwrap_or_default(),
        milestone: text(&v["milestone"]["title"]),
        comments: v["comments"].as_u64().unwrap_or(0) as u32,
        url: text(&v["html_url"]).unwrap_or_default(),
        created_at: epoch(&v["created_at"]),
        updated_at: epoch(&v["updated_at"]),
        // `https://api.github.com/repos/o/r` → `o/r`
        repo: v["repository_url"].as_str().and_then(|u| u.split("/repos/").nth(1)).map(str::to_string),
    }
}

pub fn parse_gitlab(v: &Value) -> Issue {
    Issue {
        number: v["iid"].as_u64().unwrap_or(0) as u32,
        title: text(&v["title"]).unwrap_or_default(),
        body: text(&v["description"]),
        state: if v["state"].as_str() == Some("closed") { "closed".into() } else { "open".into() },
        author: text(&v["author"]["username"]).unwrap_or_default(),
        assignees: names(&v["assignees"], "username"),
        labels: v["labels"].as_array().map(|a| a.iter().filter_map(|l| l.as_str().or(l["name"].as_str()).map(str::to_string)).collect()).unwrap_or_default(),
        milestone: text(&v["milestone"]["title"]),
        comments: v["user_notes_count"].as_u64().unwrap_or(0) as u32,
        url: text(&v["web_url"]).unwrap_or_default(),
        created_at: epoch(&v["created_at"]),
        updated_at: epoch(&v["updated_at"]),
        // `group/sub/app#12` → `group/sub/app`
        repo: v["references"]["full"].as_str().and_then(|r| r.rsplit_once('#')).map(|(p, _)| p.to_string()),
    }
}

pub fn parse_bitbucket(v: &Value) -> Issue {
    let open = matches!(v["state"].as_str(), Some("new" | "open" | "on hold"));
    Issue {
        number: v["id"].as_u64().unwrap_or(0) as u32,
        title: text(&v["title"]).unwrap_or_default(),
        body: text(&v["content"]["raw"]),
        state: if open { "open".into() } else { "closed".into() },
        author: text(&v["reporter"]["nickname"]).or_else(|| text(&v["reporter"]["display_name"])).unwrap_or_default(),
        assignees: text(&v["assignee"]["nickname"]).or_else(|| text(&v["assignee"]["display_name"])).into_iter().collect(),
        labels: [text(&v["kind"]), text(&v["priority"])].into_iter().flatten().collect(),
        milestone: text(&v["milestone"]["name"]),
        comments: 0,
        url: text(&v["links"]["html"]["href"]).unwrap_or_default(),
        created_at: epoch(&v["created_on"]),
        updated_at: epoch(&v["updated_on"]),
        repo: text(&v["repository"]["full_name"]),
    }
}

pub fn parse(provider: &ProviderType, v: &Value) -> Issue {
    match provider {
        ProviderType::GitHub => parse_github(v),
        ProviderType::GitLab => parse_gitlab(v),
        ProviderType::Bitbucket => parse_bitbucket(v),
    }
}

fn me_or_err(f: &IssueFilter) -> Result<&str, String> {
    f.me.as_deref().filter(|m| !m.is_empty()).ok_or_else(|| "This filter needs the connected account".to_string())
}

/// Escapes a value for a GitHub search qualifier or a Bitbucket query string.
fn quoted(s: &str) -> String {
    format!("\"{}\"", s.replace(['"', '\\'], ""))
}

/// Page `page` (from 1) of the list: every service numbers its pages.
pub fn list_req(provider: &ProviderType, owner: &str, repo: &str, f: &IssueFilter, page: u32) -> Result<Req, String> {
    let req = first_page_req(provider, owner, repo, f)?;
    Ok(Req::get(page_path(&req.path, page)))
}

fn first_page_req(provider: &ProviderType, owner: &str, repo: &str, f: &IssueFilter) -> Result<Req, String> {
    let state = if f.state.is_empty() { "open" } else { f.state.as_str() };
    Ok(match provider {
        ProviderType::GitHub => {
            let search = f.search.trim();
            if !search.is_empty() {
                // The issues list cannot search text: the search API can, for this repository.
                let mut q = format!("repo:{}/{} is:issue {}", owner, repo, search);
                if state != "all" {
                    q.push_str(&format!(" is:{}", state));
                }
                for l in &f.labels {
                    q.push_str(&format!(" label:{}", quoted(l)));
                }
                match f.filter.as_str() {
                    "assigned" => q.push_str(&format!(" assignee:{}", me_or_err(f)?)),
                    "created" => q.push_str(&format!(" author:{}", me_or_err(f)?)),
                    "mentioned" => q.push_str(&format!(" mentions:{}", me_or_err(f)?)),
                    _ => {}
                }
                return Ok(Req::get(format!("/search/issues?{}", query(&[("q", &q), ("per_page", "50"), ("sort", "updated")]))));
            }
            let labels = f.labels.join(",");
            // The list mixes in pull requests, left out afterwards: larger pages keep about 50 issues.
            let mut pairs: Vec<(&str, &str)> = vec![("state", state), ("per_page", "100"), ("sort", "updated")];
            if !labels.is_empty() {
                pairs.push(("labels", &labels));
            }
            let me = match f.filter.as_str() {
                "assigned" | "created" | "mentioned" => Some(me_or_err(f)?.to_string()),
                _ => None,
            };
            if let Some(me) = &me {
                let key = match f.filter.as_str() {
                    "assigned" => "assignee",
                    "created" => "creator",
                    _ => "mentioned",
                };
                pairs.push((key, me));
            }
            Req::get(format!("{}/issues?{}", github::repo_path(owner, repo)?, query(&pairs)))
        }
        ProviderType::GitLab => {
            let gl_state = match state {
                "closed" => "closed",
                "all" => "all",
                _ => "opened",
            };
            let scope = match f.filter.as_str() {
                "assigned" => "assigned_to_me",
                "created" => "created_by_me",
                "mentioned" => return Err("GitLab cannot list the issues that mention you".into()),
                _ => "all",
            };
            let labels = f.labels.join(",");
            let mut pairs: Vec<(&str, &str)> = vec![("state", gl_state), ("scope", scope), ("per_page", "50"), ("order_by", "updated_at")];
            if !labels.is_empty() {
                pairs.push(("labels", &labels));
            }
            let search = f.search.trim();
            if !search.is_empty() {
                pairs.push(("search", search));
            }
            Req::get(format!("{}/issues?{}", gitlab::project_path(owner, repo)?, query(&pairs)))
        }
        ProviderType::Bitbucket => {
            let mut clauses: Vec<String> = Vec::new();
            match state {
                "closed" => clauses.push("(state = \"resolved\" OR state = \"closed\" OR state = \"invalid\" OR state = \"duplicate\" OR state = \"wontfix\")".into()),
                "all" => {}
                _ => clauses.push("(state = \"new\" OR state = \"open\" OR state = \"on hold\")".into()),
            }
            match f.filter.as_str() {
                "assigned" => clauses.push(format!("assignee.nickname = {}", quoted(me_or_err(f)?))),
                "created" => clauses.push(format!("reporter.nickname = {}", quoted(me_or_err(f)?))),
                "mentioned" => return Err("Bitbucket cannot list the issues that mention you".into()),
                _ => {}
            }
            let search = f.search.trim();
            if !search.is_empty() {
                clauses.push(format!("title ~ {}", quoted(search)));
            }
            let q = clauses.join(" AND ");
            let mut pairs: Vec<(&str, &str)> = vec![("pagelen", "50"), ("sort", "-updated_on")];
            if !q.is_empty() {
                pairs.push(("q", &q));
            }
            Req::get(format!("{}/issues?{}", bitbucket::repo_path(owner, repo)?, query(&pairs)))
        }
    })
}

/// Issues of a list or search response; GitHub pull requests (which its issue lists include)
/// are left out.
pub fn parse_list(provider: &ProviderType, body: &Value) -> Vec<Issue> {
    let items = match provider {
        ProviderType::GitHub => body.as_array().or(body["items"].as_array()),
        ProviderType::GitLab => body.as_array(),
        ProviderType::Bitbucket => body["values"].as_array(),
    };
    items
        .into_iter()
        .flatten()
        .filter(|v| v["pull_request"].is_null())
        .map(|v| parse(provider, v))
        .collect()
}

/// One page of issues. `has_more` comes from the service's pagination, not from the issues
/// kept: a GitHub page can hold only pull requests and still be followed by issues.
/// `page`: the last service page read, the next one to ask for being `page + 1`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct IssuePage {
    pub issues: Vec<Issue>,
    pub has_more: bool,
    pub page: u32,
}

pub fn parse_page(provider: &ProviderType, resp: &Response, page: u32) -> IssuePage {
    IssuePage { issues: parse_list(provider, &resp.body), has_more: has_next(provider, resp.link.as_deref(), resp.next_page.as_deref(), &resp.body), page }
}

/// Service pages read at most for one call while they hold only pull requests.
const EMPTY_PAGES: u32 = 5;

pub async fn list(api: &Api, owner: &str, repo: &str, f: &IssueFilter, page: u32) -> Result<IssuePage, String> {
    let p = api.account.provider.clone();
    let first = page.max(1);
    let mut n = first;
    loop {
        let resp = api.send_full(&list_req(&p, owner, repo, f, n)?).await.map_err(|e| {
            // Past the first page a 404 means the page no longer exists (issues closed meanwhile).
            if p == ProviderType::Bitbucket && n == 1 && e.contains("404") {
                "This Bitbucket repository has no issue tracker".to_string()
            } else {
                e
            }
        })?;
        let result = parse_page(&p, &resp, n);
        if !result.issues.is_empty() || !result.has_more || n + 1 - first >= EMPTY_PAGES {
            return Ok(result);
        }
        n += 1;
    }
}

/// Open pull requests and issues of a repository, as the service counts them.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct OpenCounts {
    pub prs: Option<u64>,
    /// None when the repository has no issue tracker.
    pub issues: Option<u64>,
}

/// One request per count: GitHub's search totals (its issue lists include pull requests),
/// GitLab's `x-total` header, Bitbucket's `size`.
pub fn count_reqs(provider: &ProviderType, owner: &str, repo: &str) -> Result<[Req; 2], String> {
    Ok(match provider {
        ProviderType::GitHub => {
            let q = |kind: &str| Req::get(format!("/search/issues?{}", query(&[("q", &format!("repo:{}/{} is:{} is:open", owner, repo, kind)), ("per_page", "1")])));
            [q("pr"), q("issue")]
        }
        ProviderType::GitLab => {
            let base = gitlab::project_path(owner, repo)?;
            [Req::get(format!("{}/merge_requests?state=opened&per_page=1", base)), Req::get(format!("{}/issues?state=opened&per_page=1", base))]
        }
        ProviderType::Bitbucket => {
            let base = bitbucket::repo_path(owner, repo)?;
            let open_issues = query(&[("q", "state = \"new\" OR state = \"open\" OR state = \"on hold\""), ("pagelen", "1")]);
            [Req::get(format!("{}/pullrequests?state=OPEN&pagelen=1", base)), Req::get(format!("{}/issues?{}", base, open_issues))]
        }
    })
}

pub fn parse_count(provider: &ProviderType, body: &Value, total_header: Option<&str>) -> Option<u64> {
    match provider {
        ProviderType::GitHub => body["total_count"].as_u64(),
        ProviderType::GitLab => total_header.and_then(|t| t.trim().parse().ok()),
        ProviderType::Bitbucket => body["size"].as_u64(),
    }
}

pub async fn open_counts(api: &Api, owner: &str, repo: &str) -> Result<OpenCounts, String> {
    let p = api.account.provider.clone();
    let [prs_req, issues_req] = count_reqs(&p, owner, repo)?;
    let (prs, issues) = tokio::join!(api.send_full(&prs_req), api.send_full(&issues_req));
    let prs = prs?;
    Ok(OpenCounts {
        prs: parse_count(&p, &prs.body, prs.total.as_deref()),
        issues: issues.ok().and_then(|r| parse_count(&p, &r.body, r.total.as_deref())),
    })
}

pub fn issue_path(provider: &ProviderType, owner: &str, repo: &str, number: u32) -> Result<String, String> {
    Ok(match provider {
        ProviderType::GitHub => format!("{}/issues/{}", github::repo_path(owner, repo)?, number),
        ProviderType::GitLab => format!("{}/issues/{}", gitlab::project_path(owner, repo)?, number),
        ProviderType::Bitbucket => format!("{}/issues/{}", bitbucket::repo_path(owner, repo)?, number),
    })
}

pub fn parse_comments(provider: &ProviderType, body: &Value) -> Vec<PrComment> {
    let comment = |id: &Value, author: Option<String>, text_body: &Value, at: &Value| PrComment {
        id: id.as_u64().map(|n| n.to_string()).unwrap_or_default(),
        author: author.unwrap_or_default(),
        body: text_body.as_str().unwrap_or("").to_string(),
        created_at: epoch(at),
    };
    match provider {
        ProviderType::GitHub => body.as_array().into_iter().flatten().map(|c| comment(&c["id"], text(&c["user"]["login"]), &c["body"], &c["created_at"])).collect(),
        ProviderType::GitLab => body
            .as_array()
            .into_iter()
            .flatten()
            .filter(|n| !n["system"].as_bool().unwrap_or(false))
            .map(|n| comment(&n["id"], text(&n["author"]["username"]), &n["body"], &n["created_at"]))
            .collect(),
        ProviderType::Bitbucket => body["values"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|c| text(&c["content"]["raw"]).is_some())
            .map(|c| comment(&c["id"], text(&c["user"]["display_name"]), &c["content"]["raw"], &c["created_on"]))
            .collect(),
    }
}

pub async fn detail(api: &Api, owner: &str, repo: &str, number: u32) -> Result<IssueDetail, String> {
    let p = api.account.provider.clone();
    let path = issue_path(&p, owner, repo, number)?;
    let comments_path = match p {
        ProviderType::GitLab => format!("{}/notes?sort=asc&per_page=100", path),
        ProviderType::GitHub => format!("{}/comments?per_page=100", path),
        ProviderType::Bitbucket => format!("{}/comments?pagelen=100", path),
    };
    let (issue_req, comments_req) = (Req::get(path), Req::get(comments_path));
    let (issue, comments) = tokio::join!(api.send(&issue_req), api.send_paged(&comments_req, super::pull_detail::PAGES));
    let issue = issue?;
    let mut notes = super::pull_detail::Notes::default();
    let items = notes.paged("Comments", comments);
    let body = if p == ProviderType::Bitbucket { json!({ "values": items }) } else { items };
    let mut comments = parse_comments(&p, &body);
    comments.sort_by_key(|c| c.created_at);
    Ok(IssueDetail { issue: parse(&p, &issue), comments, warnings: notes.0 })
}

pub fn comment_req(provider: &ProviderType, owner: &str, repo: &str, number: u32, body: &str) -> Result<Req, String> {
    let path = issue_path(provider, owner, repo, number)?;
    Ok(match provider {
        ProviderType::GitHub => Req::with(Method::Post, format!("{}/comments", path), json!({ "body": body })),
        ProviderType::GitLab => Req::with(Method::Post, format!("{}/notes", path), json!({ "body": body })),
        ProviderType::Bitbucket => Req::with(Method::Post, format!("{}/comments", path), json!({ "content": { "raw": body } })),
    })
}

pub fn state_req(provider: &ProviderType, owner: &str, repo: &str, number: u32, open: bool) -> Result<Req, String> {
    let path = issue_path(provider, owner, repo, number)?;
    Ok(match provider {
        ProviderType::GitHub => Req::with(Method::Patch, path, json!({ "state": if open { "open" } else { "closed" } })),
        ProviderType::GitLab => Req::with(Method::Put, path, json!({ "state_event": if open { "reopen" } else { "close" } })),
        ProviderType::Bitbucket => Req::with(Method::Put, path, json!({ "state": if open { "open" } else { "resolved" } })),
    })
}

#[derive(Debug, Clone, Deserialize)]
pub struct NewIssue {
    pub title: String,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub assignees: Vec<UserRef>,
}

pub fn create_req(provider: &ProviderType, owner: &str, repo: &str, issue: &NewIssue) -> Result<Req, String> {
    let title = issue.title.trim();
    if title.is_empty() {
        return Err("Enter a title".into());
    }
    let body = issue.body.as_deref().map(str::trim).filter(|b| !b.is_empty());
    Ok(match provider {
        ProviderType::GitHub => Req::with(
            Method::Post,
            format!("{}/issues", github::repo_path(owner, repo)?),
            json!({ "title": title, "body": body, "labels": issue.labels, "assignees": issue.assignees.iter().map(|u| &u.login).collect::<Vec<_>>() }),
        ),
        ProviderType::GitLab => {
            let ids = issue.assignees.iter().map(|u| u.id.parse::<u64>().map_err(|_| format!("Unknown GitLab user '{}'", u.login))).collect::<Result<Vec<_>, _>>()?;
            Req::with(
                Method::Post,
                format!("{}/issues", gitlab::project_path(owner, repo)?),
                json!({ "title": title, "description": body, "labels": issue.labels.join(","), "assignee_ids": ids }),
            )
        }
        ProviderType::Bitbucket => Req::with(
            Method::Post,
            format!("{}/issues", bitbucket::repo_path(owner, repo)?),
            json!({ "title": title, "content": { "raw": body.unwrap_or("") } }),
        ),
    })
}

pub async fn create(api: &Api, owner: &str, repo: &str, issue: &NewIssue) -> Result<Issue, String> {
    let p = api.account.provider.clone();
    Ok(parse(&p, &api.send(&create_req(&p, owner, repo, issue)?).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(filter: &str, state: &str, search: &str) -> IssueFilter {
        IssueFilter { filter: filter.into(), state: state.into(), labels: vec![], search: search.into(), me: Some("ann".into()) }
    }

    #[test]
    fn github_list_and_search_requests() {
        let gh = ProviderType::GitHub;
        let r = list_req(&gh, "o", "r", &IssueFilter { labels: vec!["bug".into(), "ui".into()], ..f("assigned", "closed", "") }, 1).unwrap();
        assert_eq!(r.path, "/repos/o/r/issues?state=closed&per_page=100&sort=updated&labels=bug%2Cui&assignee=ann");
        let r = list_req(&gh, "o", "r", &f("mentioned", "open", ""), 1).unwrap();
        assert!(r.path.ends_with("&mentioned=ann"), "{}", r.path);
        let r = list_req(&gh, "o", "r", &IssueFilter { labels: vec!["good first".into()], ..f("created", "open", "crash") }, 1).unwrap();
        assert_eq!(r.path, "/search/issues?q=repo%3Ao%2Fr+is%3Aissue+crash+is%3Aopen+label%3A%22good+first%22+author%3Aann&per_page=50&sort=updated");
        let no_me = IssueFilter { me: None, ..f("assigned", "open", "") };
        assert!(list_req(&gh, "o", "r", &no_me, 1).is_err());
    }

    #[test]
    fn gitlab_and_bitbucket_list_requests() {
        let r = list_req(&ProviderType::GitLab, "g", "a", &f("created", "all", "login"), 1).unwrap();
        assert_eq!(r.path, "/projects/g%2Fa/issues?state=all&scope=created_by_me&per_page=50&order_by=updated_at&search=login");
        assert!(list_req(&ProviderType::GitLab, "g", "a", &f("mentioned", "open", ""), 1).is_err());
        let r = list_req(&ProviderType::Bitbucket, "t", "a", &f("assigned", "open", "x\"y"), 1).unwrap();
        assert!(r.path.starts_with("/repositories/t/a/issues?pagelen=50&sort=-updated_on&q="), "{}", r.path);
        assert!(r.path.contains("assignee.nickname+%3D+%22ann%22"), "{}", r.path);
        assert!(r.path.contains("title+%7E+%22xy%22"), "{}", r.path);
    }

    #[test]
    fn second_page_requests() {
        let gh = ProviderType::GitHub;
        assert_eq!(list_req(&gh, "o", "r", &f("all", "open", ""), 2).unwrap().path, "/repos/o/r/issues?state=open&per_page=100&sort=updated&page=2");
        assert_eq!(
            list_req(&gh, "o", "r", &f("all", "open", "crash"), 2).unwrap().path,
            "/search/issues?q=repo%3Ao%2Fr+is%3Aissue+crash+is%3Aopen&per_page=50&sort=updated&page=2"
        );
        assert_eq!(
            list_req(&ProviderType::GitLab, "g", "a", &f("all", "open", ""), 2).unwrap().path,
            "/projects/g%2Fa/issues?state=opened&scope=all&per_page=50&order_by=updated_at&page=2"
        );
        let bb = list_req(&ProviderType::Bitbucket, "t", "a", &f("all", "all", ""), 3).unwrap();
        assert_eq!(bb.path, "/repositories/t/a/issues?pagelen=50&sort=-updated_on&page=3");
    }

    #[test]
    fn has_more_follows_the_service_pages() {
        let resp = |body: Value, link: Option<&str>, next_page: Option<&str>| Response { body, link: link.map(str::to_string), next_page: next_page.map(str::to_string), total: None };
        // A GitHub page of pull requests only: nothing kept, yet issues may follow.
        let prs = json!([{"number": 9, "title": "PR", "pull_request": {"url": "x"}}]);
        let page = parse_page(&ProviderType::GitHub, &resp(prs, Some("<https://api.github.com/x?page=2>; rel=\"next\", <https://api.github.com/x?page=5>; rel=\"last\""), None), 1);
        assert_eq!((page.issues.len(), page.has_more, page.page), (0, true, 1));
        let last = parse_page(&ProviderType::GitHub, &resp(json!({"items": [{"number": 3}]}), Some("<https://api.github.com/x?page=1>; rel=\"prev\""), None), 2);
        assert_eq!((last.issues.len(), last.has_more), (1, false));
        assert!(parse_page(&ProviderType::GitLab, &resp(json!([{"iid": 1}]), None, Some("2")), 1).has_more);
        assert!(!parse_page(&ProviderType::GitLab, &resp(json!([{"iid": 1}]), None, Some("")), 1).has_more);
        assert!(parse_page(&ProviderType::Bitbucket, &resp(json!({"values": [], "next": "https://api.bitbucket.org/2.0/x?page=2"}), None, None), 1).has_more);
        assert!(!parse_page(&ProviderType::Bitbucket, &resp(json!({"values": []}), None, None), 1).has_more);
    }

    #[tokio::test]
    async fn pages_of_pull_requests_only_are_skipped() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let pages = [
            ("Link: <https://api.github.com/x?page=2>; rel=\"next\"\r\n", r#"[{"number": 9, "pull_request": {}}]"#),
            ("", r#"[{"number": 4, "title": "Bug"}]"#),
        ];
        let server = tokio::spawn(async move {
            let mut lines = Vec::new();
            for (headers, body) in pages {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = vec![0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                lines.push(String::from_utf8_lossy(&buf[..n]).lines().next().unwrap_or("").to_string());
                let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n{}Content-Length: {}\r\nConnection: close\r\n\r\n{}", headers, body.len(), body);
                let _ = sock.write_all(resp.as_bytes()).await;
            }
            lines
        });
        let api = Api::with_base(crate::providers::api::Account::public(ProviderType::GitHub), &base);
        let page = list(&api, "o", "r", &f("all", "open", ""), 1).await.unwrap();
        assert_eq!((page.issues.iter().map(|i| i.number).collect::<Vec<_>>(), page.has_more, page.page), (vec![4], false, 2));
        let lines = server.await.unwrap();
        assert!(lines[1].starts_with("GET /repos/o/r/issues?") && lines[1].contains("&page=2 "), "{:?}", lines);
    }

    #[test]
    fn list_parsing_skips_pull_requests() {
        let gh = json!([
            {"number": 1, "title": "Bug", "state": "open", "user": {"login": "ann"}, "labels": [{"name": "bug"}], "comments": 2,
             "assignees": [{"login": "bob"}], "milestone": {"title": "v1"}, "html_url": "https://github.com/o/r/issues/1",
             "repository_url": "https://api.github.com/repos/o/r"},
            {"number": 2, "title": "A PR", "state": "open", "pull_request": {"url": "x"}}
        ]);
        let issues = parse_list(&ProviderType::GitHub, &gh);
        assert_eq!(issues.len(), 1);
        assert_eq!((issues[0].labels.clone(), issues[0].assignees.clone(), issues[0].milestone.as_deref()), (vec!["bug".to_string()], vec!["bob".to_string()], Some("v1")));
        assert_eq!(issues[0].repo.as_deref(), Some("o/r"));
        let search = json!({"items": [{"number": 3, "title": "Found", "state": "closed"}]});
        assert_eq!(parse_list(&ProviderType::GitHub, &search)[0].state, "closed");
        let gl = json!([{"iid": 4, "title": "T", "state": "opened", "description": "D", "author": {"username": "ann"}, "labels": ["ui"],
            "user_notes_count": 3, "references": {"full": "g/sub/a#4"}}]);
        let i = &parse_list(&ProviderType::GitLab, &gl)[0];
        assert_eq!((i.number, i.state.as_str(), i.comments, i.repo.as_deref()), (4, "open", 3, Some("g/sub/a")));
        let bb = json!({"values": [{"id": 5, "title": "T", "state": "resolved", "content": {"raw": "x"}, "kind": "bug", "reporter": {"nickname": "ann"}}]});
        let i = &parse_list(&ProviderType::Bitbucket, &bb)[0];
        assert_eq!((i.number, i.state.as_str(), i.labels.clone()), (5, "closed", vec!["bug".to_string()]));
    }

    #[test]
    fn open_counts_requests_and_parsing() {
        let [prs, issues] = count_reqs(&ProviderType::GitHub, "o", "r").unwrap();
        assert_eq!(prs.path, "/search/issues?q=repo%3Ao%2Fr+is%3Apr+is%3Aopen&per_page=1");
        assert_eq!(issues.path, "/search/issues?q=repo%3Ao%2Fr+is%3Aissue+is%3Aopen&per_page=1");
        assert_eq!(parse_count(&ProviderType::GitHub, &json!({"total_count": 132, "items": []}), None), Some(132));
        let [prs, _] = count_reqs(&ProviderType::GitLab, "g", "a").unwrap();
        assert_eq!(prs.path, "/projects/g%2Fa/merge_requests?state=opened&per_page=1");
        assert_eq!(parse_count(&ProviderType::GitLab, &json!([{}]), Some("57")), Some(57));
        assert_eq!(parse_count(&ProviderType::GitLab, &json!([{}]), None), None, "no x-total past 10 000");
        let [_, issues] = count_reqs(&ProviderType::Bitbucket, "t", "a").unwrap();
        assert!(issues.path.starts_with("/repositories/t/a/issues?q=state+%3D+%22new%22"), "{}", issues.path);
        assert_eq!(parse_count(&ProviderType::Bitbucket, &json!({"size": 4, "values": []}), None), Some(4));
    }

    #[test]
    fn comments_and_actions() {
        let notes = json!([{"id": 1, "body": "hi", "author": {"username": "ann"}}, {"id": 2, "body": "changed the title", "system": true}]);
        assert_eq!(parse_comments(&ProviderType::GitLab, &notes).len(), 1);
        assert_eq!(comment_req(&ProviderType::GitLab, "g", "a", 4, "x").unwrap().path, "/projects/g%2Fa/issues/4/notes");
        assert_eq!(comment_req(&ProviderType::Bitbucket, "t", "a", 4, "x").unwrap().body.unwrap()["content"]["raw"], "x");
        assert_eq!(state_req(&ProviderType::GitHub, "o", "r", 4, false).unwrap().body.unwrap()["state"], "closed");
        assert_eq!(state_req(&ProviderType::GitLab, "g", "a", 4, true).unwrap().body.unwrap()["state_event"], "reopen");
        assert_eq!(state_req(&ProviderType::Bitbucket, "t", "a", 4, false).unwrap().body.unwrap()["state"], "resolved");

        let new = NewIssue { title: " Crash ".into(), body: Some("".into()), labels: vec!["bug".into()], assignees: vec![UserRef { id: "5".into(), login: "bob".into(), name: None }] };
        let gh = create_req(&ProviderType::GitHub, "o", "r", &new).unwrap().body.unwrap();
        assert_eq!((gh["title"].as_str(), gh["body"].is_null(), gh["assignees"].clone()), (Some("Crash"), true, json!(["bob"])));
        let gl = create_req(&ProviderType::GitLab, "g", "a", &new).unwrap().body.unwrap();
        assert_eq!((gl["labels"].as_str(), gl["assignee_ids"].clone()), (Some("bug"), json!([5])));
        assert!(create_req(&ProviderType::GitHub, "o", "r", &NewIssue { title: " ".into(), ..new.clone() }).is_err());
    }
}
