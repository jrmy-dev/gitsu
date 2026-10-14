use crate::providers::api::{Api, Req};
use crate::providers::types::*;

pub async fn get_user(api: &Api) -> Result<ProviderUser, String> {
    let d = api.send(&Req::get("/user")).await?;
    Ok(ProviderUser {
        id: d["id"].as_u64().unwrap_or(0).to_string(),
        login: d["login"].as_str().unwrap_or("").to_string(),
        name: d["name"].as_str().map(|s| s.to_string()),
        avatar_url: d["avatar_url"].as_str().map(|s| s.to_string()),
        provider: ProviderType::GitHub,
    })
}

/// `/repos/{owner}/{repo}` with both parts escaped.
pub fn repo_path(owner: &str, repo: &str) -> Result<String, String> {
    Ok(format!("/repos/{}/{}", super::path_segment(owner)?, super::path_segment(repo)?))
}

/// CI of a commit; an unreachable or refusing service reads as no checks.
pub async fn get_commit_status(api: &Api, owner: &str, repo: &str, sha: &str) -> Result<CommitStatus, String> {
    Ok(commit_status(api, owner, repo, sha)
        .await
        .unwrap_or(CommitStatus { state: StatusState::Unknown, description: None, contexts: vec![] }))
}

/// CI of a commit, failing when the service does not answer (rate limit, permissions).
pub async fn commit_status(api: &Api, owner: &str, repo: &str, sha: &str) -> Result<CommitStatus, String> {
    let path = format!("{}/commits/{}/status", repo_path(owner, repo)?, super::path_segment(sha)?);
    let d = api.send(&Req::get(path)).await?;
    let state = parse_gh_state(d["state"].as_str().unwrap_or(""));
    let contexts: Vec<StatusContext> = d["statuses"]
        .as_array()
        .unwrap_or(&vec![])
        .iter()
        .map(|s| StatusContext {
            context: s["context"].as_str().unwrap_or("").to_string(),
            state: parse_gh_state(s["state"].as_str().unwrap_or("")),
            description: s["description"].as_str().map(|s| s.to_string()),
            target_url: s["target_url"].as_str().map(|s| s.to_string()),
        })
        .collect();
    Ok(CommitStatus {
        state,
        description: d["sha"].as_str().map(|_| format!("{} checks", contexts.len())),
        contexts,
    })
}

pub fn parse_gh_state(s: &str) -> StatusState {
    match s {
        "success" => StatusState::Success,
        "failure" | "error" => StatusState::Failure,
        "pending" => StatusState::Pending,
        _ => StatusState::Unknown,
    }
}

pub fn parse_pr(pr: &serde_json::Value) -> PR {
    let is_draft = pr["draft"].as_bool().unwrap_or(false);
    let state = if is_draft && pr["state"].as_str() == Some("open") {
        PRState::Draft
    } else {
        match pr["state"].as_str().unwrap_or("open") {
            "open" => PRState::Open,
            "closed" => {
                if pr["merged_at"].is_string() { PRState::Merged } else { PRState::Closed }
            }
            _ => PRState::Closed,
        }
    };
    PR {
        id: pr["id"].as_u64().unwrap_or(0).to_string(),
        number: pr["number"].as_u64().unwrap_or(0) as u32,
        title: pr["title"].as_str().unwrap_or("").to_string(),
        description: pr["body"].as_str().map(|s| s.to_string()),
        state,
        author: pr["user"]["login"].as_str().unwrap_or("").to_string(),
        head_branch: pr["head"]["ref"].as_str().unwrap_or("").to_string(),
        base_branch: pr["base"]["ref"].as_str().unwrap_or("").to_string(),
        url: pr["html_url"].as_str().unwrap_or("").to_string(),
        created_at: epoch(&pr["created_at"]),
        updated_at: epoch(&pr["updated_at"]),
        draft: is_draft,
        head_sha: pr["head"]["sha"].as_str().map(str::to_string),
        author_login: pr["user"]["login"].as_str().unwrap_or("").to_string(),
        assignees: names(&pr["assignees"], "login"),
        reviewers: names(&pr["requested_reviewers"], "login"),
        labels: names(&pr["labels"], "name"),
        // A deleted fork has no head repository.
        from_fork: pr["head"]["repo"]["full_name"] != pr["base"]["repo"]["full_name"] && !pr["base"]["repo"].is_null(),
    }
}
