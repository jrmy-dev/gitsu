//! Pull requests (GitHub, Bitbucket) and merge requests (GitLab): list and create.

use super::api::{query, Api, Method, Req};
use super::types::*;
use super::{bitbucket, github, gitlab, ProviderType};
use serde::Serialize;
use serde_json::{json, Value};

/// `state`: `open`, `closed`, `merged` or `all`.
pub fn list_req(provider: &ProviderType, owner: &str, repo: &str, state: &str) -> Result<Req, String> {
    Ok(match provider {
        ProviderType::GitHub => {
            // GitHub has no "merged" filter: merged pull requests are closed ones with `merged_at`.
            let gh_state = match state {
                "closed" | "merged" => "closed",
                "all" => "all",
                _ => "open",
            };
            let q = query(&[("state", gh_state), ("per_page", "50"), ("sort", "updated"), ("direction", "desc")]);
            Req::get(format!("{}/pulls?{}", github::repo_path(owner, repo)?, q))
        }
        ProviderType::GitLab => {
            let gl_state = match state {
                "closed" => "closed",
                "merged" => "merged",
                "all" => "all",
                _ => "opened",
            };
            let q = query(&[("state", gl_state), ("per_page", "50"), ("order_by", "updated_at")]);
            Req::get(format!("{}/merge_requests?{}", gitlab::project_path(owner, repo)?, q))
        }
        ProviderType::Bitbucket => {
            let states: &[&str] = match state {
                "closed" => &["DECLINED", "SUPERSEDED"],
                "merged" => &["MERGED"],
                "all" => &["OPEN", "MERGED", "DECLINED", "SUPERSEDED"],
                _ => &["OPEN"],
            };
            let mut pairs: Vec<(&str, &str)> = states.iter().map(|s| ("state", *s)).collect();
            pairs.push(("pagelen", "50"));
            Req::get(format!("{}/pullrequests?{}", bitbucket::repo_path(owner, repo)?, query(&pairs)))
        }
    })
}

pub fn parse_pr(provider: &ProviderType, v: &Value) -> PR {
    match provider {
        ProviderType::GitHub => github::parse_pr(v),
        ProviderType::GitLab => gitlab::parse_mr(v),
        ProviderType::Bitbucket => bitbucket::parse_pr(v),
    }
}

pub fn parse_list(provider: &ProviderType, body: &Value, state: &str) -> Vec<PR> {
    let items = match provider {
        ProviderType::Bitbucket => body["values"].as_array(),
        _ => body.as_array(),
    };
    items
        .map(|a| a.iter().map(|v| parse_pr(provider, v)).collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .filter(|pr| match state {
            "merged" => pr.state == PRState::Merged,
            "closed" if *provider == ProviderType::GitHub => pr.state == PRState::Closed,
            _ => true,
        })
        .collect()
}

pub async fn list(api: &Api, owner: &str, repo: &str, state: &str) -> Result<Vec<PR>, String> {
    let provider = api.account.provider.clone();
    let body = api.send(&list_req(&provider, owner, repo, state)?).await?;
    Ok(parse_list(&provider, &body, state))
}

/// `list_req` with another page size (GitHub and GitLab; Bitbucket stays at its maximum, 50).
pub fn with_page_size(req: Req, size: u32) -> Req {
    let path = req.path.replace("per_page=50", &format!("per_page={}", size));
    Req { path, ..req }
}

fn gitlab_ids(users: &[UserRef]) -> Result<Vec<u64>, String> {
    users.iter().map(|u| u.id.parse::<u64>().map_err(|_| format!("Unknown GitLab user '{}'", u.login))).collect()
}

pub fn create_req(provider: &ProviderType, owner: &str, repo: &str, data: &CreatePRData) -> Result<Req, String> {
    Ok(match provider {
        ProviderType::GitHub => Req::with(
            Method::Post,
            format!("{}/pulls", github::repo_path(owner, repo)?),
            json!({ "title": data.title, "body": data.description, "head": data.head, "base": data.base, "draft": data.draft }),
        ),
        ProviderType::GitLab => {
            // GitLab marks drafts by the title prefix.
            let title = if data.draft && !data.title.starts_with("Draft:") { format!("Draft: {}", data.title) } else { data.title.clone() };
            let mut body = json!({
                "title": title,
                "description": data.description,
                "source_branch": data.head,
                "target_branch": data.base,
            });
            if !data.reviewers.is_empty() {
                body["reviewer_ids"] = json!(gitlab_ids(&data.reviewers)?);
            }
            if !data.assignees.is_empty() {
                body["assignee_ids"] = json!(gitlab_ids(&data.assignees)?);
            }
            if !data.labels.is_empty() {
                body["labels"] = json!(data.labels.join(","));
            }
            if let Some(m) = data.milestone {
                body["milestone_id"] = json!(m);
            }
            Req::with(Method::Post, format!("{}/merge_requests", gitlab::project_path(owner, repo)?), body)
        }
        ProviderType::Bitbucket => Req::with(
            Method::Post,
            format!("{}/pullrequests", bitbucket::repo_path(owner, repo)?),
            json!({
                "title": data.title,
                "description": data.description,
                "draft": data.draft,
                "source": { "branch": { "name": data.head } },
                "destination": { "branch": { "name": data.base } },
            }),
        ),
    })
}

/// GitHub sets reviewers, assignees, labels and the milestone after creation.
pub fn github_followups(owner: &str, repo: &str, number: u32, data: &CreatePRData) -> Result<Vec<Req>, String> {
    let base = github::repo_path(owner, repo)?;
    let mut reqs = Vec::new();
    if !data.reviewers.is_empty() {
        let logins: Vec<&str> = data.reviewers.iter().map(|u| u.login.as_str()).collect();
        reqs.push(Req::with(Method::Post, format!("{}/pulls/{}/requested_reviewers", base, number), json!({ "reviewers": logins })));
    }
    let mut issue = serde_json::Map::new();
    if !data.assignees.is_empty() {
        issue.insert("assignees".into(), json!(data.assignees.iter().map(|u| u.login.as_str()).collect::<Vec<_>>()));
    }
    if !data.labels.is_empty() {
        issue.insert("labels".into(), json!(data.labels));
    }
    if let Some(m) = data.milestone {
        issue.insert("milestone".into(), json!(m));
    }
    if !issue.is_empty() {
        reqs.push(Req::with(Method::Patch, format!("{}/issues/{}", base, number), Value::Object(issue)));
    }
    Ok(reqs)
}

/// Creates the pull request. When it exists but a follow-up (reviewers, labels…) fails, the
/// pull request is still returned with the warning.
pub async fn create(api: &Api, owner: &str, repo: &str, data: &CreatePRData) -> Result<(PR, Option<String>), String> {
    let provider = api.account.provider.clone();
    let body = api.send(&create_req(&provider, owner, repo, data)?).await?;
    let pr = parse_pr(&provider, &body);
    let mut warning = None;
    if provider == ProviderType::GitHub {
        for req in github_followups(owner, repo, pr.number, data)? {
            if let Err(e) = api.send(&req).await {
                warning = Some(format!("Created, but reviewers, assignees, labels or milestone were not all set: {}", e));
                break;
            }
        }
    }
    Ok((pr, warning))
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Label {
    pub name: String,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Milestone {
    pub id: u64,
    pub title: String,
}

/// What the creation form offers: people who can be assigned / asked to review, labels, open milestones.
#[derive(Debug, Clone, Default, Serialize)]
pub struct RepoMetadata {
    pub users: Vec<UserRef>,
    pub labels: Vec<Label>,
    pub milestones: Vec<Milestone>,
}

pub fn metadata_reqs(provider: &ProviderType, owner: &str, repo: &str) -> Result<Vec<Req>, String> {
    Ok(match provider {
        ProviderType::GitHub => {
            let base = github::repo_path(owner, repo)?;
            vec![
                Req::get(format!("{}/assignees?per_page=100", base)),
                Req::get(format!("{}/labels?per_page=100", base)),
                Req::get(format!("{}/milestones?state=open&per_page=100", base)),
            ]
        }
        ProviderType::GitLab => {
            let base = gitlab::project_path(owner, repo)?;
            vec![
                Req::get(format!("{}/members/all?per_page=100", base)),
                Req::get(format!("{}/labels?per_page=100", base)),
                Req::get(format!("{}/milestones?state=active&per_page=100", base)),
            ]
        }
        ProviderType::Bitbucket => Vec::new(),
    })
}

pub fn parse_metadata(provider: &ProviderType, users: &Value, labels: &Value, milestones: &Value) -> RepoMetadata {
    let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
    let (login_key, milestone_key) = match provider {
        ProviderType::GitLab => ("username", "id"),
        _ => ("login", "number"),
    };
    RepoMetadata {
        users: list(users)
            .iter()
            .filter_map(|u| {
                Some(UserRef {
                    id: u["id"].as_u64().map(|n| n.to_string())?,
                    login: u[login_key].as_str()?.to_string(),
                    name: u["name"].as_str().map(str::to_string),
                })
            })
            .collect(),
        labels: list(labels)
            .iter()
            .filter_map(|l| Some(Label { name: l["name"].as_str()?.to_string(), color: l["color"].as_str().map(|c| c.trim_start_matches('#').to_string()) }))
            .collect(),
        milestones: list(milestones)
            .iter()
            .filter_map(|m| Some(Milestone { id: m[milestone_key].as_u64()?, title: m["title"].as_str()?.to_string() }))
            .collect(),
    }
}

pub async fn metadata(api: &Api, owner: &str, repo: &str) -> Result<RepoMetadata, String> {
    let provider = api.account.provider.clone();
    let reqs = metadata_reqs(&provider, owner, repo)?;
    if reqs.is_empty() {
        return Ok(RepoMetadata::default());
    }
    let (users, labels, milestones) = tokio::join!(api.send(&reqs[0]), api.send(&reqs[1]), api.send(&reqs[2]));
    // Assignees need push access on GitHub: a read-only token still gets labels.
    Ok(parse_metadata(&provider, &users.unwrap_or_default(), &labels?, &milestones.unwrap_or_default()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_requests() {
        let r = list_req(&ProviderType::GitHub, "o", "r", "merged").unwrap();
        assert_eq!(r.path, "/repos/o/r/pulls?state=closed&per_page=50&sort=updated&direction=desc");
        let r = list_req(&ProviderType::GitLab, "grp/sub", "app", "open").unwrap();
        assert_eq!(r.path, "/projects/grp%2Fsub%2Fapp/merge_requests?state=opened&per_page=50&order_by=updated_at");
        let r = list_req(&ProviderType::Bitbucket, "team", "api", "closed").unwrap();
        assert_eq!(r.path, "/repositories/team/api/pullrequests?state=DECLINED&state=SUPERSEDED&pagelen=50");
        assert!(list_req(&ProviderType::GitHub, "..", "r", "open").is_err());
    }

    #[test]
    fn github_list_parsing() {
        let body = json!([
            {"id": 1, "number": 7, "title": "Add X", "body": "desc", "state": "open", "draft": true,
             "user": {"login": "ann"}, "head": {"ref": "feat/x", "sha": "abc"}, "base": {"ref": "main"},
             "html_url": "https://github.com/o/r/pull/7", "created_at": "2026-10-01T10:00:00Z", "updated_at": "2026-10-02T10:00:00Z",
             "assignees": [{"login": "bob"}], "requested_reviewers": [{"login": "cid"}], "labels": [{"name": "bug"}]},
            {"id": 2, "number": 8, "title": "Old", "state": "closed", "merged_at": "2026-09-01T00:00:00Z",
             "user": {"login": "bob"}, "head": {"ref": "x"}, "base": {"ref": "main"}},
            {"id": 3, "number": 9, "title": "Rejected", "state": "closed", "merged_at": null,
             "user": {"login": "bob"}, "head": {"ref": "y"}, "base": {"ref": "main"}}
        ]);
        let all = parse_list(&ProviderType::GitHub, &body, "all");
        assert_eq!(all[0].state, PRState::Draft);
        assert!(all[0].draft);
        assert_eq!(all[0].head_sha.as_deref(), Some("abc"));
        assert_eq!(all[0].assignees, vec!["bob"]);
        assert_eq!(all[0].reviewers, vec!["cid"]);
        assert_eq!(all[0].labels, vec!["bug"]);
        assert_eq!(all[0].updated_at, 1790935200);
        assert_eq!(all[1].state, PRState::Merged);
        let merged = parse_list(&ProviderType::GitHub, &body, "merged");
        assert_eq!(merged.iter().map(|p| p.number).collect::<Vec<_>>(), vec![8]);
        let closed = parse_list(&ProviderType::GitHub, &body, "closed");
        assert_eq!(closed.iter().map(|p| p.number).collect::<Vec<_>>(), vec![9]);
    }

    #[test]
    fn gitlab_and_bitbucket_list_parsing() {
        let gl = json!([{"id": 11, "iid": 3, "title": "Draft: WIP", "state": "opened", "draft": true, "sha": "def",
            "author": {"username": "ann"}, "source_branch": "f", "target_branch": "main", "web_url": "https://gitlab.com/g/a/-/merge_requests/3",
            "assignees": [{"username": "bob"}], "reviewers": [{"username": "cid"}], "labels": ["ui"]}]);
        let prs = parse_list(&ProviderType::GitLab, &gl, "open");
        assert_eq!((prs[0].number, prs[0].state.clone(), prs[0].labels.clone()), (3, PRState::Draft, vec!["ui".to_string()]));
        assert_eq!(prs[0].reviewers, vec!["cid"]);
        let bb = json!({"values": [{"id": 5, "title": "T", "state": "MERGED", "author": {"display_name": "Ann", "nickname": "ann"},
            "source": {"branch": {"name": "f"}, "commit": {"hash": "123"}}, "destination": {"branch": {"name": "main"}},
            "links": {"html": {"href": "https://bitbucket.org/t/a/pull-requests/5"}}, "updated_on": "2026-10-01T10:00:00.000000+00:00"}]});
        let prs = parse_list(&ProviderType::Bitbucket, &bb, "merged");
        assert_eq!((prs[0].number, prs[0].state.clone()), (5, PRState::Merged));
        assert_eq!(prs[0].author_login, "ann");
        assert_eq!(prs[0].head_sha.as_deref(), Some("123"));
        let draft = json!({"values": [{"id": 6, "title": "D", "state": "OPEN", "draft": true}]});
        let prs = parse_list(&ProviderType::Bitbucket, &draft, "open");
        assert_eq!((prs[0].state.clone(), prs[0].draft), (PRState::Draft, true));
    }

    fn user(id: &str, login: &str) -> UserRef {
        UserRef { id: id.into(), login: login.into(), name: None }
    }

    #[test]
    fn richer_creation_requests() {
        let data = CreatePRData {
            title: "Add X".into(),
            description: None,
            head: "f".into(),
            base: "main".into(),
            draft: true,
            reviewers: vec![user("7", "ann")],
            assignees: vec![user("9", "bob")],
            labels: vec!["ui".into(), "bug".into()],
            milestone: Some(3),
        };
        let gh = create_req(&ProviderType::GitHub, "o", "r", &data).unwrap();
        assert_eq!(gh.body.as_ref().unwrap()["draft"], true);
        let follow = github_followups("o", "r", 12, &data).unwrap();
        assert_eq!(follow[0].path, "/repos/o/r/pulls/12/requested_reviewers");
        assert_eq!(follow[0].body.as_ref().unwrap()["reviewers"], json!(["ann"]));
        assert_eq!((follow[1].method, follow[1].path.as_str()), (Method::Patch, "/repos/o/r/issues/12"));
        assert_eq!(follow[1].body.as_ref().unwrap(), &json!({"assignees": ["bob"], "labels": ["ui", "bug"], "milestone": 3}));
        let plain = CreatePRData { draft: false, reviewers: vec![], assignees: vec![], labels: vec![], milestone: None, ..data.clone() };
        assert!(github_followups("o", "r", 12, &plain).unwrap().is_empty());

        let gl = create_req(&ProviderType::GitLab, "g", "a", &data).unwrap().body.unwrap();
        assert_eq!(gl["title"], "Draft: Add X");
        assert_eq!(gl["reviewer_ids"], json!([7]));
        assert_eq!(gl["assignee_ids"], json!([9]));
        assert_eq!(gl["labels"], "ui,bug");
        assert_eq!(gl["milestone_id"], 3);
        let bad = CreatePRData { reviewers: vec![user("ann", "ann")], ..data.clone() };
        assert!(create_req(&ProviderType::GitLab, "g", "a", &bad).is_err());
        assert_eq!(create_req(&ProviderType::Bitbucket, "t", "a", &data).unwrap().body.unwrap()["draft"], true);
    }

    #[test]
    fn metadata_parsing() {
        let reqs = metadata_reqs(&ProviderType::GitLab, "g", "a").unwrap();
        assert_eq!(reqs[0].path, "/projects/g%2Fa/members/all?per_page=100");
        assert!(metadata_reqs(&ProviderType::Bitbucket, "t", "a").unwrap().is_empty());
        let gh = parse_metadata(
            &ProviderType::GitHub,
            &json!([{"id": 1, "login": "ann"}, {"login": "no-id"}]),
            &json!([{"name": "bug", "color": "d73a4a"}]),
            &json!([{"number": 4, "title": "v1"}]),
        );
        assert_eq!((gh.users.len(), gh.users[0].id.as_str(), gh.users[0].login.as_str()), (1, "1", "ann"));
        assert_eq!(gh.labels[0].color.as_deref(), Some("d73a4a"));
        assert_eq!((gh.milestones[0].id, gh.milestones[0].title.as_str()), (4, "v1"));
        let gl = parse_metadata(
            &ProviderType::GitLab,
            &json!([{"id": 5, "username": "bob", "name": "Bob"}]),
            &json!([{"name": "ui", "color": "#ff0000"}]),
            &json!([{"id": 40, "iid": 2, "title": "Sprint"}]),
        );
        assert_eq!((gl.users[0].login.as_str(), gl.users[0].name.as_deref()), ("bob", Some("Bob")));
        assert_eq!(gl.labels[0].color.as_deref(), Some("ff0000"));
        assert_eq!(gl.milestones[0].id, 40);
    }

    #[test]
    fn create_requests() {
        let data = CreatePRData {
            title: "T".into(), description: Some("D".into()), head: "f".into(), base: "main".into(),
            draft: false, reviewers: vec![], assignees: vec![], labels: vec![], milestone: None,
        };
        let r = create_req(&ProviderType::GitLab, "g", "a", &data).unwrap();
        assert_eq!(r.method, Method::Post);
        assert_eq!(r.path, "/projects/g%2Fa/merge_requests");
        assert_eq!(r.body.unwrap()["source_branch"], "f");
        let r = create_req(&ProviderType::Bitbucket, "t", "a", &data).unwrap();
        assert_eq!(r.body.unwrap()["destination"]["branch"]["name"], "main");
    }
}
