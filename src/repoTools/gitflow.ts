// GitFlow state of the active repository and its operations (sidebar section, dialogs, palette).
import { createResource, createRoot } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { openModal } from '../stores/appStore';
import { activeRepoId, repoVersion } from '../stores/repoStore';
import { exclusive } from '../gitActions';
import { showToast } from '../components/Toast';
import { toastError } from '../utils/errorHandler';
import { shouldResumeFlow, type FinishOptions, type FinishResult, type FlowKind, type GitFlowStatus } from '../utils/repoTools';

const resource = createRoot(() => createResource(
  () => {
    const id = activeRepoId();
    return id ? { id, v: repoVersion() } : undefined;
  },
  async ({ id }) => {
    try {
      return { repoId: id, status: await invoke<GitFlowStatus>('cmd_gitflow_status', { repoId: id }) };
    } catch {
      return { repoId: id, status: null };
    }
  },
));

/** GitFlow status of the active repository (null while unknown or for another repository). */
export function gitflowStatus(): GitFlowStatus | null {
  const r = resource[0]();
  return r && r.repoId === activeRepoId() ? r.status : null;
}

export function refreshGitflow(): void {
  void resource[1].refetch();
}

export function requestGitflowInit(): void { openModal('gitflow-init'); }
export function requestGitflowStart(kind: FlowKind = 'feature'): void { openModal('gitflow-start', { kind }); }
export function requestGitflowFinish(kind: FlowKind, name: string): void { openModal('gitflow-finish', { kind, name }); }

/** A finish stopped on conflicts: send the user to the resolver; the finish resumes after. */
function reportFinish(r: FinishResult): void {
  if (r.done) {
    showToast(r.message, 'success');
    return;
  }
  showToast('GitFlow finish paused on conflicts', 'warn', `${r.message}${r.conflicts.length ? `\n${r.conflicts.join(', ')}` : ''}`);
  openModal('conflicts');
}

export async function startFlow(repoId: string, kind: FlowKind, name: string, base: string | null): Promise<boolean> {
  let ok = false;
  await exclusive(repoId, `start ${kind}`, async () => {
    try {
      const branch = await invoke<string>('cmd_gitflow_start', { repoId, kind, name, base });
      showToast(`Started ${branch}`, 'success');
      ok = true;
    } catch (e) {
      toastError(e, `Could not start the ${kind}`);
    }
  });
  refreshGitflow();
  return ok;
}

export async function finishFlow(repoId: string, kind: FlowKind, name: string, options: FinishOptions): Promise<boolean> {
  let ok = false;
  let result: FinishResult | null = null;
  await exclusive(repoId, `finish ${kind}`, async () => {
    try {
      result = await invoke<FinishResult>('cmd_gitflow_finish', { repoId, kind, name, options });
      ok = true;
    } catch (e) {
      toastError(e, `Could not finish the ${kind}`);
    }
  });
  refreshGitflow();
  if (result) reportFinish(result);
  return ok;
}

export async function continueFlow(repoId: string): Promise<void> {
  let result: FinishResult | null = null;
  await exclusive(repoId, 'continue finish', async () => {
    try {
      result = await invoke<FinishResult>('cmd_gitflow_continue', { repoId });
    } catch (e) {
      toastError(e, 'Could not continue the GitFlow finish');
    }
  });
  refreshGitflow();
  if (result) reportFinish(result);
}

export async function abortFlow(repoId: string): Promise<void> {
  await exclusive(repoId, 'abort finish', async () => {
    try {
      await invoke('cmd_gitflow_abort', { repoId });
      showToast('GitFlow finish abandoned', 'info', 'Steps already done (merges, tag) are kept.');
    } catch (e) {
      toastError(e, 'Could not abort the GitFlow finish');
    }
  });
  refreshGitflow();
}

/**
 * Called when the conflict resolver closes: a paused finish continues on its own once the
 * merge or rebase it stopped on is complete.
 */
export async function resumeFlowAfterResolver(): Promise<void> {
  const repoId = activeRepoId();
  if (!repoId) return;
  let status: GitFlowStatus;
  try {
    status = await invoke<GitFlowStatus>('cmd_gitflow_status', { repoId });
  } catch { return; }
  // Only a merge / rebase completed since the pause moves the finish on: after an abort, or
  // when the resolver handled unrelated conflicts, the finish stays paused.
  if (!shouldResumeFlow(status) || activeRepoId() !== repoId) return;
  await continueFlow(repoId);
}
