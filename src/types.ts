export interface CommitInfo {
  sha:           string;
  parents:       string[];
  author:        string;
  author_email:  string;
  date:          number;
  message:       string;
  message_short: string;
  refs:          RefLabel[];
}

export type FileStatusKind =
  | 'Added'
  | 'Modified'
  | 'Deleted'
  | { Renamed: string }
  | { Copied: string }
  | 'Typechange'
  | 'Unknown';

export interface FileChange {
  path: string;
  status: FileStatusKind;
  additions: number;
  deletions: number;
}

export interface CommitDetailsInfo {
  sha: string;
  parents: string[];
  author: string;
  author_email: string;
  date: number;
  message: string;
  message_short: string;
  changed_files: FileChange[];
}

export interface BranchInfo {
  name: string;
  is_local: boolean;
  is_head: boolean;
  target_sha: string;
  /** Upstream of a local branch, e.g. "origin/main" (kept even when the remote branch is gone). */
  upstream?: string | null;
  /** Commits not on the upstream; null without an existing upstream ref. */
  ahead?: number | null;
  /** Commits on the upstream not on the branch. */
  behind?: number | null;
}

export interface TagInfo {
  name: string;
  sha: string;
}

export interface StashInfo {
  index:      number;
  message:    string;
  sha:        string;
  parent_sha: string | null;
}

export interface WorktreeInfo {
  path:        string;
  branch:      string;
  head_sha:    string;
  is_main:     boolean;
  is_prunable: boolean;
  is_detached: boolean;
  is_locked:   boolean;
  /** Reason given when it was locked ('' when none). */
  lock_reason?: string;
}

export interface RefLabel {
  name:    string;
  kind:    'branch' | 'remote' | 'tag';
  is_head: boolean;
}

export interface RepoInfo {
  path: string;
  name: string;
  branch: string;
}

export interface ConflictFile {
  path: string;
  ours: string;
  theirs: string;
  base: string | null;
}

export interface MergeResult {
  success: boolean;
  conflicts: ConflictFile[];
  /** Human-readable summary from the backend (may be empty on older builds). */
  message?: string;
}

export interface SquashResult {
  /** Prepared commit message (also in .git/SQUASH_MSG); empty when already up to date. */
  message: string;
  commits: number;
  conflicts: string[];
  up_to_date: boolean;
}

export interface RebaseResult {
  success: boolean;
  conflicts: ConflictFile[];
  current_commit: number | null;
  total_commits: number | null;
  message?: string;
}

export interface ReflogEntry {
  sha: string;
  message: string;
  timestamp: number;
}

export interface HunkInfo {
  old_start: number;
  old_count: number;
  new_start: number;
  new_count: number;
  lines: string[];
}

export interface StatusInfo {
  staged: FileChange[];
  unstaged: FileChange[];
  untracked: string[];
  /** Added by the backend once conflicted entries are reported; may be missing on older builds. */
  conflicted?: (string | { path: string })[];
  /** The listed paths stored through Git LFS. */
  lfs?: string[];
  /** Executable-bit changes (100644 ↔ 100755) of the listed files, per side. */
  mode_changes?: ModeChange[];
  /** Windows with core.fileMode on and mode changes listed: probably spurious. */
  filemode_warning?: boolean;
}

export interface ModeChange {
  path: string;
  staged: boolean;
  old_mode: number;
  new_mode: number;
}

/** What "Ignore" adds (`cmd_ignore_plan` / `cmd_ignore_path`). */
export interface IgnorePlan {
  pattern: string;
  /** Repository-relative file the rule goes to (`.git/info/exclude` when local only). */
  file: string;
  /** Tracked files the rule covers (removed from the index by "Ignore and stop tracking"). */
  tracked: string[];
}

/** `dir`: the path is itself a folder (tree view). */
export type IgnoreTarget = 'file' | 'extension' | 'folder' | 'dir';

export type ResetMode = 'soft' | 'mixed' | 'hard';

export interface ConflictDetails {
  ours: string;
  theirs: string;
  base: string | null;
  current: string;
  /** "merge" | "rebase" | "cherry-pick" | "revert" | "stash" ('' on older backends). */
  operation?: string;
  /** What "ours" is; during a rebase it is the branch being rebased onto, not the user's branch. */
  ours_label?: string;
  theirs_label?: string;
  /** Git LFS file: only Ours / Theirs apply. */
  lfs?: boolean;
  /** A side is binary or not UTF-8: no built-in merge tool. */
  binary?: boolean;
  /** That side deleted the file (modify/delete conflict). */
  ours_missing?: boolean;
  theirs_missing?: boolean;
  /** Git modes of the sides (0o120000 symlink, 0o160000 submodule; 0 when absent). */
  ours_mode?: number;
  theirs_mode?: number;
}

/** Mirrors Rust `RedoPlan` (cmd_describe_redo). */
export interface RedoPlan {
  can_redo: boolean;
  description: string;
  operation: string;
}

/** Mirrors Rust `UndoPlan` (cmd_describe_undo). */
export interface UndoPlan {
  can_undo: boolean;
  action: string;
  /** "head" (a HEAD reflog entry), "discard", "delete-branch" or "remove-remote". */
  kind?: string;
  description: string;
  operation: string;
  target_sha: string | null;
  /** The undo would overwrite local changes: it runs after stashing them. */
  requires_stash?: boolean;
}

export interface GitProfile {
  id: string;
  name: string;
  email: string;
  sign_with_gpg: boolean;
  gpg_key_id: string | null;
}

/** Provider id passed to commands (the backend parses it case-insensitively). */
export type ProviderKind = 'github' | 'gitlab' | 'bitbucket';
/** How the backend serializes `ProviderType`. */
export type ProviderType = 'GitHub' | 'GitLab' | 'Bitbucket';

export interface ProviderUser {
  id: string;
  login: string;
  name: string | null;
  avatar_url: string | null;
  provider: ProviderType;
}

export type PRState = 'Open' | 'Closed' | 'Merged' | 'Draft';

export interface PR {
  id: string;
  number: number;
  title: string;
  description: string | null;
  state: PRState;
  author: string;
  head_branch: string;
  base_branch: string;
  url: string;
  created_at: number;
  updated_at: number;
  draft: boolean;
  head_sha: string | null;
  /** Login (nickname on Bitbucket), for "mine" filters. */
  author_login: string;
  assignees: string[];
  /** Requested reviewers. */
  reviewers: string[];
  labels: string[];
  /** The head branch lives in a fork. */
  from_fork: boolean;
}

export interface CreatePRData {
  title: string;
  description: string | null;
  head: string;
  base: string;
}

export type StatusState = 'Success' | 'Failure' | 'Pending' | 'Unknown';

export interface StatusContext {
  context: string;
  state: StatusState;
  description: string | null;
  target_url: string | null;
}

export interface CommitStatus {
  state: StatusState;
  description: string | null;
  contexts: StatusContext[];
}

export interface IssueLink {
  type: 'github' | 'jira' | 'gitlab';
  id: string;
  raw: string;
}

export interface Workspace {
  id: string;
  name: string;
  repos: WorkspaceRepo[];
  created_at: number;
  updated_at: number;
}

export interface WorkspaceRepo {
  path: string;
  name: string;
  color: string;
  added_at: number;
}

export interface AggregatedCommit {
  commit: CommitInfo;
  repo_path: string;
  repo_name: string;
  repo_color: string;
}

export interface WorkspaceStats {
  total_repos: number;
  commits_today: number;
  repos_with_changes: number;
}

// ── Pilier 7 — Interactive Rebase ─────────────────────────────────────────────

export type RebaseAction = 'pick' | 'reword' | 'edit' | 'squash' | 'fixup' | 'drop';

export interface RebaseCommitPlan {
  sha: string;
  message: string;
  author: string;
  action: RebaseAction;
  order: number;
  /** Final message of the commit this line starts (squashed commits included); null keeps it. */
  new_message?: string | null;
}

/** Mirrors Rust `RebaseRunOptions`. */
export interface RebaseRunOptions {
  autostash: boolean;
  rebase_merges: boolean;
}

/** Mirrors Rust `RebaseProgress` (cmd_get_rebase_progress). */
export interface RebaseProgress {
  kind: 'conflicts' | 'edit' | 'stopped';
  commit: string | null;
  step: number | null;
  total: number | null;
}

export interface RebasePlan {
  onto_sha: string;
  onto_branch: string;
  commits: RebaseCommitPlan[];
  current_idx: number | null;
  /** HEAD when the plan was prepared; applying refuses if HEAD moved since. */
  head_sha?: string | null;
  head_ref?: string | null;
}

export interface RebasePreview {
  plan: RebasePlan;
  estimated_result_commits: number;
  squashed_into: Record<string, string[]>;
  removed_commits: string[];
}

export type AIProviderKind = 'openrouter' | 'anthropic' | 'openai' | 'ollama' | 'gemini' | 'azure';

export interface AISettingsInfo {
  provider: AIProviderKind;
  model: string;
  base_url: string | null;
  template: string;
  has_key: boolean;
  api_version?: string | null;
}

// ── Handoff DTOs — match data.jsx shapes for IPC return values ────────────────

export type CommitType = 'feat' | 'fix' | 'chore' | 'docs' | 'refactor' | 'test' | 'style' | 'perf' | 'ci' | 'build' | 'revert' | 'WIP' | null;

export interface CommitDTO {
  id:           string;
  type:         CommitType;
  subject:      string;
  author:       string;
  hash:         string;
  time:         string;
  refs:         RefDTO[];
  filesChanged?: number;
  lane:         number;
  parents?:     string[];
  stats?: { added: number; removed: number; files: number };
}

export type RefKind = 'HEAD' | 'local' | 'remote' | 'tag';

export interface RefDTO {
  name:   string;
  kind:   RefKind;
  color?: string;
}

export interface BranchDTO {
  name:       string;
  head:       boolean;
  color:      string;
  ahead?:     number;
  behind?:    number;
  upstream?:  string;
  dirty?:     boolean;
  lastCommit?: string;
}

export interface FileChangeDTO {
  path:      string;
  status:    'M' | 'A' | 'D' | 'R' | '?';
  staged:    boolean;
  additions: number;
  deletions: number;
  isBinary:  boolean;
}

export interface PRDTO {
  number:    number;
  title:     string;
  branch:    string;
  base:      string;
  author:    string;
  state:     'open' | 'merged' | 'closed';
  draft:     boolean;
  comments:  number;
  additions: number;
  deletions: number;
  checks:    'success' | 'failure' | 'pending' | null;
  reviewer?: string;
  body?:     string;
}

/** Mirrors Rust `LineJson` (cmd_get_commit_hunks). `content` keeps its trailing newline. */
export interface LineDTO {
  content: string;
  kind:    'add' | 'del' | null;
}

/** Mirrors Rust `HunkJson`. */
export interface HunkDTO {
  header: string;
  lines:  LineDTO[];
  staged: boolean;
  /** Binary file: no lines. */
  binary?: boolean;
  /** The file diff exceeded the backend display limit; later lines/hunks are omitted. */
  truncated?: boolean;
  /** Git LFS file: pointer details instead of lines. */
  lfs?: LfsChange;
}

/** Mirrors Rust `git::lfs::LfsChange`: oid and size of a pointer, only the size of real content. */
export interface LfsChange {
  old_oid:  string | null;
  old_size: number | null;
  new_oid:  string | null;
  new_size: number | null;
}

export interface LfsPattern { pattern: string; source: string }

/** Mirrors Rust `git::lfs::LfsInfo` (cmd_lfs_info). */
export interface LfsInfo {
  /** `git lfs version`; null when git-lfs is not installed. */
  version:     string | null;
  initialized: boolean;
  /** Some attributes file assigns `filter=lfs`. */
  used:        boolean;
  patterns:    LfsPattern[];
  /** LFS files whose object is not downloaded (still pointers). */
  missing:     string[];
}

/** Mirrors Rust `git::blame::BlameLine` (date in unix seconds). */
export interface BlameLineDTO {
  line_number: number;
  sha:         string;
  author:      string;
  date:        number;
  message:     string;
}

/** Mirrors Rust `git::hooks::HookRun` (emitted as the `hook-run` event). */
export interface HookRun {
  repo_path:   string;
  hook:        string;
  /** null when the hook could not be started (Git missing or too old, timeout). */
  exit_code:   number | null;
  success:     boolean;
  /** Pre-hooks abort the operation when they fail; post-hooks only report. */
  blocking:    boolean;
  output:      string;
  /** Unix time in milliseconds. */
  timestamp:   number;
  duration_ms: number;
}

/** Mirrors Rust `git::commit_meta::CommitTemplateInfo`. */
export interface CommitTemplateInfo {
  /** Content of the `commit.template` file; null when unset or unreadable. */
  template:     string | null;
  comment_char: string;
}

/** Mirrors Rust `git::commit_meta::AuthorInfo`. */
export interface AuthorInfo {
  name:  string;
  email: string;
}
// ── File views ─────────────────────────────────────────────────────────────

export interface FileStamp { mtime_ms: number; size: number }

/** cmd_read_file: a file at WORKTREE, INDEX or a commit. */
export interface FileContentDTO {
  text: string | null;
  size: number;
  binary: boolean;
  lfs_pointer: boolean;
  too_large: boolean;
  /** Bytes invalid in `encoding` were replaced (U+FFFD): editing is refused. */
  lossy?: boolean;
  encoding: string;
  bom: boolean;
  stamp: FileStamp | null;
}

export interface FileBytesDTO { base64: string | null; size: number; too_large: boolean }

export interface FileHistoryEntry {
  sha: string;
  parents: string[];
  author: string;
  author_email: string;
  date: number;
  message: string;
  path: string;
  old_path: string | null;
  status: string;
}

export interface FileBlameLine extends BlameLineDTO { committed: boolean }

export interface FileBlameDTO { lines: string[]; blame: FileBlameLine[] }
