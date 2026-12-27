// Git LFS actions of the command palette, run on the active repository under its operation
// lock like the sidebar's LFS buttons.
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from './gitActions';
import { activeRepoId } from './stores/repoStore';
import { promptText } from './components/ConfirmDialog';
import { showToast } from './components/Toast';
import { toastError } from './utils/errorHandler';
import { LFS_ACTIONS, type LfsActionName } from './utils/lfs';
import type { LfsInfo } from './types';

/** Runs `fn` on the active repository as its 'lfs' operation and toasts the outcome. */
async function runLfsCommand(failTitle: string, fn: (repoId: string) => Promise<string>): Promise<boolean> {
  const repoId = activeRepoId();
  if (!repoId) return false;
  let ok = false;
  await exclusive(repoId, 'lfs', async () => {
    try {
      showToast(await fn(repoId), 'success');
      ok = true;
    } catch (e) {
      toastError(e, failTitle);
    }
  });
  return ok;
}

export function runLfsAction(action: LfsActionName): Promise<boolean> {
  const done = LFS_ACTIONS.find(a => a.action === action)?.done ?? 'Done';
  return runLfsCommand(`LFS ${action} failed`, async repoId => {
    await invoke('cmd_lfs_run', { repoId, action });
    return done;
  });
}

export function initializeLfs(): Promise<boolean> {
  return runLfsCommand('Git LFS initialization failed', async repoId => {
    await invoke('cmd_lfs_install', { repoId });
    return 'Git LFS initialized for this repository';
  });
}

export async function trackLfsPattern(): Promise<boolean> {
  const pattern = await promptText({
    title: 'Track with Git LFS',
    label: 'Pattern (as in .gitattributes)',
    placeholder: '*.psd',
    confirmLabel: 'Track',
    validate: v => (v.trim() ? null : 'Enter a pattern'),
  });
  if (!pattern) return false;
  return runLfsCommand('Track with Git LFS failed', async repoId => {
    await invoke('cmd_lfs_track', { repoId, pattern, literal: false });
    return `Tracking ${pattern} with Git LFS`;
  });
}

export function untrackLfsPattern(pattern: string): Promise<boolean> {
  return runLfsCommand('Untrack failed', async repoId => {
    await invoke('cmd_lfs_untrack', { repoId, pattern });
    return `${pattern} is no longer tracked with Git LFS`;
  });
}

/** Tracked patterns of the active repository (with their attributes file). */
export async function lfsPatterns(): Promise<LfsInfo['patterns']> {
  const repoId = activeRepoId();
  if (!repoId) return [];
  return (await invoke<LfsInfo>('cmd_lfs_info', { repoId, details: true })).patterns;
}

/** Stops the running LFS transfer of the active repository. */
export function cancelLfs(): void {
  const repoId = activeRepoId();
  if (repoId) invoke('cmd_cancel_operation', { repoId }).catch(e => toastError(e, 'Cancel failed'));
}
