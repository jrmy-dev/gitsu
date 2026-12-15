// Worktree operations shared by the sidebar, the worktree manager, graph menus and the palette.
import { invoke } from '@tauri-apps/api/core';
import { openModal } from '../stores/appStore';
import { getActiveRepo, openRepo, openRepos } from '../stores/repoStore';
import { closeTab } from '../stores/tabStore';
import { exclusive, runRepoAction } from '../gitActions';
import { confirm, promptText } from '../components/ConfirmDialog';
import { showToast } from '../components/Toast';
import { errorMessage, toastError } from '../utils/errorHandler';
import { samePath } from '../utils/repoTools';
import type { WorktreeInfo } from '../types';

export interface WorktreeCreateProps {
  /** Branch, tag or commit the new worktree starts from. */
  startPoint?: string;
}

/** Opens the worktree dialog on its create form, starting from `startPoint` (graph and branch menus). */
export function createWorktreeFrom(startPoint?: string): void {
  openModal('add-worktree', { startPoint: startPoint ?? 'HEAD' } satisfies WorktreeCreateProps);
}

export async function openWorktreeTab(path: string): Promise<void> {
  try { await openRepo(path); } catch (e) { toastError(e, 'Could not open the worktree'); }
}

export async function lockWorktree(repoId: string, wt: WorktreeInfo): Promise<void> {
  const reason = await promptText({
    title: 'Lock worktree',
    message: 'A locked worktree is never pruned, even while its folder is unreachable (removable drive, network share), and cannot be removed until unlocked.',
    label: 'Reason (optional)',
    placeholder: 'On the USB drive',
    hint: 'Optional: why this worktree is locked.',
    optional: true,
    confirmLabel: 'Lock',
  });
  if (reason === null) return;
  await runRepoAction(repoId, () => invoke('cmd_lock_worktree', { repoId, path: wt.path, reason: reason.trim() || null }), 'Worktree locked', 'Lock worktree failed');
}

export async function unlockWorktree(repoId: string, wt: WorktreeInfo): Promise<void> {
  await runRepoAction(repoId, () => invoke('cmd_unlock_worktree', { repoId, path: wt.path }), 'Worktree unlocked', 'Unlock worktree failed');
}

export async function repairWorktrees(repoId: string): Promise<void> {
  await exclusive(repoId, 'repair worktrees', async () => {
    try {
      const out = await invoke<string>('cmd_repair_worktrees', { repoId, paths: null });
      showToast('Worktrees repaired', 'success', out || 'Every worktree link was already correct.');
    } catch (e) {
      toastError(e, 'Repair failed');
    }
  });
}

export function requestRemoveWorktree(repoId: string, wt: WorktreeInfo): void {
  openModal('worktree-remove', { repoId, worktree: wt });
}

export interface WorktreeRemoval {
  branch_deleted: string | null;
  /** The worktree is gone but its branch could not be deleted. */
  branch_error: string | null;
}

/** Toast for a removed worktree: a branch that could not be deleted is a warning, not a failure. */
export function removalReport(path: string, r: WorktreeRemoval): { title: string; kind: 'success' | 'warn'; detail: string } {
  if (r.branch_error) return { title: 'Worktree removed, branch kept', kind: 'warn', detail: `${path}\n${r.branch_error}` };
  return { title: 'Worktree removed', kind: 'success', detail: r.branch_deleted ? `${path}\nBranch ${r.branch_deleted} deleted` : path };
}

/** The remote branch is deleted only when asked and the local branch deletion did not fail. */
export function shouldDeleteRemote(opts: Pick<RemoveWorktreeOptions, 'remoteBranch'>, r: WorktreeRemoval): boolean {
  return !!opts.remoteBranch && !r.branch_error;
}

export interface RemoveWorktreeOptions {
  deleteBranch: boolean;
  /** "origin/feat" to delete on its remote too. */
  remoteBranch: string | null;
}

/**
 * Removes a worktree (and optionally its branches). When it is the active tab, the main
 * worktree is opened first: a folder cannot be removed from inside itself. Its tab closes.
 */
export async function removeWorktree(repoId: string, wt: WorktreeInfo, opts: RemoveWorktreeOptions): Promise<boolean> {
  let runIn = repoId;
  const removedTab = openRepos().find(r => samePath(r.path, wt.path));
  if (removedTab && removedTab.id === getActiveRepo()?.id) {
    const list = await invoke<WorktreeInfo[]>('cmd_list_worktrees', { repoId });
    const main = list.find(w => w.is_main);
    if (!main) { showToast('Main worktree not found', 'error'); return false; }
    try {
      runIn = (await openRepo(main.path)).id;
    } catch (e) {
      toastError(e, 'Could not open the main worktree');
      return false;
    }
  }
  let ok = false;
  await exclusive(runIn, 'remove worktree', async () => {
    const run = (force: boolean) => invoke<WorktreeRemoval>('cmd_remove_worktree_and_branch', {
      repoId: runIn, path: wt.path, force, deleteBranch: opts.deleteBranch, forceBranch: false,
    });
    let removal: WorktreeRemoval;
    try {
      removal = await run(false);
    } catch (e) {
      const msg = errorMessage(e);
      if (!/modified|untracked|dirty|--force/i.test(msg)) { toastError(e, 'Could not remove the worktree'); return; }
      const force = await confirm({
        title: 'Worktree has changes',
        message: 'This worktree has uncommitted or untracked files. Remove it anyway and lose them?',
        detail: msg,
        confirmLabel: 'Force remove',
        dangerConfirm: true,
      });
      if (!force) return;
      try { removal = await run(true); } catch (err) { toastError(err, 'Could not remove the worktree'); return; }
    }
    ok = true;
    const report = removalReport(wt.path, removal);
    showToast(report.title, report.kind, report.detail);
    // The remote branch goes only with the local one: deleting it alone would leave a local
    // branch whose upstream is gone.
    if (opts.remoteBranch && shouldDeleteRemote(opts, removal)) {
      const i = opts.remoteBranch.indexOf('/');
      const remote = opts.remoteBranch.slice(0, i);
      const branch = opts.remoteBranch.slice(i + 1);
      try {
        await invoke('cmd_delete_remote_branch', { repoId: runIn, remote, branch, interactive: true });
        showToast(`Deleted ${opts.remoteBranch}`, 'success');
      } catch (e) {
        toastError(e, 'Could not delete the remote branch');
      }
    }
  });
  if (ok && removedTab) await closeTab(removedTab.id, true);
  return ok;
}
