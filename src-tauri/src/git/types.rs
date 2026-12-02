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
    /// The listed paths stored through Git LFS.
    #[serde(default)]
    pub lfs: Vec<String>,
    /// Executable-bit changes (100644 ↔ 100755) of the listed files, per side.
    #[serde(default)]
    pub mode_changes: Vec<ModeChange>,
    /// Windows with `core.fileMode` on and mode changes listed: likely spurious ones.
    #[serde(default)]
    pub filemode_warning: bool,
}

/// A file whose executable bit differs between HEAD and the index (`staged`) or between the
/// index and the working tree.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModeChange {
    pub path: String,
    pub staged: bool,
    pub old_mode: u32,
    pub new_mode: u32,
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
    /// Operation that produced the conflict: "merge", "rebase", "cherry-pick", "revert" or "stash".
    #[serde(default)]
    pub operation: String,
    /// What the "ours" side is. During a rebase it is the branch being rebased onto
    /// (plus the commits already replayed), not the user's branch.
    #[serde(default)]
    pub ours_label: String,
    /// What the "theirs" side is (during a rebase: the commit being replayed).
    #[serde(default)]
    pub theirs_label: String,
    /// Git LFS file: only Ours / Theirs make sense.
    #[serde(default)]
    pub lfs: bool,
    /// A side is binary or not UTF-8: the built-in merge tool cannot edit it.
    #[serde(default)]
    pub binary: bool,
    /// That side deleted the file (modify/delete conflict).
    #[serde(default)]
    pub ours_missing: bool,
    #[serde(default)]
    pub theirs_missing: bool,
    /// Git file modes of the sides (0o100644, 0o100755, 0o120000 symlink, 0o160000 submodule;
    /// 0 when absent): the merge tool only edits regular files.
    #[serde(default)]
    pub ours_mode: u32,
    #[serde(default)]
    pub theirs_mode: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum ConflictStrategy {
    Ours,
    Theirs,
    Both,
    Manual(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SquashResult {
    /// Prepared commit message (also in SQUASH_MSG); empty when already up to date.
    pub message: String,
    pub commits: usize,
    pub conflicts: Vec<String>,
    pub up_to_date: bool,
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
    /// Binary file: no lines are returned.
    #[serde(default)]
    pub binary: bool,
    /// The file diff exceeded the display limit; later lines (and hunks) are omitted.
    #[serde(default)]
    pub truncated: bool,
    /// Git LFS file: pointer details instead of lines (`binary` is also set).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lfs: Option<crate::git::lfs::LfsChange>,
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

/// Lines picked for partial staging / unstaging (1-based inclusive ranges).
/// `added`: new-side line numbers of '+' lines; `removed`: old-side line numbers of '-' lines.
#[derive(Debug, Clone, Default)]
pub struct LineSelection {
    pub added: Vec<(usize, usize)>,
    pub removed: Vec<(usize, usize)>,
}

/// What `undo_last_operation` would do right now.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UndoPlan {
    pub can_undo: bool,
    /// "checkout", "reset-soft", "reset-mixed", "rebase", "discard", "delete-branch",
    /// "remove-remote" or "none".
    pub action: String,
    /// "head" (a HEAD reflog entry) or the kind of destructive action recorded by `undo_ops`.
    #[serde(default)]
    pub kind: String,
    /// Human-readable description of the undo, or why it is not possible.
    pub description: String,
    /// Reflog message of the operation being undone (a readable label for the other kinds).
    pub operation: String,
    /// Commit HEAD will point to after the undo.
    pub target_sha: Option<String>,
    /// The undo would overwrite local changes: it can run after stashing them (`stash_first`).
    #[serde(default)]
    pub requires_stash: bool,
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
    /// Upstream of a local branch, e.g. "origin/main" (kept even when the remote branch is gone).
    #[serde(default)]
    pub upstream: Option<String>,
    /// Commits on the branch not on its upstream (None without an existing upstream ref).
    #[serde(default)]
    pub ahead: Option<usize>,
    /// Commits on the upstream not on the branch.
    #[serde(default)]
    pub behind: Option<usize>,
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
    /// Final message of the commit this line starts, including the commits squashed or
    /// fixed up into it. None keeps the original (or, for reword, `message` as the subject).
    #[serde(default)]
    pub new_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RebasePlan {
    pub onto_sha: String,
    pub onto_branch: String,
    pub commits: Vec<RebaseCommitPlan>,
    pub current_idx: Option<usize>,
    /// HEAD commit when the plan was prepared; applying refuses if HEAD moved since.
    #[serde(default)]
    pub head_sha: Option<String>,
    /// Branch checked out when the plan was prepared (None when detached).
    #[serde(default)]
    pub head_ref: Option<String>,
}

/// How a rebase plan is run by the Git CLI sequencer.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct RebaseRunOptions {
    /// Stash local changes first and restore them at the end (`--autostash`).
    pub autostash: bool,
    /// Recreate merge commits (`--rebase-merges`) instead of linearizing them.
    pub rebase_merges: bool,
    /// Sign the rewritten commits (Gitsu's signing setting); `commit.gpgsign` applies anyway.
    pub sign: bool,
    /// `--no-verify`: no `pre-rebase` hook, and no `commit-msg` hook for reworded messages.
    pub skip_hooks: bool,
}

impl Default for RebaseRunOptions {
    fn default() -> Self {
        RebaseRunOptions { autostash: true, rebase_merges: false, sign: false, skip_hooks: false }
    }
}

/// Where a paused rebase (or `git am`) stands, for the operation banner.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RebaseProgress {
    /// "conflicts", "edit" (stopped to amend or split a commit) or "stopped" (any other stop).
    pub kind: String,
    /// "<short sha> <subject>" of the commit the step applies, when known.
    pub commit: Option<String>,
    pub step: Option<usize>,
    pub total: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RebasePreview {
    pub plan: RebasePlan,
    pub estimated_result_commits: usize,
    pub squashed_into: std::collections::HashMap<String, Vec<String>>,
    pub removed_commits: Vec<String>,
}
