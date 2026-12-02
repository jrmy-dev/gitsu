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
            ProviderType::Bitbucket => "https://id.atlassian.com/manage-profile/security/api-tokens",
        }
    }
}

/// Page for creating a Bitbucket repository, project or workspace access token.
pub const BITBUCKET_ACCESS_TOKEN_PAGE: &str = "https://support.atlassian.com/bitbucket-cloud/docs/create-a-repository-access-token/";

const BITBUCKET_BASIC_PREFIX: &str = "basic:";

/// What the keychain holds for a Bitbucket account. A bare string is a token sent as Bearer
/// (access tokens, and API tokens without an e-mail). An API token used with the Atlassian
/// account e-mail (Basic) is stored as `basic:<email>:<token>`; Git always gets the bare token.
pub fn bitbucket_secret(email: Option<&str>, token: &str) -> String {
    match email.map(str::trim).filter(|e| !e.is_empty()) {
        Some(e) => format!("{}{}:{}", BITBUCKET_BASIC_PREFIX, e, token),
        None => token.to_string(),
    }
}

/// `(email, token)` of a stored Bitbucket secret. An e-mail address has no ':' but a token may.
pub fn split_bitbucket_secret(secret: &str) -> (Option<&str>, &str) {
    match secret.strip_prefix(BITBUCKET_BASIC_PREFIX).and_then(|rest| rest.split_once(':')) {
        Some((email, token)) => (Some(email), token),
        None => (None, secret),
    }
}

/// Git over HTTPS user name: API tokens (stored with an e-mail) use Atlassian's static name for
/// them, access tokens `x-token-auth`.
pub fn bitbucket_git_user(secret: &str) -> &'static str {
    if split_bitbucket_secret(secret).0.is_some() { "x-bitbucket-api-token-auth" } else { "x-token-auth" }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bitbucket_secret_round_trips() {
        assert_eq!(bitbucket_secret(None, "ATATT3x=9"), "ATATT3x=9");
        assert_eq!(bitbucket_secret(Some("  "), "tok"), "tok");
        let s = bitbucket_secret(Some("me@example.com"), "ATATT3x=9");
        assert_eq!(s, "basic:me@example.com:ATATT3x=9");
        assert_eq!(split_bitbucket_secret(&s), (Some("me@example.com"), "ATATT3x=9"));
        assert_eq!(split_bitbucket_secret("legacy-token"), (None, "legacy-token"));
        assert_eq!(split_bitbucket_secret("basic:no-colon"), (None, "basic:no-colon"));
        let tricky = bitbucket_secret(Some("me@example.com"), "AT:TA:TT");
        assert_eq!(split_bitbucket_secret(&tricky), (Some("me@example.com"), "AT:TA:TT"));
        assert_eq!(bitbucket_git_user(&tricky), "x-bitbucket-api-token-auth");
        assert_eq!(bitbucket_git_user("access-token"), "x-token-auth");
    }
}
