export interface CommitInfo {
  sha: string;
  parents: string[];
  author: string;
  author_email: string;
  date: number;
  message: string;
  message_short: string;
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
}

export interface TagInfo {
  name: string;
  sha: string;
}

export interface StashInfo {
  index: number;
  message: string;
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
}

export interface RebaseResult {
  success: boolean;
  conflicts: ConflictFile[];
  current_commit: number | null;
  total_commits: number | null;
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
}

export type ResetMode = 'soft' | 'mixed' | 'hard';

export interface ConflictDetails {
  ours: string;
  theirs: string;
  base: string | null;
  current: string;
}

export type ConflictStrategy = 'ours' | 'theirs' | 'both' | { manual: string };

export interface GitProfile {
  id: string;
  name: string;
  email: string;
  sign_with_gpg: boolean;
  gpg_key_id: string | null;
}

export type ProviderKind = 'github' | 'gitlab' | 'bitbucket';

export interface ProviderUser {
  id: string;
  login: string;
  name: string | null;
  avatar_url: string | null;
  provider: ProviderKind;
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
