import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { activeRepoId, getActiveRepo, notifyRepoChanged, refreshRepoStatus, type ManagedRepo } from './stores/repoStore';
import { showToast } from './components/Toast';
import { confirm } from './components/ConfirmDialog';
import { openModal } from './stores/appStore';
import { detectRepoState } from './components/RepoStateBanner';
import { errorMessage, toastError } from './utils/errorHandler';
import type { BranchInfo, ReflogEntry, UndoPlan } from './types';

export type SyncOp = 'fetch' | 'pull' | 'push' | 'undo';

// Mutating operation running per repository ("pull", "cherry-pick"...).
const [busyByRepo, setBusyByRepo] = createSignal<Record<string, string>>({});

/** The mutating operation running on the active repository, shared by toolbar buttons and shortcuts. */
export function busyOp(): string | null {
  const id = activeRepoId();
  return id ? busyByRepo()[id] ?? null : null;
}

export function isRepoBusy(repoId: string): boolean {
  return busyByRepo()[repoId] !== undefined;
}

/**
 * Runs one mutating operation per repository at a time, so a reset or checkout can't be
 * queued behind a pull and then run against a state the user never saw. Returns false
 * (after telling the user unless `quiet`) when another operation holds the repository.
 * Always refreshes repo views afterwards; errors thrown by `fn` propagate.
 */
export async function exclusive(
  repoId: string,
  op: string,
  fn: () => Promise<unknown>,
  opts: { quiet?: boolean } = {},
): Promise<boolean> {
  const running = busyByRepo()[repoId];
  if (running !== undefined) {
    if (!opts.quiet) showToast('Another operation is in progress', 'info', `Wait for ${running} to finish.`);
    return false;
  }
  setBusyByRepo(m => ({ ...m, [repoId]: op }));
  try {
    await fn();
  } finally {
    setBusyByRepo(m => {
      const next = { ...m };
      delete next[repoId];
      return next;
    });
    notifyRepoChanged();
  }
  return true;
}

/**
 * Runs a repo mutation under the repository lock, toasts the outcome with the real backend
 * error and refreshes views. Resolves true only when the mutation ran and succeeded.
 */
export async function runRepoAction(
  repoId: string,
  fn: () => Promise<unknown>,
  success: string,
  errorTitle: string,
): Promise<boolean> {
  let ok = false;
  const label = errorTitle.replace(/\s+failed$/i, '').toLowerCase() || 'operation';
  await exclusive(repoId, label, async () => {
    try {
      await fn();
      showToast(success, 'success');
      ok = true;
    } catch (e) {
      toastError(e, errorTitle);
    }
  });
  return ok;
}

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

/** Upstream of the checked-out branch ("origin/main"), or `<origin>/<branch>` when unknown. */
async function upstreamOf(repoId: string, branch: string): Promise<string> {
  try {
    const branches = await invoke<BranchInfo[]>('cmd_list_branches', { repoId });
    const head = branches.find(b => b.is_local && b.is_head);
    if (head?.upstream) return head.upstream;
  } catch { /* fall through */ }
  return `${DEFAULT_REMOTE}/${branch}`;
}

/** Stops the fetch / pull / push running on the active repository. */
export async function cancelSyncOp(): Promise<void> {
  const id = activeRepoId();
  if (!id) return;
  try {
    await invoke('cmd_cancel_operation', { repoId: id });
    showToast('Cancelling…', 'info');
  } catch (e) {
    toastError(e, 'Could not cancel');
  }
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

/** Sync op on `repo` (default: the active one) under the repository lock. */
function syncOp(
  op: SyncOp,
  fn: (repoId: string, branch: string) => Promise<void>,
  repo: ManagedRepo | null = getActiveRepo(),
): Promise<boolean> {
  if (!repo) return Promise.resolve(false);
  return exclusive(repo.id, op, () => fn(repo.id, repo.branch));
}

export function runFetch(): Promise<boolean> {
  return syncOp('fetch', async (repoId) => {
    try {
      await invoke('cmd_fetch', { repoId, remote: null });
      const r = await refreshedRepo(repoId);
      showToast(`Fetched ${DEFAULT_REMOTE}`, 'success', r ? syncSummary(r.ahead, r.behind) : undefined);
    } catch (e) {
      toastError(e, 'Fetch failed');
    }
  });
}

export function runPull(opts: { rebase?: boolean } = {}): Promise<boolean> {
  return syncOp('pull', async (repoId, branch) => {
    try {
      await invoke('cmd_pull', { repoId, remote: null, rebase: !!opts.rebase });
      const [r, upstream] = await Promise.all([refreshedRepo(repoId), upstreamOf(repoId, branch)]);
      showToast(`${opts.rebase ? 'Pulled (rebase)' : 'Pulled'} ${upstream}`, 'success', r ? syncSummary(r.ahead, r.behind) : undefined);
    } catch (e) {
      const msg = errorMessage(e);
      if (isMissingUpstreamError(msg)) {
        showToast(`Nothing to pull for ${branch}`, 'warn', `${branch} has no branch on the remote yet — push it first.`);
      } else if (await openConflictsIfNeeded(repoId)) {
        showToast('Pull stopped on conflicts', 'warn', msg);
      } else {
        toastError(e, 'Pull failed');
      }
    }
  });
}

/**
 * Pushes `repo` (default: the active one), offering to publish a branch that has no upstream.
 * `force` (after a confirmation) is a force-with-lease push.
 */
export async function runPush(repo: ManagedRepo | null = getActiveRepo(), opts: { force?: boolean } = {}): Promise<boolean> {
  if (opts.force && repo) {
    const ok = await confirm({
      title: 'Force push?',
      message: `Overwrite ${repo.branch} on the remote with your local history? The push is refused if someone else pushed in the meantime (force-with-lease), but commits you replaced remotely are lost for everyone.`,
      confirmLabel: 'Force push',
      dangerConfirm: true,
    });
    if (!ok) return false;
  }
  return syncOp('push', async (repoId, branch) => {
    try {
      await invoke('cmd_push', { repoId, remote: null, branch: null, force: opts.force ? true : null });
      const upstream = await upstreamOf(repoId, branch);
      showToast(`${opts.force ? 'Force-pushed' : 'Pushed'} ${branch} to ${upstream}`, 'success');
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
  }, repo);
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

/** Confirmation text for undo: the backend plan when available, else the last reflog entry. */
async function describeUndo(repo: ManagedRepo): Promise<{ detail: string; summary: string } | null> {
  try {
    const plan = await invoke<UndoPlan>('cmd_describe_undo', { repoId: repo.id });
    if (!plan.can_undo) {
      showToast('Nothing to undo', 'info', plan.description || undefined);
      return null;
    }
    const target = plan.target_sha ? `\n→ ${plan.target_sha.slice(0, 7)}` : '';
    return {
      detail: `${describeReflogEntry(plan.operation)}\n${plan.description}${target}`,
      summary: describeReflogEntry(plan.operation),
    };
  } catch {
    // Older backend without cmd_describe_undo: fall back to the reflog.
  }
  let entries: ReflogEntry[];
  try {
    entries = await invoke<ReflogEntry[]>('cmd_get_reflog', { repoId: repo.id, limit: 1 });
  } catch (e) {
    toastError(e, 'Could not read history');
    return null;
  }
  const last = entries[0];
  if (!last) { showToast('Nothing to undo', 'info'); return null; }
  return {
    detail: `${describeReflogEntry(last.message)}\n${last.sha.slice(0, 7)} · ${last.message}`,
    summary: describeReflogEntry(last.message),
  };
}

export function runUndo(): Promise<boolean> {
  const repo = getActiveRepo();
  if (!repo || isRepoBusy(repo.id)) return Promise.resolve(false);
  return (async () => {
    const info = await describeUndo(repo);
    if (!info) return false;
    const ok = await confirm({
      title: 'Undo last operation?',
      message: `This moves ${repo.branch || 'HEAD'} back to the state before:`,
      detail: info.detail,
      confirmLabel: 'Undo',
      dangerConfirm: true,
    });
    if (!ok) return false;
    return syncOp('undo', async (repoId) => {
      try {
        await invoke('cmd_undo_last_operation', { repoId });
        showToast('Undone', 'success', info.summary);
      } catch (e) {
        toastError(e, 'Undo failed');
      }
    }, repo);
  })();
}
