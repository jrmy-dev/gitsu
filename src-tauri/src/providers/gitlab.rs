use crate::providers::types::*;

pub async fn get_user(token: &str) -> Result<ProviderUser, String> {
    let client = super::http_client();
    let resp = client
        .get("https://gitlab.com/api/v4/user")
        .header("PRIVATE-TOKEN", token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GitLab: {}", resp.status()));
    }
    let d: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(ProviderUser {
        id: d["id"].as_u64().unwrap_or(0).to_string(),
        login: d["username"].as_str().unwrap_or("").to_string(),
        name: d["name"].as_str().map(|s| s.to_string()),
        avatar_url: d["avatar_url"].as_str().map(|s| s.to_string()),
        provider: ProviderType::GitLab,
    })
}

pub async fn list_prs(token: &str, owner: &str, repo: &str) -> Result<Vec<PR>, String> {
    // The project is addressed by its full path as a single escaped segment ("group%2Fsub%2Frepo").
    let encoded = super::path_segment(&format!("{}/{}", owner, repo))?;
    let url = format!(
        "https://gitlab.com/api/v4/projects/{}/merge_requests?state=opened&per_page=50",
        encoded
    );
    let client = super::http_client();
    let resp = client
        .get(&url)
        .header("PRIVATE-TOKEN", token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GitLab: {}", resp.status()));
    }
    let data: Vec<serde_json::Value> = resp.json().await.map_err(|e| e.to_string())?;
    Ok(data.iter().map(parse_mr).collect())
}

pub async fn create_pr(token: &str, owner: &str, repo: &str, data: &CreatePRData) -> Result<PR, String> {
    // The project is addressed by its full path as a single escaped segment ("group%2Fsub%2Frepo").
    let encoded = super::path_segment(&format!("{}/{}", owner, repo))?;
    let url = format!("https://gitlab.com/api/v4/projects/{}/merge_requests", encoded);
    let body = serde_json::json!({
        "title": data.title,
        "description": data.description,
        "source_branch": data.head,
        "target_branch": data.base,
    });
    let client = super::http_client();
    let resp = client
        .post(&url)
        .header("PRIVATE-TOKEN", token)
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GitLab: {}", resp.status()));
    }
    let mr: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(parse_mr(&mr))
}

pub async fn get_commit_status(token: &str, owner: &str, repo: &str, sha: &str) -> Result<CommitStatus, String> {
    // The project is addressed by its full path as a single escaped segment ("group%2Fsub%2Frepo").
    let encoded = super::path_segment(&format!("{}/{}", owner, repo))?;
    let url = format!(
        "https://gitlab.com/api/v4/projects/{}/statuses/{}",
        encoded,
        super::path_segment(sha)?
    );
    let client = super::http_client();
    let resp = client
        .get(&url)
        .header("PRIVATE-TOKEN", token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Ok(CommitStatus { state: StatusState::Unknown, description: None, contexts: vec![] });
    }
    let data: Vec<serde_json::Value> = resp.json().await.map_err(|e| e.to_string())?;
    let overall = compute_overall_status(&data.iter().map(|s| s["status"].as_str().unwrap_or("")).collect::<Vec<_>>());
    let contexts = data.iter().map(|s| StatusContext {
        context: s["name"].as_str().unwrap_or("").to_string(),
        state: match s["status"].as_str().unwrap_or("") {
            "success" => StatusState::Success,
            "failed" => StatusState::Failure,
            "running" | "pending" => StatusState::Pending,
            _ => StatusState::Unknown,
        },
        description: s["description"].as_str().map(|s| s.to_string()),
        target_url: s["target_url"].as_str().map(|s| s.to_string()),
    }).collect();
    Ok(CommitStatus { state: overall, description: None, contexts })
}

fn compute_overall_status(statuses: &[&str]) -> StatusState {
    if statuses.contains(&"failed") { StatusState::Failure }
    else if statuses.iter().any(|s| *s == "running" || *s == "pending") { StatusState::Pending }
    else if !statuses.is_empty() && statuses.iter().all(|s| *s == "success") { StatusState::Success }
    else { StatusState::Unknown }
}

fn parse_mr(mr: &serde_json::Value) -> PR {
    let state = match mr["state"].as_str().unwrap_or("opened") {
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
        created_at: 0,
        updated_at: 0,
    }
}
