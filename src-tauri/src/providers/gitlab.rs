use crate::providers::api::{Api, Req};
use crate::providers::types::*;

pub async fn get_user(api: &Api) -> Result<ProviderUser, String> {
    let d = api.send(&Req::get("/user")).await?;
    Ok(ProviderUser {
        id: d["id"].as_u64().unwrap_or(0).to_string(),
        login: d["username"].as_str().unwrap_or("").to_string(),
        name: d["name"].as_str().map(|s| s.to_string()),
        avatar_url: d["avatar_url"].as_str().map(|s| s.to_string()),
        provider: ProviderType::GitLab,
    })
}

/// The project is addressed by its full path as a single escaped segment ("group%2Fsub%2Frepo").
pub fn project_path(owner: &str, repo: &str) -> Result<String, String> {
    Ok(format!("/projects/{}", super::path_segment(&format!("{}/{}", owner, repo))?))
}

/// CI of a commit; an unreachable or refusing service reads as no checks.
pub async fn get_commit_status(api: &Api, owner: &str, repo: &str, sha: &str) -> Result<CommitStatus, String> {
    Ok(commit_status(api, owner, repo, sha)
        .await
        .unwrap_or(CommitStatus { state: StatusState::Unknown, description: None, contexts: vec![] }))
}

/// CI of a commit, failing when the service does not answer (rate limit, permissions).
pub async fn commit_status(api: &Api, owner: &str, repo: &str, sha: &str) -> Result<CommitStatus, String> {
    let path = format!("{}/repository/commits/{}/statuses", project_path(owner, repo)?, super::path_segment(sha)?);
    let body = api.send(&Req::get(path)).await?;
    let data = body.as_array().cloned().unwrap_or_default();
    let overall = compute_overall_status(&data.iter().map(|s| s["status"].as_str().unwrap_or("")).collect::<Vec<_>>());
    let contexts = data.iter().map(|s| StatusContext {
        context: s["name"].as_str().unwrap_or("").to_string(),
        state: parse_job_state(s["status"].as_str().unwrap_or("")),
        description: s["description"].as_str().map(|s| s.to_string()),
        target_url: s["target_url"].as_str().map(|s| s.to_string()),
    }).collect();
    Ok(CommitStatus { state: overall, description: None, contexts })
}

pub fn parse_job_state(s: &str) -> StatusState {
    match s {
        "success" => StatusState::Success,
        "failed" | "canceled" => StatusState::Failure,
        "running" | "pending" | "created" | "waiting_for_resource" | "preparing" | "scheduled" => StatusState::Pending,
        _ => StatusState::Unknown,
    }
}

pub fn compute_overall_status(statuses: &[&str]) -> StatusState {
    if statuses.contains(&"failed") { StatusState::Failure }
    else if statuses.iter().any(|s| *s == "running" || *s == "pending") { StatusState::Pending }
    else if !statuses.is_empty() && statuses.iter().all(|s| *s == "success") { StatusState::Success }
    else { StatusState::Unknown }
}

pub fn parse_mr(mr: &serde_json::Value) -> PR {
    let draft = mr["draft"].as_bool().or(mr["work_in_progress"].as_bool()).unwrap_or(false);
    let state = match mr["state"].as_str().unwrap_or("opened") {
        "opened" if draft => PRState::Draft,
        "opened" => PRState::Open,
        "merged" => PRState::Merged,
        _ => PRState::Closed,
    };
    PR {
        id: mr["id"].as_u64().unwrap_or(0).to_string(),
        number: mr["iid"].as_u64().unwrap_or(0) as u32,
        title: mr["title"].as_str().unwrap_or("").to_string(),
        description: mr["description"].as_str().map(|s| s.to_string()),
        state,
        author: mr["author"]["username"].as_str().unwrap_or("").to_string(),
        head_branch: mr["source_branch"].as_str().unwrap_or("").to_string(),
        base_branch: mr["target_branch"].as_str().unwrap_or("").to_string(),
        url: mr["web_url"].as_str().unwrap_or("").to_string(),
        created_at: epoch(&mr["created_at"]),
        updated_at: epoch(&mr["updated_at"]),
        draft,
        head_sha: mr["sha"].as_str().map(str::to_string),
        author_login: mr["author"]["username"].as_str().unwrap_or("").to_string(),
        assignees: names(&mr["assignees"], "username"),
        reviewers: names(&mr["reviewers"], "username"),
        labels: mr["labels"].as_array().map(|a| a.iter().filter_map(|l| l.as_str().or(l["name"].as_str()).map(str::to_string)).collect()).unwrap_or_default(),
        from_fork: !mr["source_project_id"].is_null() && mr["source_project_id"] != mr["target_project_id"],
    }
}
