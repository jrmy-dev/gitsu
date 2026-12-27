import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { activeRepoId, getActiveRepo, notifyRepoChanged, openRepos, refreshRepoStatus, type ManagedRepo } from './stores/repoStore';
import { showToast } from './components/Toast';
import { confirm, confirmChoice } from './components/ConfirmDialog';
import { refLabel, undoSentence } from './utils/dialogCopy';
import { appSettings, openModal, type PullMode } from './stores/appStore';
import { effectiveSettings } from './stores/repoSettings';
import { withBackgroundNotice } from './utils/notifications';
import { detectRepoState } from './components/RepoStateBanner';
import { errorMessage, plainGitError, REJECTED_PUSH, toastError } from './utils/errorHandler';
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
  return syncOp('fetch', async (repoId, branch) => {
    try {
      await withBackgroundNotice('Fetch', repoName(repoId), () => invoke('cmd_fetch', { repoId, remote: null, interactive: true }));
      const r = await refreshedRepo(repoId);
      // With no remote given, the backend fetches the branch's upstream remote, else origin: name the one fetched.
      const all = appSettings().fetch_all_remotes;
      const remote = all ? '' : (await upstreamOf(repoId, branch)).split('/')[0] || DEFAULT_REMOTE;
      showToast(all ? 'Fetched all remotes' : `Fetched ${remote}`, 'success', r ? syncSummary(r.ahead, r.behind) : undefined);
    } catch (e) {
      toastError(e, 'Fetch failed', { action: { label: 'Retry', run: () => void runFetch() } });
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
        showToast(`Nothing to pull for ${branch}`, 'warn', `${branch} has no branch on the remote yet: push it first.`);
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
    // Name what is overwritten: the branch in the title, its upstream in the body.
    const upstream = await upstreamOf(repo.id, repo.branch);
    const remote = upstream.split('/')[0] || DEFAULT_REMOTE;
    const ok = await confirm({
      title: `Force push “${repo.branch}” to ${remote}?`,
      message: `Your local history replaces ${upstream}.\nThe push is refused if someone else pushed in the meantime. The commits you replace leave ${upstream}; clones that already fetched them keep them.`,
      confirmLabel: 'Force push',
      dangerConfirm: true,
    });
    if (!ok) return false;
  }
  let publish: { branch: string; remote: string } | null = null;
  const done = await syncOp('push', async (repoId, branch) => {
    try {
      await withBackgroundNotice('Push', repoName(repoId), () =>
        invoke('cmd_push', { repoId, remote: null, branch: null, force: opts.force ? true : null, interactive: true }));
      const upstream = await upstreamOf(repoId, branch);
      showToast(`${opts.force ? 'Force-pushed' : 'Pushed'} ${branch} to ${upstream}`, 'success');
    } catch (e) {
      const msg = errorMessage(e);
      if (!isMissingUpstreamError(msg)) {
        // A rejected push has one obvious next step: offer it in place.
        const rejected = plainGitError(msg) === REJECTED_PUSH;
        toastError(e, 'Push failed', rejected ? { action: { label: 'Pull', run: () => void runPull() } } : undefined);
        return;
      }
      // The branch's configured push remote, else the only remote, else origin (resolved by the backend).
      const remote = await invoke<string>('cmd_publish_remote', { repoId, branch }).catch(() => DEFAULT_REMOTE);
      publish = { branch, remote };
    }
  }, repo);
  // Asked outside the repository lock: nothing reads as "Pushing…" (with a Cancel) while only the question is open.
  const pub = publish as { branch: string; remote: string } | null;
  if (!pub || !repo) return done;
  const { branch, remote } = pub;
  const ok = await confirm({
    title: `Publish “${branch}” to ${remote}?`,
    message: `${refLabel(branch)} has no upstream. It is pushed to ${remote} and tracks ${remote}/${branch}.`,
    confirmLabel: 'Publish branch',
  });
  if (!ok) return done;
  return syncOp('push', async (repoId) => {
    try {
      await withBackgroundNotice('Push', repoName(repoId), () => invoke('cmd_push', { repoId, remote, branch, force: null, interactive: true }));
      showToast(`Published ${branch} to ${remote}`, 'success');
    } catch (e2) {
      toastError(e2, 'Push failed');
    }
  }, repo);
}

/**
 * Human description of a HEAD reflog entry ("commit: feat: x" -> "Commit “feat: x”"), worded as a noun phrase
 * so it also reads after "Undo" ("reset: moving to HEAD~1" -> "Reset to HEAD~1").
 */
export function describeReflogEntry(message: string): string {
  const m = message.match(/^([^:]+):\s*(.*)$/s);
  if (!m) return message || 'Unknown operation';
  const [, kind, rest] = m;
  const k = kind.trim();
  const body = rest.trim();
  if (/^commit \(amend\)$/.test(k)) return `Amend of “${body}”`;
  if (/^commit \(merge\)$/.test(k)) return `Merge commit “${body}”`;
  if (/^commit/.test(k)) return `Commit “${body}”`;
  if (k === 'checkout') return body.replace(/^moving from .+ to (.+)$/, 'Checkout of $1');
  if (/^merge/.test(k)) return `Merge ${k.replace(/^merge\s*/, '')}${body ? ` (${body})` : ''}`.trim();
  // Git writes "reset: moving to X"; Gitsu's branch reset writes "reset: moving <branch> to X".
  if (/^reset/.test(k)) { const to = body.match(/^moving (?:\S+ )?to (.+)$/)?.[1]; return to ? `Reset to ${to}` : `Reset (${body})`; }
  // The source sits in the kind ("pull origin main: Fast-forward"), after any flags; libgit2 pulls write plain "pull".
  if (/^pull/.test(k)) { const from = k.replace(/^pull\b/, '').replace(/\s--?\S+/g, '').replace(/\s*\([^)]*\)$/, '').trim(); return from ? `Pull from ${from}` : 'Pull'; }
  if (/^rebase/.test(k)) return `Rebase (${body})`;
  if (/^cherry-pick/.test(k)) return `Cherry-pick “${body}”`;
  return `${k}: ${body}`;
}

/** What the undone operation is called: a reflog message for HEAD operations, already a sentence for the others. */
export function undoSummary(plan: Pick<UndoPlan, 'kind' | 'operation'>): string {
  return !plan.kind || plan.kind === 'head' ? describeReflogEntry(plan.operation) : plan.operation;
}

/** Why Undo is refused, or null. The backend's refusal is already a sentence ("Nothing to undo…", "Cannot undo: …"): shown as is, never prefixed. */
export function undoBlockedReason(plan: Pick<UndoPlan, 'can_undo' | 'description'> | null | undefined): string | null {
  return plan && !plan.can_undo ? (plan.description || 'Nothing to undo') : null;
}

/** The body of the undo confirmation: one sentence per kind, naming the target commit when the plan knows it. */
export function undoMessage(plan: Pick<UndoPlan, 'kind' | 'requires_stash'>, branch: string, targetSha?: string | null): string {
  switch (plan.kind) {
    case 'discard': return 'This puts the discarded changes back in your working tree.';
    case 'delete-branch': return 'This brings the deleted branch back.';
    case 'remove-remote': return 'This adds the removed remote back.';
    default: {
      const where = targetSha ? targetSha.slice(0, 7) : 'the state before the last operation';
      const move = `This moves ${branch || 'HEAD'} back to ${where}.`;
      return plan.requires_stash ? `Your local changes would be overwritten, so they are stashed first; find them under Stashes. ${move}` : move;
    }
  }
}

interface UndoInfo { detail: string | undefined; summary: string; stashFirst: boolean; kind: string; message: string }

/** Confirmation text for undo: the backend plan when available, else the last reflog entry. */
async function describeUndo(repo: ManagedRepo): Promise<UndoInfo | null> {
  try {
    const plan = await invoke<UndoPlan>('cmd_describe_undo', { repoId: repo.id });
    if (!plan.can_undo) {
      // A refusal ("Cannot undo: a merge is in progress…") is not an empty history: the title says which one it is.
      const title = !plan.description || plan.description.startsWith('Nothing') ? 'Nothing to undo' : 'Cannot undo';
      showToast(title, 'info', plan.description && plan.description !== title ? plan.description : undefined);
      return null;
    }
    const summary = undoSummary(plan);
    const sentence = undoSentence(plan.description);
    return {
      // The sentence already names the target commit: a "Back to <sha>" box only repeated it.
      detail: undefined,
      summary,
      stashFirst: !!plan.requires_stash,
      kind: plan.kind ?? 'head',
      // undoMessage gets the plan without requires_stash: the stash line is added once, below.
      message: [sentence ?? undoMessage({ kind: plan.kind }, repo.branch, plan.target_sha), plan.requires_stash ? 'Your local changes are stashed first; find them under Stashes.' : null].filter(Boolean).join('\n'),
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
  // The entry's SHA is where HEAD is now, not where Undo goes back to: the sentence names no commit.
  return {
    detail: undefined,
    summary: describeReflogEntry(last.message),
    stashFirst: false,
    kind: 'head',
    message: undoMessage({ kind: 'head' }, repo.branch),
  };
}

const GERUND: Record<string, string> = { Discard: 'Discarding', Delete: 'Deleting', Remove: 'Removing' };

/**
 * The undone operation as a noun phrase. The backend names non-HEAD operations with a bare verb ("Delete branch 'x'",
 * "Remove remote 'x'", "Discard changes to 2 files"): "Undo delete branch" did not parse, so the verb becomes a
 * gerund, and refs get the curly quotes undoSentence uses. Only those shapes: a commit subject may contain apostrophes.
 */
export function undoSummaryText(summary: string): string {
  return summary
    .replace(/^(Delete branch|Remove remote) '(.+)'$/, '$1 “$2”')
    .replace(/^(Discard|Delete|Remove) /, (_, verb: string) => `${GERUND[verb]} `);
}

/**
 * The undo confirmation title. The summary is a noun phrase, lower-cased mid-sentence ("Undo commit “x”?",
 * "Undo deleting branch “x”?"), except a reset, which names the branch instead of Git's "reset to HEAD"
 * ("Undo the reset of “main” to HEAD~1?").
 */
export function undoTitle(summary: string, branch: string): string {
  const reset = summary.match(/^Reset to (.+)$/)?.[1];
  if (reset && branch) return reset === 'HEAD' ? `Undo the reset of “${branch}”?` : `Undo the reset of “${branch}” to ${reset}?`;
  const text = undoSummaryText(summary);
  return `Undo ${text.charAt(0).toLowerCase()}${text.slice(1)}?`;
}

export function runUndo(): Promise<boolean> {
  const repo = getActiveRepo();
  if (!repo || isRepoBusy(repo.id)) return Promise.resolve(false);
  return (async () => {
    const info = await describeUndo(repo);
    if (!info) return false;
    const ok = await confirm({
      title: undoTitle(info.summary, repo.branch),
      message: info.message,
      detail: info.detail,
      confirmLabel: info.stashFirst ? 'Stash and undo' : 'Undo',
    });
    if (!ok) return false;
    return syncOp('undo', async (repoId) => {
      try {
        await invoke('cmd_undo_last_operation', { repoId, stashFirst: info.stashFirst || null });
        showToast('Undone', 'success', info.stashFirst ? `${undoSummaryText(info.summary)}: your local changes are in the stash list` : undoSummaryText(info.summary));
      } catch (e) {
        toastError(e, 'Undo failed');
      }
    }, repo);
  })();
}

/** Redo button: disabled (with the reason as its label) unless the backend can redo. */
export function redoButtonState(plan: RedoPlan | null | undefined): { blocked: boolean; label: string } {
  if (!plan) return { blocked: true, label: 'Redo' };
  // The backend's reasons start with "Cannot redo:": after "Nothing to redo:" only the reason is left.
  const reason = plan.description && plan.description !== 'Nothing to redo' ? plan.description.replace(/^Cannot redo:\s*/, '') : '';
  if (!plan.can_redo) return { blocked: true, label: `Nothing to redo${reason ? `: ${reason}` : ''}` };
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
