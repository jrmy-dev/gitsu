import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { activeRepoId, getActiveRepo, notifyRepoChanged, openRepos, refreshRepoStatus, type ManagedRepo } from './stores/repoStore';
import { showToast } from './components/Toast';
import { confirm, confirmChoice } from './components/ConfirmDialog';
import { undoSentence } from './utils/dialogCopy';
import { appSettings, openModal, type PullMode } from './stores/appStore';
import { effectiveSettings } from './stores/repoSettings';
import { withBackgroundNotice } from './utils/notifications';
import { detectRepoState } from './components/RepoStateBanner';
import { errorMessage, toastError } from './utils/errorHandler';
import type { BranchInfo, RedoPlan, ReflogEntry, UndoPlan } from './types';

export type SyncOp = 'fetch' | 'pull' | 'push' | 'undo' | 'redo';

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

/** The backend's refusal to check out over local changes it would overwrite. */
export function isCheckoutBlockedByChanges(msg: string): boolean {
  return /would be overwritten by checkout/i.test(msg);
}

/**
 * Checks out `refName`. When local changes block it, offers to stash them first, then either
 * bring them onto the target (popped there; kept stashed if that conflicts) or leave them in
 * the stash list. Resolves true when the checkout happened.
 */
export async function checkoutWithStashOffer(repoId: string, refName: string, label = refName): Promise<boolean> {
  let ok = false;
  let blocked: string | null = null;
  await exclusive(repoId, 'checkout', async () => {
    try {
      await invoke('cmd_checkout', { repoId, refName });
      showToast(`Checked out ${label}`, 'success');
      ok = true;
    } catch (e) {
      const msg = errorMessage(e);
      if (isCheckoutBlockedByChanges(msg)) blocked = msg;
      else toastError(e, 'Checkout failed');
    }
  });
  if (blocked === null) return ok;
  const choice = await confirmChoice({
    title: `Local changes block checking out ${label}`,
    message: `Stash them first? "Bring them along" re-applies them on ${label}; "Leave them stashed" keeps them under Stashes for later.`,
    detail: blocked,
    confirmLabel: 'Stash and bring them along',
    extraLabel: 'Leave them stashed',
  });
  if (choice === 'cancel') return false;
  const bringChanges = choice === 'confirm';
  await exclusive(repoId, 'checkout', async () => {
    try {
      const warning = await invoke<string | null>('cmd_checkout_with_stash', { repoId, refName, bringChanges });
      if (warning) showToast(`Checked out ${label}; your changes stay stashed`, 'info', warning);
      else showToast(`Checked out ${label}`, 'success', bringChanges ? 'Your changes came along' : 'Your changes are under Stashes');
      ok = true;
    } catch (e) {
      toastError(e, 'Checkout failed');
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

export const MISSING_FOLDER = 'The repository folder was not found';

const repoName = (repoId: string) => openRepos().find(r => r.id === repoId)?.name;

/** Sync op on `repo` (default: the active one) under the repository lock. */
function syncOp(
  op: SyncOp,
  fn: (repoId: string, branch: string) => Promise<void>,
  repo: ManagedRepo | null = getActiveRepo(),
): Promise<boolean> {
  if (!repo) return Promise.resolve(false);
  // Shortcuts and the status bar reach here too: nothing to sync without the folder.
  if (repo.missing) {
    showToast(MISSING_FOLDER, 'warn', repo.path);
    return Promise.resolve(false);
  }
  return exclusive(repo.id, op, () => fn(repo.id, repo.branch));
}

export function runFetch(): Promise<boolean> {
  return syncOp('fetch', async (repoId) => {
    try {
      await withBackgroundNotice('Fetch', repoName(repoId), () => invoke('cmd_fetch', { repoId, remote: null, interactive: true }));
      const r = await refreshedRepo(repoId);
      showToast(appSettings().fetch_all_remotes ? 'Fetched all remotes' : `Fetched ${DEFAULT_REMOTE}`, 'success', r ? syncSummary(r.ahead, r.behind) : undefined);
    } catch (e) {
      toastError(e, 'Fetch failed');
    }
  });
}

/** Fetches every remote (with the prune setting), whatever "Fetch all remotes" says. */
export function runFetchAll(): Promise<boolean> {
  return syncOp('fetch', async (repoId) => {
    try {
      await withBackgroundNotice('Fetch', repoName(repoId), () => invoke('cmd_fetch', { repoId, remote: null, all: true, interactive: true }));
      const r = await refreshedRepo(repoId);
      showToast('Fetched all remotes', 'success', r ? syncSummary(r.ahead, r.behind) : undefined);
    } catch (e) {
      toastError(e, 'Fetch failed');
    }
  });
}

export const PULL_MODE_LABELS: Record<PullMode, string> = { 'ff-only': 'fast-forward only', merge: 'merge', rebase: 'rebase' };

/** Pull with `mode`, default: the repository's pull mode, else the "Default pull mode" setting (also used by the status bar). */
export function runPull(opts: { mode?: PullMode } = {}): Promise<boolean> {
  return syncOp('pull', async (repoId, branch) => {
    try {
      const mode = opts.mode ?? effectiveSettings(repoId).pull_mode;
      const report = await withBackgroundNotice('Pull', repoName(repoId), () =>
        invoke<{ lfs_warning: string | null; warning: string | null }>('cmd_pull', { repoId, remote: null, mode, interactive: true }));
      const [r, upstream] = await Promise.all([refreshedRepo(repoId), upstreamOf(repoId, branch)]);
      showToast(`Pulled ${upstream}${mode === 'merge' ? '' : ` (${PULL_MODE_LABELS[mode]})`}`, 'success', r ? syncSummary(r.ahead, r.behind) : undefined);
      if (report.warning) showToast('Pulled, with a warning', 'warn', report.warning);
      if (report.lfs_warning) showToast('Git LFS objects were not downloaded', 'warn', 'Use Pull in the LFS section of the sidebar to retry.', report.lfs_warning);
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
      await withBackgroundNotice('Push', repoName(repoId), () =>
        invoke('cmd_push', { repoId, remote: null, branch: null, force: opts.force ? true : null, interactive: true }));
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
        await withBackgroundNotice('Push', repoName(repoId), () => invoke('cmd_push', { repoId, remote: DEFAULT_REMOTE, branch, force: null, interactive: true }));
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

/** What the undone operation is called: a reflog message for HEAD operations, already a sentence for the others. */
export function undoSummary(plan: Pick<UndoPlan, 'kind' | 'operation'>): string {
  return !plan.kind || plan.kind === 'head' ? describeReflogEntry(plan.operation) : plan.operation;
}

/** Sentence above the detail of the undo confirmation. */
export function undoMessage(plan: Pick<UndoPlan, 'kind' | 'requires_stash'>, branch: string): string {
  switch (plan.kind) {
    case 'discard': return 'This puts the discarded changes back in your working tree:';
    case 'delete-branch': return 'This brings the deleted branch back:';
    case 'remove-remote': return 'This adds the removed remote back:';
    default: {
      const move = `This moves ${branch || 'HEAD'} back to the state before:`;
      return plan.requires_stash ? `Your local changes would be overwritten, so they are stashed first (see Stashes). ${move}` : move;
    }
  }
}

interface UndoInfo { detail: string | undefined; summary: string; stashFirst: boolean; kind: string; message: string }

/** Confirmation text for undo: the backend plan when available, else the last reflog entry. */
async function describeUndo(repo: ManagedRepo): Promise<UndoInfo | null> {
  try {
    const plan = await invoke<UndoPlan>('cmd_describe_undo', { repoId: repo.id });
    if (!plan.can_undo) {
      showToast('Nothing to undo', 'info', plan.description || undefined);
      return null;
    }
    const summary = undoSummary(plan);
    return {
      detail: plan.kind && plan.kind !== 'head' || !plan.target_sha ? undefined : `Back to ${plan.target_sha.slice(0, 7)}`,
      summary,
      stashFirst: !!plan.requires_stash,
      kind: plan.kind ?? 'head',
      message: [undoSentence(plan.description) ?? undoMessage(plan, repo.branch), plan.requires_stash ? 'Your local changes are stashed first (see Stashes).' : null].filter(Boolean).join('\n'),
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
    detail: `Back to ${last.sha.slice(0, 7)}`,
    summary: describeReflogEntry(last.message),
    stashFirst: false,
    kind: 'head',
    message: undoMessage({ kind: 'head' }, repo.branch),
  };
}

export function runUndo(): Promise<boolean> {
  const repo = getActiveRepo();
  if (!repo || isRepoBusy(repo.id)) return Promise.resolve(false);
  return (async () => {
    const info = await describeUndo(repo);
    if (!info) return false;
    const ok = await confirm({
      title: `Undo ${info.summary}?`,
      message: info.message,
      detail: info.detail,
      confirmLabel: info.stashFirst ? 'Stash and undo' : 'Undo',
    });
    if (!ok) return false;
    return syncOp('undo', async (repoId) => {
      try {
        await invoke('cmd_undo_last_operation', { repoId, stashFirst: info.stashFirst || null });
        showToast('Undone', 'success', info.stashFirst ? `${info.summary} — your local changes are in the stash list` : info.summary);
      } catch (e) {
        toastError(e, 'Undo failed');
      }
    }, repo);
  })();
}

/** Redo button: disabled (with the reason as its label) unless the backend can redo. */
export function redoButtonState(plan: RedoPlan | null | undefined): { blocked: boolean; label: string } {
  if (!plan) return { blocked: true, label: 'Redo' };
  if (!plan.can_redo) return { blocked: true, label: `Nothing to redo${plan.description && plan.description !== 'Nothing to redo' ? ` — ${plan.description}` : ''}` };
  return { blocked: false, label: `Redo: ${plan.description}` };
}

/** Restores the state before the last Undo (no confirmation: Undo goes back again). */
export function runRedo(): Promise<boolean> {
  const repo = getActiveRepo();
  if (!repo || isRepoBusy(repo.id)) return Promise.resolve(false);
  return (async () => {
    let plan: RedoPlan;
    try {
      plan = await invoke<RedoPlan>('cmd_describe_redo', { repoId: repo.id });
    } catch (e) {
      toastError(e, 'Redo failed');
      return false;
    }
    if (!plan.can_redo) { showToast('Nothing to redo', 'info', plan.description !== 'Nothing to redo' ? plan.description : undefined); return false; }
    return syncOp('redo', async (repoId) => {
      try {
        await invoke('cmd_redo', { repoId });
        showToast('Redone', 'success', describeReflogEntry(plan.operation));
      } catch (e) {
        toastError(e, 'Redo failed');
      }
    }, repo);
  })();
}
