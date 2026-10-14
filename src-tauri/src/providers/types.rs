use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum ProviderType {
    GitHub,
    GitLab,
    Bitbucket,
}

impl ProviderType {
    pub fn keyring_service(&self) -> &str {
        match self {
            ProviderType::GitHub => "gitsu-github",
            ProviderType::GitLab => "gitsu-gitlab",
            ProviderType::Bitbucket => "gitsu-bitbucket",
        }
    }

    pub fn settings_page_url(&self) -> &str {
        match self {
            ProviderType::GitHub => "https://github.com/settings/tokens",
            ProviderType::GitLab => "https://gitlab.com/-/profile/personal_access_tokens",
            ProviderType::Bitbucket => "https://support.atlassian.com/bitbucket-cloud/docs/create-a-repository-access-token/",
        }
    }
}

impl std::str::FromStr for ProviderType {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.to_lowercase().as_str() {
            "github" => Ok(ProviderType::GitHub),
            "gitlab" => Ok(ProviderType::GitLab),
            "bitbucket" => Ok(ProviderType::Bitbucket),
            other => Err(format!("Unknown provider: {}", other)),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderUser {
    pub id: String,
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
    pub provider: ProviderType,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum PRState {
    Open,
    Closed,
    Merged,
    Draft,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PR {
    pub id: String,
    pub number: u32,
    pub title: String,
    pub description: Option<String>,
    pub state: PRState,
    pub author: String,
    pub head_branch: String,
    pub base_branch: String,
    pub url: String,
    pub created_at: u64,
    pub updated_at: u64,
    pub draft: bool,
    pub head_sha: Option<String>,
    /// Login (GitHub, GitLab) or nickname (Bitbucket) of the author, for "mine" filters.
    pub author_login: String,
    pub assignees: Vec<String>,
    /// Requested reviewers (logins).
    pub reviewers: Vec<String>,
    pub labels: Vec<String>,
    /// The head branch lives in another repository (a fork).
    pub from_fork: bool,
}

/// RFC 3339 date of an API response as Unix seconds (0 when missing or malformed).
pub fn epoch(v: &serde_json::Value) -> u64 {
    v.as_str()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.timestamp().max(0) as u64)
        .unwrap_or(0)
}

/// `[{"login": "a"}, …]` (or another key) as a list of names.
pub fn names(v: &serde_json::Value, key: &str) -> Vec<String> {
    v.as_array()
        .map(|a| a.iter().filter_map(|x| x[key].as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreatePRData {
    pub title: String,
    pub description: Option<String>,
    pub head: String,
    pub base: String,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub reviewers: Vec<UserRef>,
    #[serde(default)]
    pub assignees: Vec<UserRef>,
    #[serde(default)]
    pub labels: Vec<String>,
    /// GitHub milestone number / GitLab milestone id.
    #[serde(default)]
    pub milestone: Option<u64>,
}

/// A user as the services address them: GitHub by login, GitLab by numeric id.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UserRef {
    pub id: String,
    pub login: String,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum StatusState {
    Success,
    Failure,
    Pending,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatusContext {
    pub context: String,
    pub state: StatusState,
    pub description: Option<String>,
    pub target_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitStatus {
    pub state: StatusState,
    pub description: Option<String>,
    pub contexts: Vec<StatusContext>,
}
