use crate::providers::api::{Api, Req};
use crate::providers::types::*;

pub async fn get_user(api: &Api) -> Result<ProviderUser, String> {
    let d = api.send(&Req::get("/user")).await?;
    Ok(ProviderUser {
        id: d["account_id"].as_str().unwrap_or("").to_string(),
        login: d["username"].as_str().or(d["nickname"].as_str()).unwrap_or("").to_string(),
        name: d["display_name"].as_str().map(|s| s.to_string()),
        avatar_url: d["links"]["avatar"]["href"].as_str().map(|s| s.to_string()),
        provider: ProviderType::Bitbucket,
    })
}

pub fn repo_path(owner: &str, repo: &str) -> Result<String, String> {
    Ok(format!("/repositories/{}/{}", super::path_segment(owner)?, super::path_segment(repo)?))
}

/// CI of a commit; an unreachable or refusing service reads as no checks.
pub async fn get_commit_status(api: &Api, owner: &str, repo: &str, sha: &str) -> Result<CommitStatus, String> {
    Ok(commit_status(api, owner, repo, sha)
        .await
        .unwrap_or(CommitStatus { state: StatusState::Unknown, description: None, contexts: vec![] }))
}

/// CI of a commit, failing when the service does not answer (rate limit, permissions).
pub async fn commit_status(api: &Api, owner: &str, repo: &str, sha: &str) -> Result<CommitStatus, String> {
    let path = format!("{}/commit/{}/statuses", repo_path(owner, repo)?, super::path_segment(sha)?);
    let d = api.send(&Req::get(path)).await?;
    let values = d["values"].as_array().cloned().unwrap_or_default();
    let overall = if values.iter().any(|s| s["state"].as_str() == Some("FAILED")) {
        StatusState::Failure
    } else if values.iter().any(|s| s["state"].as_str() == Some("INPROGRESS")) {
        StatusState::Pending
    } else if !values.is_empty() && values.iter().all(|s| s["state"].as_str() == Some("SUCCESSFUL")) {
        StatusState::Success
    } else {
        StatusState::Unknown
    };
    let contexts = values.iter().map(|s| StatusContext {
        context: s["name"].as_str().unwrap_or("").to_string(),
        state: parse_build_state(s["state"].as_str().unwrap_or("")),
        description: s["description"].as_str().map(|s| s.to_string()),
        target_url: s["url"].as_str().map(|s| s.to_string()),
    }).collect();
    Ok(CommitStatus { state: overall, description: None, contexts })
}

pub fn parse_build_state(s: &str) -> StatusState {
    match s {
        "SUCCESSFUL" => StatusState::Success,
        "FAILED" | "STOPPED" => StatusState::Failure,
        "INPROGRESS" => StatusState::Pending,
        _ => StatusState::Unknown,
    }
}

pub fn parse_pr(pr: &serde_json::Value) -> PR {
    let state = match pr["state"].as_str().unwrap_or("OPEN") {
        "OPEN" => PRState::Open,
        "MERGED" => PRState::Merged,
        _ => PRState::Closed,
    };
    PR {
        id: pr["id"].as_u64().unwrap_or(0).to_string(),
        number: pr["id"].as_u64().unwrap_or(0) as u32,
        title: pr["title"].as_str().unwrap_or("").to_string(),
        description: pr["description"].as_str().map(|s| s.to_string()),
        state,
        author: pr["author"]["display_name"].as_str().unwrap_or("").to_string(),
        head_branch: pr["source"]["branch"]["name"].as_str().unwrap_or("").to_string(),
        base_branch: pr["destination"]["branch"]["name"].as_str().unwrap_or("").to_string(),
        url: pr["links"]["html"]["href"].as_str().unwrap_or("").to_string(),
        created_at: epoch(&pr["created_on"]),
        updated_at: epoch(&pr["updated_on"]),
        draft: pr["draft"].as_bool().unwrap_or(false),
        head_sha: pr["source"]["commit"]["hash"].as_str().map(str::to_string),
        author_login: pr["author"]["nickname"].as_str().or(pr["author"]["username"].as_str()).unwrap_or("").to_string(),
        assignees: Vec::new(),
        reviewers: names(&pr["reviewers"], "nickname"),
        labels: Vec::new(),
        from_fork: !pr["destination"]["repository"].is_null() && pr["source"]["repository"]["full_name"] != pr["destination"]["repository"]["full_name"],
    }
}
