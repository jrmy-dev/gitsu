use crate::providers::api::{Api, Req};
use crate::providers::types::*;

pub async fn get_user(api: &Api) -> Result<ProviderUser, String> {
    Ok(parse_user(&api.send(&Req::get("/user")).await?))
}

/// A Bitbucket workspace the account can access.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Workspace {
    pub slug: String,
    pub name: String,
    /// The account administers it (and so can create repositories in it).
    pub administrator: bool,
}

pub fn workspaces_req() -> Req {
    Req::get("/user/workspaces?pagelen=100")
}

/// `GET /user/workspaces` values: `{ "administrator": true, "workspace": { "slug", "name" } }`.
pub fn parse_workspaces(items: &[serde_json::Value]) -> Vec<Workspace> {
    items
        .iter()
        .filter_map(|v| {
            let slug = v["workspace"]["slug"].as_str().filter(|s| !s.is_empty())?.to_string();
            let name = v["workspace"]["name"].as_str().filter(|s| !s.is_empty()).unwrap_or(&slug).to_string();
            Some(Workspace { slug, name, administrator: v["administrator"].as_bool().unwrap_or(false) })
        })
        .collect()
}

pub async fn list_workspaces(api: &Api) -> Result<Vec<Workspace>, String> {
    let paged = api.send_paged(&workspaces_req(), 5).await?;
    Ok(parse_workspaces(&paged.items))
}

/// Create `name` in `workspace`: Bitbucket addresses a repository by its lower-case slug.
pub fn create_repo_req(workspace: &str, name: &str, description: Option<&str>, private: bool) -> Result<Req, String> {
    let path = repo_path(workspace, &name.to_lowercase())?;
    Ok(Req::with(
        crate::providers::api::Method::Post,
        path,
        serde_json::json!({ "scm": "git", "name": name, "is_private": private, "description": description.unwrap_or("") }),
    ))
}

/// Fork `owner/repo` into `workspace`. Forking into the workspace the repository already lives
/// in needs a new name.
pub fn fork_req(owner: &str, repo: &str, workspace: &str) -> Result<Req, String> {
    let mut body = serde_json::json!({ "workspace": { "slug": workspace } });
    if workspace.eq_ignore_ascii_case(owner) {
        body["name"] = serde_json::Value::String(format!("{}-fork", repo));
    }
    Ok(Req::with(crate::providers::api::Method::Post, format!("{}/forks", repo_path(owner, repo)?), body))
}

/// What `GET /user` said about a credential.
#[derive(Debug, Clone)]
pub enum Verified {
    User(ProviderUser),
    /// 403: the credential is accepted but may not read the profile (an access token limited to
    /// one repository, or an API token without `read:user:bitbucket`).
    NoProfilePermission,
}

/// The placeholder shown for an access token that cannot read the profile.
pub fn access_token_user() -> ProviderUser {
    ProviderUser { id: String::new(), login: "access token".into(), name: None, avatar_url: None, provider: ProviderType::Bitbucket }
}

pub fn parse_user(d: &serde_json::Value) -> ProviderUser {
    ProviderUser {
        id: d["account_id"].as_str().unwrap_or("").to_string(),
        login: d["username"].as_str().or(d["nickname"].as_str()).unwrap_or("").to_string(),
        name: d["display_name"].as_str().map(|s| s.to_string()),
        avatar_url: d["links"]["avatar"]["href"].as_str().map(|s| s.to_string()),
        provider: ProviderType::Bitbucket,
    }
}

/// Reads a `GET /user` answer by its HTTP status: 200 is the user, 403 a valid credential without
/// permission, 401 a rejected one (with what to check), anything else the service's message.
pub fn interpret_user_response(status: u16, body: &serde_json::Value, with_email: bool) -> Result<Verified, String> {
    match status {
        200 => Ok(Verified::User(parse_user(body))),
        403 => Ok(Verified::NoProfilePermission),
        401 => Err(if with_email {
            "Bitbucket rejected the credentials (401). Check the Atlassian account e-mail and the API token (app passwords no longer work).".into()
        } else {
            "Bitbucket rejected the token (401). Check that the access token is correct and has not expired.".into()
        }),
        other => Err(format!(
            "Bitbucket: {}",
            crate::providers::api::error_message(body).unwrap_or_else(|| format!("HTTP {}", other))
        )),
    }
}

/// Asks Bitbucket who the stored secret belongs to.
pub async fn verify(secret: &str) -> Result<Verified, String> {
    let url = format!("{}/user", crate::providers::hosts::api_base(&ProviderType::Bitbucket, None));
    let resp = crate::providers::api::authorize(&ProviderType::Bitbucket, super::http_client().get(url), secret)
        .send()
        .await
        .map_err(|e| format!("Bitbucket: {}", e))?;
    let status = resp.status().as_u16();
    let body: serde_json::Value = resp.json().await.unwrap_or_default();
    interpret_user_response(status, &body, super::split_bitbucket_secret(secret).0.is_some())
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
    let draft = pr["draft"].as_bool().unwrap_or(false);
    // A Bitbucket draft is an OPEN pull request with the draft flag.
    let state = match pr["state"].as_str().unwrap_or("OPEN") {
        "OPEN" if draft => PRState::Draft,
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
        draft,
        head_sha: pr["source"]["commit"]["hash"].as_str().map(str::to_string),
        author_login: pr["author"]["nickname"].as_str().or(pr["author"]["username"].as_str()).unwrap_or("").to_string(),
        assignees: Vec::new(),
        reviewers: names(&pr["reviewers"], "nickname"),
        labels: Vec::new(),
        from_fork: !pr["destination"]["repository"].is_null() && pr["source"]["repository"]["full_name"] != pr["destination"]["repository"]["full_name"],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::api::authorize;

    fn header(token: &str) -> String {
        let req = authorize(&ProviderType::Bitbucket, reqwest::Client::new().get("https://api.bitbucket.org/2.0/user"), token).build().unwrap();
        req.headers().get("authorization").unwrap().to_str().unwrap().to_string()
    }

    #[test]
    fn workspaces_are_parsed_from_the_user_listing() {
        let body = serde_json::json!({"values": [
            {"type": "workspace_access", "administrator": true, "workspace": {"slug": "acme", "name": "Acme Inc", "uuid": "{1}"}},
            {"type": "workspace_access", "administrator": false, "workspace": {"slug": "jane", "name": ""}},
            {"type": "workspace_access", "workspace": {}}
        ]});
        let list = parse_workspaces(body["values"].as_array().unwrap());
        assert_eq!(
            list,
            vec![
                Workspace { slug: "acme".into(), name: "Acme Inc".into(), administrator: true },
                Workspace { slug: "jane".into(), name: "jane".into(), administrator: false },
            ]
        );
        assert_eq!(workspaces_req().path, "/user/workspaces?pagelen=100");
    }

    #[test]
    fn repository_creation_and_fork_requests() {
        let req = create_repo_req("acme", "My-Repo", Some("A tool"), true).unwrap();
        assert_eq!(req.path, "/repositories/acme/my-repo");
        assert_eq!(req.body.unwrap(), serde_json::json!({"scm": "git", "name": "My-Repo", "is_private": true, "description": "A tool"}));
        assert!(create_repo_req("../x", "r", None, false).is_err());

        let other = fork_req("team", "api", "jane").unwrap();
        assert_eq!(other.path, "/repositories/team/api/forks");
        assert_eq!(other.body.unwrap(), serde_json::json!({"workspace": {"slug": "jane"}}));
        let same = fork_req("team", "api", "Team").unwrap();
        assert_eq!(same.body.unwrap(), serde_json::json!({"workspace": {"slug": "Team"}, "name": "api-fork"}));
    }

    #[test]
    fn access_tokens_use_bearer() {
        assert_eq!(header("abc123"), "Bearer abc123");
    }

    #[test]
    fn api_tokens_with_email_use_basic() {
        let secret = bitbucket_secret(Some("me@example.com"), "ATATT3x=9");
        assert_eq!(header(&secret), "Basic bWVAZXhhbXBsZS5jb206QVRBVFQzeD05");
    }

    #[test]
    fn user_answers_are_read_by_status() {
        let user = serde_json::json!({"account_id": "1", "nickname": "jane", "display_name": "Jane"});
        assert!(matches!(interpret_user_response(200, &user, true), Ok(Verified::User(u)) if u.login == "jane"));
        assert!(matches!(interpret_user_response(403, &serde_json::json!({}), false), Ok(Verified::NoProfilePermission)));
        assert!(interpret_user_response(401, &serde_json::json!({}), true).unwrap_err().contains("e-mail"));
        assert!(interpret_user_response(401, &serde_json::json!({}), false).unwrap_err().contains("expired"));
        let other = interpret_user_response(500, &serde_json::json!({"error": {"message": "boom"}}), true).unwrap_err();
        assert!(other.contains("boom"), "{other}");
        assert_eq!(access_token_user().login, "access token");
    }
}
