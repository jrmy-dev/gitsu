// "Rebase <branch> onto this commit": when it can run and how the confirmation words the
// number of commits that will be replayed.
import { invoke } from '@tauri-apps/api/core';
import type { BranchInfo, CommitInfo } from '../types';

/** Largest count asked from the backend; beyond it the count is shown as "N+". */
export const REPLAY_LIMIT = 500;

export interface RebaseOntoState {
  /** Checked-out branch; null on a detached HEAD. */
  current: string | null;
  /** The target is HEAD itself. */
  isHead: boolean;
  /** The current branch already contains the target commit (it is an ancestor of HEAD). */
  contained: boolean;
  /** Commits of the current branch that are not in the target (what would be replayed). */
  replay: number;
}

/** true when the rebase can run, else the reason shown on the disabled item. */
export function rebaseOntoCommitReason(s: RebaseOntoState): true | string {
  if (!s.current) return 'No branch is checked out';
  if (s.isHead) return 'This is the current commit';
  if (s.contained) return `${s.current} already contains this commit`;
  if (s.replay === 0) return `${s.current} has no commits of its own to replay`;
  return true;
}

/** "3 commits", "1 commit", "500+ commits". */
export function replayCountLabel(count: number): string {
  const capped = count >= REPLAY_LIMIT;
  return `${count}${capped ? '+' : ''} commit${count === 1 && !capped ? '' : 's'}`;
}

/** Menu hint of a rebase: the count says what it means, as in the drop menu. */
export function replayedHint(count: number): string {
  return `${replayCountLabel(count)} replayed`;
}

/** What a rebase of the current branch onto `sha` would do; null when it cannot be told. */
export async function loadRebaseOntoState(repoId: string, sha: string, isHead: boolean): Promise<RebaseOntoState | null> {
  try {
    const branches = await invoke<BranchInfo[]>('cmd_list_branches', { repoId });
    const current = branches.find(b => b.is_local && b.is_head)?.name ?? null;
    if (isHead) return { current, isHead, contained: false, replay: 0 };
    // A detached HEAD has nothing to replay, but an ancestor of it must still read as already there (no cherry-pick).
    if (!current) {
      const theirs = await invoke<CommitInfo[]>('cmd_commits_between', { repoId, base: 'HEAD', head: sha, limit: 1 });
      return { current, isHead, contained: theirs.length === 0, replay: 0 };
    }
    const [own, theirs] = await Promise.all([
      invoke<CommitInfo[]>('cmd_commits_between', { repoId, base: sha, head: 'HEAD', limit: REPLAY_LIMIT }),
      invoke<CommitInfo[]>('cmd_commits_between', { repoId, base: 'HEAD', head: sha, limit: 1 }),
    ]);
    return { current, isHead, contained: theirs.length === 0, replay: own.length };
  } catch {
    return null;
  }
}
