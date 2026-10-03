import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { getActiveRepo, notifyRepoChanged, refreshRepoStatus } from './stores/repoStore';
import { showToast } from './components/Toast';
import { confirm } from './components/ConfirmDialog';
import { openModal } from './stores/appStore';
import { detectRepoState } from './components/RepoStateBanner';
import { errorMessage, toastError } from './utils/errorHandler';
import type { ReflogEntry } from './types';

export type SyncOp = 'fetch' | 'pull' | 'push' | 'undo';

/** The remote-sync / undo operation currently running, shared by toolbar buttons and shortcuts. */
export const [busyOp, setBusyOp] = createSignal<SyncOp | null>(null);

const DEFAULT_REMOTE = 'origin';

/** Matches backend errors meaning the current branch has no remote counterpart yet. */
export function isMissingUpstreamError(msg: string): boolean {
  return /no upstream|has no upstream|upstream branch|refs\/remotes\/[^'"\s]+['"]? not found|cannot locate remote-tracking branch/i.test(msg);
}

export function isConflictError(msg: string): boolean {
  return /conflict/i.test(msg);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** "2 ahead · 1 behind" / "Up to date" — read after the status refresh. */
export function syncSummary(ahead: number, behind: number): string {
  const parts: string[] = [];
  if (ahead) parts.push(`${plural(ahead, 'commit')} ahead`);
  if (behind) parts.push(`${plural(behind, 'commit')} behind`);
  return parts.length ? parts.join(' · ') : 'Up to date';
}

async function refreshedRepo(id: string) {
  try { await refreshRepoStatus(id); } catch { /* summary below just uses stale counts */ }
  return getActiveRepo();
}

/**
 * Pull / cherry-pick / stash errors can still leave the repo mid-operation with
 * conflicts; when that happens open the resolver instead of only showing the error.
 */
export async function openConflictsIfNeeded(repoId: string): Promise<boolean> {
  try {
    const st = await detectRepoState(repoId);
    if (st.kind === 'none' && st.conflicts === 0) return false;
    openModal('conflicts');
    return true;
  } catch {
    return false;
  }
}

/** Runs one sync op at a time; returns false when another op is already in flight. */
async function exclusive(op: SyncOp, fn: (repoId: string, branch: string) => Promise<void>): Promise<boolean> {
  const repo = getActiveRepo();
  if (!repo || busyOp()) return false;
  setBusyOp(op);
  try {
    await fn(repo.id, repo.branch);
  } finally {
    setBusyOp(null);
    notifyRepoChanged();
  }
  return true;
}

export function runFetch(): Promise<boolean> {
  return exclusive('fetch', async (repoId) => {
    try {
      await invoke('cmd_fetch', { repoId, remote: null });
      const r = await refreshedRepo(repoId);
      showToast(`Fetched ${DEFAULT_REMOTE}`, 'success', r ? syncSummary(r.ahead, r.behind) : undefined);
    } catch (e) {
      toastError(e, 'Fetch failed');
    }
  });
}

export function runPull(): Promise<boolean> {
  return exclusive('pull', async (repoId, branch) => {
    try {
      await invoke('cmd_pull', { repoId, remote: null, rebase: false });
      const r = await refreshedRepo(repoId);
      showToast(`Pulled ${DEFAULT_REMOTE}/${branch}`, 'success', r ? syncSummary(r.ahead, r.behind) : undefined);
    } catch (e) {
      const msg = errorMessage(e);
      if (isMissingUpstreamError(msg)) {
        showToast(`Nothing to pull for ${branch}`, 'warn', `${branch} does not exist on ${DEFAULT_REMOTE} yet — push it first.`);
      } else if (await openConflictsIfNeeded(repoId)) {
        showToast('Pull stopped on conflicts', 'warn', msg);
      } else {
        toastError(e, 'Pull failed');
      }
    }
  });
}

export function runPush(): Promise<boolean> {
  return exclusive('push', async (repoId, branch) => {
    try {
      await invoke('cmd_push', { repoId, remote: null, branch: null, force: null });
      showToast(`Pushed ${branch} to ${DEFAULT_REMOTE}`, 'success');
    } catch (e) {
      const msg = errorMessage(e);
      if (!isMissingUpstreamError(msg)) { toastError(e, 'Push failed'); return; }
      const ok = await confirm({
        title: 'Publish branch?',
        message: `${branch} has no upstream branch. Push it to ${DEFAULT_REMOTE} and track ${DEFAULT_REMOTE}/${branch}?`,
        confirmLabel: 'Push & set upstream',
      });
      if (!ok) return;
      try {
        await invoke('cmd_push', { repoId, remote: DEFAULT_REMOTE, branch, force: null });
        showToast(`Published ${branch} to ${DEFAULT_REMOTE}`, 'success');
      } catch (e2) {
        toastError(e2, 'Push failed');
      }
    }
  });
}

/** Human description of a HEAD reflog entry ("commit: feat: x" -> "Commit “feat: x”"). */
export function describeReflogEntry(message: string): string {
  const m = message.match(/^([^:]+):\s*(.*)$/s);
  if (!m) return message || 'Unknown operation';
  const [, kind, rest] = m;
  const k = kind.trim();
  const body = rest.trim();
  if (/^commit \(amend\)$/.test(k)) return `Amend commit “${body}”`;
  if (/^commit \(merge\)$/.test(k)) return `Merge commit “${body}”`;
  if (/^commit/.test(k)) return `Commit “${body}”`;
  if (k === 'checkout') return body.replace(/^moving from (.+) to (.+)$/, 'Checkout: $1 → $2');
  if (/^merge/.test(k)) return `Merge ${k.replace(/^merge\s*/, '')}${body ? ` (${body})` : ''}`.trim();
  if (/^reset/.test(k)) return `Reset (${body})`;
  if (/^pull/.test(k)) return `Pull (${body})`;
  if (/^rebase/.test(k)) return `Rebase (${body})`;
  if (/^cherry-pick/.test(k)) return `Cherry-pick “${body}”`;
  return `${k}: ${body}`;
}

export function runUndo(): Promise<boolean> {
  const repo = getActiveRepo();
  if (!repo || busyOp()) return Promise.resolve(false);
  return (async () => {
    let entries: ReflogEntry[];
    try {
      entries = await invoke<ReflogEntry[]>('cmd_get_reflog', { repoId: repo.id, limit: 1 });
    } catch (e) {
      toastError(e, 'Could not read history');
      return false;
    }
    const last = entries[0];
    if (!last) { showToast('Nothing to undo', 'info'); return false; }
    const ok = await confirm({
      title: 'Undo last operation?',
      message: `This moves ${repo.branch} back to the state before:`,
      detail: `${describeReflogEntry(last.message)}\n${last.sha.slice(0, 7)} · ${last.message}`,
      confirmLabel: 'Undo',
      dangerConfirm: true,
    });
    if (!ok) return false;
    return exclusive('undo', async (repoId) => {
      try {
        await invoke('cmd_undo_last_operation', { repoId });
        showToast('Undone', 'success', describeReflogEntry(last.message));
      } catch (e) {
        toastError(e, 'Undo failed');
      }
    });
  })();
}

