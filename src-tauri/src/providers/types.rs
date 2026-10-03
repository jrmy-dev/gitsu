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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreatePRData {
    pub title: String,
    pub description: Option<String>,
    pub head: String,
    pub base: String,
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
