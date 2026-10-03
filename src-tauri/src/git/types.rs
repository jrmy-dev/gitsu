use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RefInfo {
    pub name:    String,
    pub kind:    String, // "branch", "remote", "tag"
    pub is_head: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitInfo {
    pub sha:           String,
    pub parents:       Vec<String>,
    pub author:        String,
    pub author_email:  String,
    pub date:          u64,
    pub message:       String,
    pub message_short: String,
    pub refs:          Vec<RefInfo>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum FileStatus {
    Added,
    Modified,
    Deleted,
    Renamed(String), // new path
    Copied(String),
    Typechange,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileChange {
    pub path: String,
    pub status: FileStatus,
    pub additions: usize,
    pub deletions: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatusInfo {
    pub staged: Vec<FileChange>,
    pub unstaged: Vec<FileChange>,
    pub untracked: Vec<String>,
    /// Paths with unresolved merge conflicts (never listed in staged/unstaged).
    #[serde(default)]
    pub conflicted: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConflictFile {
    pub path: String,
    pub ours: String,
    pub theirs: String,
    pub base: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConflictDetails {
    pub ours: String,
    pub theirs: String,
    pub base: Option<String>,
    pub current: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum ConflictStrategy {
    Ours,
    Theirs,
    Both,
    Manual(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MergeResult {
    pub success: bool,
    pub conflicts: Vec<ConflictFile>,
    /// Human-readable summary, e.g. "Merge conflict in 2 files: a.txt, b.txt".
    #[serde(default)]
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RebaseResult {
    pub success: bool,
    pub conflicts: Vec<ConflictFile>,
    pub current_commit: Option<usize>,
    pub total_commits: Option<usize>,
    #[serde(default)]
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReflogEntry {
    pub sha: String,
    pub message: String,
    pub timestamp: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LineJson {
    pub content: String,
    pub kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HunkJson {
    pub header: String,
    pub lines: Vec<LineJson>,
    pub staged: bool,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HunkInfo {
    pub old_start: usize,
    pub old_count: usize,
    pub new_start: usize,
    pub new_count: usize,
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum ResetMode {
    Soft,
    Mixed,
    Hard,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitDetailsInfo {
    pub sha: String,
    pub parents: Vec<String>,
    pub author: String,
    pub author_email: String,
    pub date: u64,
    pub message: String,
    pub message_short: String,
    pub changed_files: Vec<FileChange>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BranchInfo {
    pub name: String,
    pub is_local: bool,
    pub is_head: bool,
    pub target_sha: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagInfo {
    pub name: String,
    pub sha: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StashInfo {
    pub index:      usize,
    pub message:    String,
    pub sha:        String,
    pub parent_sha: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RepoInfo {
    pub path: String,
    pub name: String,
    pub branch: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LayoutNode {
    pub sha: String,
    pub x: f32,
    pub y: f32,
    pub parents: Vec<String>,
    pub color_index: usize,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CommitGraph {
    pub commits: Vec<CommitInfo>,
    pub layout: Vec<LayoutNode>,
}

#[derive(Debug, thiserror::Error)]
pub enum GitError {
    #[error("{0}")]
    Git(String),
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
    #[allow(dead_code)]
    #[error("Repo not found at {0}")]
    RepoNotFound(String),
}

impl From<git2::Error> for GitError {
    fn from(e: git2::Error) -> Self {
        GitError::Git(e.message().to_string())
    }
}

pub type GitResult<T> = Result<T, GitError>;

// ── Pilier 7 — Interactive Rebase ─────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum RebaseAction {
    Pick,
    Reword,
    Edit,
    Squash,
    Fixup,
    Drop,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RebaseCommitPlan {
    pub sha: String,
    pub message: String,
    pub author: String,
    pub action: RebaseAction,
    pub order: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RebasePlan {
    pub onto_sha: String,
    pub onto_branch: String,
    pub commits: Vec<RebaseCommitPlan>,
    pub current_idx: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RebasePreview {
    pub plan: RebasePlan,
    pub estimated_result_commits: usize,
    pub squashed_into: std::collections::HashMap<String, Vec<String>>,
    pub removed_commits: Vec<String>,
}
