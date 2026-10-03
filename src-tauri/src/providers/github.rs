use crate::providers::types::*;

pub async fn get_user(token: &str) -> Result<ProviderUser, String> {
    let client = super::http_client();
    let resp = client
        .get("https://api.github.com/user")
        .header("Authorization", format!("Bearer {}", token))
        .header("User-Agent", "gitsu/0.1")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GitHub: {}", resp.status()));
    }
    let d: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(ProviderUser {
        id: d["id"].as_u64().unwrap_or(0).to_string(),
        login: d["login"].as_str().unwrap_or("").to_string(),
        name: d["name"].as_str().map(|s| s.to_string()),
        avatar_url: d["avatar_url"].as_str().map(|s| s.to_string()),
        provider: ProviderType::GitHub,
    })
}

pub async fn list_prs(token: &str, owner: &str, repo: &str) -> Result<Vec<PR>, String> {
    let (owner, repo) = (super::path_segment(owner)?, super::path_segment(repo)?);
    let client = super::http_client();
    let url = format!(
        "https://api.github.com/repos/{}/{}/pulls?state=open&per_page=50",
        owner, repo
    );
    let resp = client
        .get(&url)
        .header("Authorization", format!("Bearer {}", token))
        .header("User-Agent", "gitsu/0.1")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GitHub: {}", resp.status()));
    }
    let data: Vec<serde_json::Value> = resp.json().await.map_err(|e| e.to_string())?;
    Ok(data.iter().map(parse_pr).collect())
}

pub async fn create_pr(token: &str, owner: &str, repo: &str, data: &CreatePRData) -> Result<PR, String> {
    let (owner, repo) = (super::path_segment(owner)?, super::path_segment(repo)?);
    let client = super::http_client();
    let url = format!("https://api.github.com/repos/{}/{}/pulls", owner, repo);
    let body = serde_json::json!({
        "title": data.title,
        "body": data.description,
        "head": data.head,
        "base": data.base,
    });
    let resp = client
        .post(&url)
        .header("Authorization", format!("Bearer {}", token))
        .header("User-Agent", "gitsu/0.1")
        .header("Accept", "application/vnd.github+json")
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        let err: serde_json::Value = resp.json().await.unwrap_or_default();
        return Err(err["message"].as_str().unwrap_or("GitHub error").to_string());
    }
    let pr: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(parse_pr(&pr))
}

pub async fn get_commit_status(token: &str, owner: &str, repo: &str, sha: &str) -> Result<CommitStatus, String> {
    let (owner, repo) = (super::path_segment(owner)?, super::path_segment(repo)?);
    let sha = super::path_segment(sha)?;
    let client = super::http_client();
    let url = format!(
        "https://api.github.com/repos/{}/{}/commits/{}/status",
        owner, repo, sha
    );
    let resp = client
        .get(&url)
        .header("Authorization", format!("Bearer {}", token))
        .header("User-Agent", "gitsu/0.1")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Ok(CommitStatus { state: StatusState::Unknown, description: None, contexts: vec![] });
    }
    let d: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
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

fn parse_gh_state(s: &str) -> StatusState {
    match s {
        "success" => StatusState::Success,
        "failure" | "error" => StatusState::Failure,
        "pending" => StatusState::Pending,
        _ => StatusState::Unknown,
    }
}

fn parse_pr(pr: &serde_json::Value) -> PR {
    let is_draft = pr["draft"].as_bool().unwrap_or(false);
    let state = if is_draft {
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
        created_at: 0,
        updated_at: 0,
    }
}
