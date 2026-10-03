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

export interface LayoutNode {
  sha: string;
  x: number;
  y: number;
  parents: string[];
  color_index: number;
}

export interface CommitGraph {
  commits: CommitInfo[];
  layout: LayoutNode[];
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
}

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
}

/** Mirrors Rust `UndoPlan` (cmd_describe_undo). */
export interface UndoPlan {
  can_undo: boolean;
  action: string;
  description: string;
  operation: string;
  target_sha: string | null;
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

export type AIProviderKind = 'openrouter' | 'anthropic' | 'openai' | 'ollama';

export interface AISettingsInfo {
  provider: AIProviderKind;
  model: string;
  base_url: string | null;
  template: string;
  has_key: boolean;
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
}

/** Mirrors Rust `git::blame::BlameLine` (date in unix seconds). */
export interface BlameLineDTO {
  line_number: number;
  sha:         string;
  author:      string;
  date:        number;
  message:     string;
}
