//! Forking a repository on the hosting service (GitHub, GitLab, Bitbucket), then waiting until
//! the fork exists: the services create it asynchronously.

use super::repos::{authorized, error_message, label, parse_bitbucket_repo, parse_github_repo, parse_gitlab_project, HostedRepo};
use super::ProviderType;
use serde::Serialize;
use serde_json::{json, Value};

const GITHUB: &str = "https://api.github.com";
const GITLAB: &str = "https://gitlab.com/api/v4";
const BITBUCKET: &str = "https://api.bitbucket.org/2.0";

/// `owner/name` (GitLab: `group/sub/name`) split into escaped path segments for GitHub, or one
/// escaped project id for GitLab.
fn repo_path(provider: &ProviderType, full_name: &str) -> Result<String, String> {
    let full_name = full_name.trim().trim_matches('/');
    match provider {
        ProviderType::GitHub | ProviderType::Bitbucket => {
            let (owner, name) = full_name.split_once('/').ok_or_else(|| format!("'{}' is not owner/name", full_name))?;
            if name.contains('/') {
                return Err(format!("'{}' is not owner/name", full_name));
            }
            Ok(format!("{}/{}", super::path_segment(owner)?, super::path_segment(name)?))
        }
        ProviderType::GitLab => {
            if !full_name.contains('/') {
                return Err(format!("'{}' is not group/name", full_name));
            }
            super::path_segment(full_name)
        }
    }
}

/// The request creating a fork of `full_name` in the account of the token (Bitbucket: in
/// `workspace`).
pub fn fork_request(provider: &ProviderType, full_name: &str, workspace: Option<&str>) -> Result<(String, Value), String> {
    let path = repo_path(provider, full_name)?;
    Ok(match provider {
        ProviderType::Bitbucket => {
            let workspace = workspace.map(str::trim).filter(|w| !w.is_empty()).ok_or("Choose a Bitbucket workspace")?;
            let (owner, repo) = full_name.trim().trim_matches('/').split_once('/').unwrap_or(("", ""));
            let req = super::bitbucket::fork_req(owner, repo, workspace)?;
            (format!("{}{}", BITBUCKET, req.path), req.body.unwrap_or_else(|| json!({})))
        }
        ProviderType::GitHub => (format!("{}/repos/{}/forks", GITHUB, path), json!({})),
        _ => (format!("{}/projects/{}/fork", GITLAB, path), json!({})),
    })
}

/// Where to ask whether the fork `full_name` is usable. GitHub returns the repository as soon
/// as the fork is requested, before its Git data is copied: its branches tell when it is.
pub fn fork_status_url(provider: &ProviderType, full_name: &str) -> Result<String, String> {
    let path = repo_path(provider, full_name)?;
    Ok(match provider {
        ProviderType::GitHub => format!("{}/repos/{}/branches?per_page=1", GITHUB, path),
        ProviderType::Bitbucket => format!("{}/repositories/{}", BITBUCKET, path),
        _ => format!("{}/projects/{}", GITLAB, path),
    })
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", content = "message", rename_all = "lowercase")]
pub enum ForkState {
    Pending,
    Ready,
    /// The service gave up copying the repository.
    Failed(String),
}

/// What a status response says about the fork: GitHub lists its branches once the copy is
/// done (an empty list or an error while copying); GitLab reports the copy in `import_status`.
pub fn fork_state(provider: &ProviderType, status: u16, body: &Value) -> ForkState {
    if status != 200 {
        return ForkState::Pending;
    }
    match provider {
        // The repository answers once it exists.
        ProviderType::Bitbucket => ForkState::Ready,
        ProviderType::GitLab => match body["import_status"].as_str() {
            None | Some("none") | Some("finished") => ForkState::Ready,
            Some("failed") => ForkState::Failed(
                body["import_error"].as_str().filter(|e| !e.trim().is_empty()).unwrap_or("GitLab could not copy the repository").to_string(),
            ),
            Some(_) => ForkState::Pending,
        },
        _ => match body.as_array() {
            Some(branches) if !branches.is_empty() => ForkState::Ready,
            _ => ForkState::Pending,
        },
    }
}

pub fn parse_fork(provider: &ProviderType, body: &Value) -> Option<HostedRepo> {
    match provider {
        ProviderType::GitHub => parse_github_repo(body),
        ProviderType::GitLab => parse_gitlab_project(body),
        ProviderType::Bitbucket => parse_bitbucket_repo(body),
    }
}

/// Asks the service to fork `full_name`; the fork may not be ready yet (see `is_ready`).
pub async fn fork(provider: &ProviderType, token: &str, full_name: &str, workspace: Option<&str>) -> Result<HostedRepo, String> {
    let (url, body) = fork_request(provider, full_name, workspace)?;
    let resp = authorized(provider, super::http_client().post(&url), token).json(&body).send().await.map_err(|e| e.to_string())?;
    let status = resp.status();
    let data: Value = resp.json().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("{}: {}", label(provider), error_message(&data).unwrap_or_else(|| status.to_string())));
    }
    parse_fork(provider, &data).ok_or_else(|| format!("{}: unexpected response", label(provider)))
}

pub async fn state(provider: &ProviderType, token: &str, full_name: &str) -> Result<ForkState, String> {
    let url = fork_status_url(provider, full_name)?;
    let resp = authorized(provider, super::http_client().get(&url), token).send().await.map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let data: Value = resp.json().await.unwrap_or_default();
    Ok(fork_state(provider, status, &data))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fork_requests_are_built_per_service() {
        let (url, body) = fork_request(&ProviderType::GitHub, "octo cat/hello.world", None).unwrap();
        assert_eq!(url, "https://api.github.com/repos/octo%20cat/hello.world/forks");
        assert_eq!(body, json!({}));
        let (url, _) = fork_request(&ProviderType::GitLab, "group/sub/app", None).unwrap();
        assert_eq!(url, "https://gitlab.com/api/v4/projects/group%2Fsub%2Fapp/fork");
        assert!(fork_request(&ProviderType::GitHub, "a/b/c", None).is_err());
        assert!(fork_request(&ProviderType::GitHub, "../x", None).is_err());
        assert!(fork_request(&ProviderType::GitLab, "single", None).is_err());
        assert!(fork_request(&ProviderType::Bitbucket, "a/b", None).is_err(), "a workspace is required");
        let (url, body) = fork_request(&ProviderType::Bitbucket, "team/api", Some("jane")).unwrap();
        assert_eq!(url, "https://api.bitbucket.org/2.0/repositories/team/api/forks");
        assert_eq!(body, json!({ "workspace": { "slug": "jane" } }));
        assert_eq!(fork_status_url(&ProviderType::Bitbucket, "jane/api").unwrap(), "https://api.bitbucket.org/2.0/repositories/jane/api");
        assert_eq!(fork_state(&ProviderType::Bitbucket, 200, &json!({})), ForkState::Ready);
        assert_eq!(fork_state(&ProviderType::Bitbucket, 404, &json!({})), ForkState::Pending);
        let bb = json!({ "full_name": "jane/api", "is_private": true, "links": { "html": { "href": "https://bitbucket.org/jane/api" },
            "clone": [{ "name": "https", "href": "https://jane@bitbucket.org/jane/api.git" }, { "name": "ssh", "href": "git@bitbucket.org:jane/api.git" }] } });
        assert_eq!(parse_fork(&ProviderType::Bitbucket, &bb).unwrap().full_name, "jane/api");
        assert_eq!(fork_status_url(&ProviderType::GitHub, "me/hello").unwrap(), "https://api.github.com/repos/me/hello/branches?per_page=1");
        assert_eq!(fork_status_url(&ProviderType::GitLab, "me/app").unwrap(), "https://gitlab.com/api/v4/projects/me%2Fapp");
    }

    #[test]
    fn fork_responses_and_readiness() {
        let gh = json!({ "full_name": "me/hello", "private": false, "clone_url": "https://github.com/me/hello.git",
            "ssh_url": "git@github.com:me/hello.git", "html_url": "https://github.com/me/hello" });
        let fork = parse_fork(&ProviderType::GitHub, &gh).unwrap();
        assert_eq!((fork.full_name.as_str(), fork.ssh_url.as_str()), ("me/hello", "git@github.com:me/hello.git"));
        // The repository answers at once; its branches appear once the copy is done.
        assert_eq!(fork_state(&ProviderType::GitHub, 200, &gh), ForkState::Pending);
        assert_eq!(fork_state(&ProviderType::GitHub, 200, &json!([])), ForkState::Pending);
        assert_eq!(fork_state(&ProviderType::GitHub, 409, &json!({ "message": "Git Repository is empty." })), ForkState::Pending);
        assert_eq!(fork_state(&ProviderType::GitHub, 200, &json!([{ "name": "main" }])), ForkState::Ready);
        assert_eq!(fork_state(&ProviderType::GitHub, 404, &json!({ "message": "Not Found" })), ForkState::Pending);

        let gl = json!({ "path_with_namespace": "me/app", "visibility": "public", "http_url_to_repo": "https://gitlab.com/me/app.git",
            "ssh_url_to_repo": "git@gitlab.com:me/app.git", "web_url": "https://gitlab.com/me/app", "import_status": "scheduled" });
        assert_eq!(parse_fork(&ProviderType::GitLab, &gl).unwrap().https_url, "https://gitlab.com/me/app.git");
        assert_eq!(fork_state(&ProviderType::GitLab, 200, &gl), ForkState::Pending, "still copying");
        assert_eq!(fork_state(&ProviderType::GitLab, 200, &json!({ "import_status": "finished" })), ForkState::Ready);
        assert_eq!(fork_state(&ProviderType::GitLab, 200, &json!({ "import_status": "none" })), ForkState::Ready);
        assert_eq!(
            fork_state(&ProviderType::GitLab, 200, &json!({ "import_status": "failed", "import_error": "Timeout" })),
            ForkState::Failed("Timeout".into())
        );
        assert!(matches!(fork_state(&ProviderType::GitLab, 200, &json!({ "import_status": "failed" })), ForkState::Failed(_)));
        assert_eq!(serde_json::to_value(ForkState::Failed("x".into())).unwrap(), json!({ "state": "failed", "message": "x" }));
        assert_eq!(serde_json::to_value(ForkState::Ready).unwrap(), json!({ "state": "ready" }));
    }
}
