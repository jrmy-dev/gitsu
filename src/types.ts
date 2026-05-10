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
