use crate::providers::types::*;

pub async fn get_user(token: &str) -> Result<ProviderUser, String> {
    let client = super::http_client();
    let resp = client
        .get("https://api.bitbucket.org/2.0/user")
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Bitbucket: {}", resp.status()));
    }
    let d: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(ProviderUser {
        id: d["account_id"].as_str().unwrap_or("").to_string(),
        login: d["username"].as_str().or(d["nickname"].as_str()).unwrap_or("").to_string(),
        name: d["display_name"].as_str().map(|s| s.to_string()),
        avatar_url: d["links"]["avatar"]["href"].as_str().map(|s| s.to_string()),
        provider: ProviderType::Bitbucket,
    })
}

pub async fn list_prs(token: &str, owner: &str, repo: &str) -> Result<Vec<PR>, String> {
    let (owner, repo) = (super::path_segment(owner)?, super::path_segment(repo)?);
    let url = format!(
        "https://api.bitbucket.org/2.0/repositories/{}/{}/pullrequests?state=OPEN",
        owner, repo
    );
    let client = super::http_client();
    let resp = client
        .get(&url)
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Bitbucket: {}", resp.status()));
    }
    let d: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let values = d["values"].as_array().cloned().unwrap_or_default();
    Ok(values.iter().map(parse_pr).collect())
}

pub async fn create_pr(token: &str, owner: &str, repo: &str, data: &CreatePRData) -> Result<PR, String> {
    let (owner, repo) = (super::path_segment(owner)?, super::path_segment(repo)?);
    let url = format!(
        "https://api.bitbucket.org/2.0/repositories/{}/{}/pullrequests",
        owner, repo
    );
    let body = serde_json::json!({
        "title": data.title,
        "description": data.description,
        "source": { "branch": { "name": data.head } },
        "destination": { "branch": { "name": data.base } },
    });
    let client = super::http_client();
    let resp = client
        .post(&url)
        .header("Authorization", format!("Bearer {}", token))
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Bitbucket: {}", resp.status()));
    }
    let pr: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(parse_pr(&pr))
}

pub async fn get_commit_status(token: &str, owner: &str, repo: &str, sha: &str) -> Result<CommitStatus, String> {
    let (owner, repo) = (super::path_segment(owner)?, super::path_segment(repo)?);
    let sha = super::path_segment(sha)?;
    let url = format!(
        "https://api.bitbucket.org/2.0/repositories/{}/{}/commit/{}/statuses",
        owner, repo, sha
    );
    let client = super::http_client();
    let resp = client
        .get(&url)
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Ok(CommitStatus { state: StatusState::Unknown, description: None, contexts: vec![] });
    }
    let d: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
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
        state: match s["state"].as_str().unwrap_or("") {
            "SUCCESSFUL" => StatusState::Success,
            "FAILED" => StatusState::Failure,
            "INPROGRESS" => StatusState::Pending,
            _ => StatusState::Unknown,
        },
        description: s["description"].as_str().map(|s| s.to_string()),
        target_url: s["url"].as_str().map(|s| s.to_string()),
    }).collect();
    Ok(CommitStatus { state: overall, description: None, contexts })
}

fn parse_pr(pr: &serde_json::Value) -> PR {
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
        created_at: 0,
        updated_at: 0,
    }
}
