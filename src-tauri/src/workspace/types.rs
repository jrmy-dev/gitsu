use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub repos: Vec<WorkspaceRepo>,
    /// Accent color (`#rrggbb`), None for the default.
    #[serde(default)]
    pub color: Option<String>,
    /// Icon name from the UI's icon set, None for the default.
    #[serde(default)]
    pub icon: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceRepo {
    pub path: String,
    pub name: String,
    pub color: String,
    pub added_at: u64,
}
