//! Repositories of the connected accounts: list them (clone dialog) and create one (new
//! repository dialog), on public services and self-hosted instances.

use super::api::{has_next, Api, Method, Req};
use super::ProviderType;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A repository on a hosting service, with both clone URLs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HostedRepo {
    /// `owner/name` (`group/sub/name` on GitLab, `workspace/slug` on Bitbucket).
    pub full_name: String,
    pub description: Option<String>,
    pub private: bool,
    pub https_url: String,
    pub ssh_url: String,
    pub web_url: String,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RepoPage {
    pub repos: Vec<HostedRepo>,
    pub has_more: bool,
}

pub const PER_PAGE: u32 = 100;

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::to_string).filter(|s| !s.is_empty())
}

pub(crate) fn parse_github_repo(v: &Value) -> Option<HostedRepo> {
    Some(HostedRepo {
        full_name: text(&v["full_name"])?,
        description: text(&v["description"]),
        private: v["private"].as_bool().unwrap_or(false),
        https_url: text(&v["clone_url"])?,
        ssh_url: text(&v["ssh_url"]).unwrap_or_default(),
        web_url: text(&v["html_url"]).unwrap_or_default(),
        updated_at: text(&v["pushed_at"]).or_else(|| text(&v["updated_at"])),
    })
}

pub(crate) fn parse_gitlab_project(v: &Value) -> Option<HostedRepo> {
    Some(HostedRepo {
        full_name: text(&v["path_with_namespace"])?,
        description: text(&v["description"]),
        private: v["visibility"].as_str().is_some_and(|s| s != "public"),
        https_url: text(&v["http_url_to_repo"])?,
        ssh_url: text(&v["ssh_url_to_repo"]).unwrap_or_default(),
        web_url: text(&v["web_url"]).unwrap_or_default(),
        updated_at: text(&v["last_activity_at"]),
    })
}

pub(crate) fn parse_bitbucket_repo(v: &Value) -> Option<HostedRepo> {
    let clone = v["links"]["clone"].as_array();
    let link = |name: &str| clone.and_then(|l| l.iter().find(|c| c["name"] == name)).and_then(|c| text(&c["href"]));
    Some(HostedRepo {
        full_name: text(&v["full_name"])?,
        description: text(&v["description"]),
        private: v["is_private"].as_bool().unwrap_or(false),
        https_url: link("https")?,
        ssh_url: link("ssh").unwrap_or_default(),
        web_url: text(&v["links"]["html"]["href"]).unwrap_or_default(),
        updated_at: text(&v["updated_on"]),
    })
}

/// One page of a list response; entries that cannot be parsed are skipped.
pub(crate) fn parse_page(provider: &ProviderType, body: &Value) -> Vec<HostedRepo> {
    let items = match provider {
        ProviderType::Bitbucket => body["values"].as_array(),
        _ => body.as_array(),
    };
    let parse = match provider {
        ProviderType::GitHub => parse_github_repo,
        ProviderType::GitLab => parse_gitlab_project,
        ProviderType::Bitbucket => parse_bitbucket_repo,
    };
    items.map(|a| a.iter().filter_map(parse).collect()).unwrap_or_default()
}

fn list_path(provider: &ProviderType, page: u32) -> String {
    match provider {
        ProviderType::GitHub => format!(
            "/user/repos?per_page={}&page={}&sort=pushed&affiliation=owner,collaborator,organization_member",
            PER_PAGE, page
        ),
        ProviderType::GitLab => format!(
            "/projects?membership=true&simple=true&order_by=last_activity_at&per_page={}&page={}",
            PER_PAGE, page
        ),
        ProviderType::Bitbucket => format!("/repositories?role=member&sort=-updated_on&pagelen={}&page={}", PER_PAGE, page),
    }
}

pub(crate) fn authorized(provider: &ProviderType, req: reqwest::RequestBuilder, token: &str) -> reqwest::RequestBuilder {
    match provider {
        ProviderType::GitHub => req
            .header("Authorization", format!("Bearer {}", token))
            .header("User-Agent", "gitsu/0.1")
            .header("Accept", "application/vnd.github+json"),
        ProviderType::GitLab => req.header("PRIVATE-TOKEN", token),
        ProviderType::Bitbucket => super::api::authorize(provider, req, token),
    }
}

pub(crate) fn label(provider: &ProviderType) -> &'static str {
    match provider {
        ProviderType::GitHub => "GitHub",
        ProviderType::GitLab => "GitLab",
        ProviderType::Bitbucket => "Bitbucket",
    }
}

/// Page `page` (1-based) of the repositories the account can access, most recent first.
pub async fn list(api: &Api, page: u32) -> Result<RepoPage, String> {
    let page = page.clamp(1, 1000);
    let provider = &api.account.provider;
    let resp = api.send_full(&Req::get(list_path(provider, page))).await?;
    Ok(RepoPage {
        repos: parse_page(provider, &resp.body),
        has_more: has_next(provider, resp.link.as_deref(), resp.next_page.as_deref(), &resp.body),
    })
}

/// Repository names both services accept as is.
pub fn validate_repo_name(name: &str) -> Result<(), String> {
    let ok = !name.is_empty()
        && name.len() <= 100
        && name != "."
        && name != ".."
        && !name.starts_with('-')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
    if ok {
        Ok(())
    } else {
        Err(format!("'{}' is not a valid repository name: use letters, digits, '.', '_' and '-'", name))
    }
}

/// Creates a repository owned by the account (empty: Gitsu pushes the local history). Bitbucket
/// repositories live in a `workspace`.
pub async fn create(api: &Api, name: &str, description: Option<&str>, private: bool, workspace: Option<&str>) -> Result<HostedRepo, String> {
    validate_repo_name(name)?;
    let description = description.map(str::trim).filter(|d| !d.is_empty());
    let provider = &api.account.provider;
    let req = match provider {
        ProviderType::GitHub => Req::with(
            Method::Post,
            "/user/repos",
            serde_json::json!({ "name": name, "description": description, "private": private, "auto_init": false }),
        ),
        ProviderType::GitLab => Req::with(
            Method::Post,
            "/projects",
            serde_json::json!({ "name": name, "path": name, "description": description, "visibility": if private { "private" } else { "public" } }),
        ),
        ProviderType::Bitbucket => {
            let workspace = workspace.map(str::trim).filter(|w| !w.is_empty()).ok_or("Choose a Bitbucket workspace")?;
            super::bitbucket::create_repo_req(workspace, name, description, private)?
        }
    };
    let data = api.send(&req).await?;
    let parsed = match provider {
        ProviderType::GitHub => parse_github_repo(&data),
        ProviderType::GitLab => parse_gitlab_project(&data),
        ProviderType::Bitbucket => parse_bitbucket_repo(&data),
    };
    parsed.ok_or_else(|| format!("{}: unexpected response", api.account.label()))
}

/// The service's explanation (`message` / `errors` on GitHub, `message` on GitLab).
pub(crate) fn error_message(data: &Value) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    match &data["message"] {
        Value::String(s) => parts.push(s.clone()),
        // GitLab: {"message": {"name": ["has already been taken"]}}
        Value::Object(map) => {
            for (field, errs) in map {
                let list: Vec<&str> = errs.as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
                parts.push(format!("{} {}", field, list.join(", ")));
            }
        }
        _ => {}
    }
    if let Some(errors) = data["errors"].as_array() {
        parts.extend(errors.iter().filter_map(|e| e["message"].as_str().map(str::to_string)));
    }
    (!parts.is_empty()).then(|| parts.join(": "))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::api::error_message;

    #[test]
    fn github_page_and_link_header() {
        let body = serde_json::json!([
            {"full_name": "jrmy-dev/gitsu", "description": "Git client", "private": false,
             "clone_url": "https://github.com/jrmy-dev/gitsu.git", "ssh_url": "git@github.com:jrmy-dev/gitsu.git",
             "html_url": "https://github.com/jrmy-dev/gitsu", "pushed_at": "2026-10-01T10:00:00Z"},
            {"full_name": "broken"}
        ]);
        let repos = parse_page(&ProviderType::GitHub, &body);
        assert_eq!(repos.len(), 1);
        assert_eq!(repos[0].ssh_url, "git@github.com:jrmy-dev/gitsu.git");
        assert_eq!(repos[0].updated_at.as_deref(), Some("2026-10-01T10:00:00Z"));
        let link = r#"<https://api.github.com/user/repos?page=2>; rel="next", <https://api.github.com/user/repos?page=5>; rel="last""#;
        assert!(has_next(&ProviderType::GitHub, Some(link), None, &body));
        assert!(!has_next(&ProviderType::GitHub, Some(r#"<https://x?page=1>; rel="prev""#), None, &body));
        assert!(!has_next(&ProviderType::GitHub, None, None, &body));
    }

    #[test]
    fn gitlab_page_and_next_page_header() {
        let body = serde_json::json!([
            {"path_with_namespace": "group/sub/app", "description": null, "visibility": "internal",
             "http_url_to_repo": "https://gitlab.com/group/sub/app.git", "ssh_url_to_repo": "git@gitlab.com:group/sub/app.git",
             "web_url": "https://gitlab.com/group/sub/app", "last_activity_at": "2026-09-01T00:00:00Z"}
        ]);
        let repos = parse_page(&ProviderType::GitLab, &body);
        assert_eq!(repos[0].full_name, "group/sub/app");
        assert!(repos[0].private, "internal projects are not public");
        assert!(repos[0].description.is_none());
        assert!(has_next(&ProviderType::GitLab, None, Some("3"), &body));
        assert!(!has_next(&ProviderType::GitLab, None, Some(""), &body));
    }

    #[test]
    fn bitbucket_page_and_next_field() {
        let body = serde_json::json!({
            "values": [{
                "full_name": "team/api", "description": "", "is_private": true, "updated_on": "2026-08-01",
                "links": {
                    "clone": [{"name": "https", "href": "https://me@bitbucket.org/team/api.git"}, {"name": "ssh", "href": "git@bitbucket.org:team/api.git"}],
                    "html": {"href": "https://bitbucket.org/team/api"}
                }
            }],
            "next": "https://api.bitbucket.org/2.0/repositories?page=2"
        });
        let repos = parse_page(&ProviderType::Bitbucket, &body);
        assert_eq!(repos[0].https_url, "https://me@bitbucket.org/team/api.git");
        assert_eq!(repos[0].ssh_url, "git@bitbucket.org:team/api.git");
        assert!(repos[0].private && repos[0].description.is_none());
        assert!(has_next(&ProviderType::Bitbucket, None, None, &body));
        assert!(!has_next(&ProviderType::Bitbucket, None, None, &serde_json::json!({"values": []})));
    }

    #[test]
    fn repo_names_and_error_messages() {
        assert!(validate_repo_name("my-repo_2.0").is_ok());
        for bad in ["", "a b", "../x", "-x", "a/b", ".", "é"] {
            assert!(validate_repo_name(bad).is_err(), "{bad}");
        }
        let gh = serde_json::json!({"message": "Repository creation failed.", "errors": [{"message": "name already exists on this account"}]});
        assert_eq!(error_message(&gh).unwrap(), "Repository creation failed.: name already exists on this account");
        let gl = serde_json::json!({"message": {"name": ["has already been taken"]}});
        assert_eq!(error_message(&gl).unwrap(), "name has already been taken");
        assert!(error_message(&serde_json::json!({})).is_none());
    }
}
