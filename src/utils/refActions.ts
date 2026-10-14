// Branch, remote and tag actions shared by the sidebar, the toolbar, the graph's ref menus and
// the command palette. Each runs under the repository lock and toasts its outcome.
import { invoke } from '@tauri-apps/api/core';
import { exclusive, openConflictsIfNeeded, runRepoAction } from '../gitActions';
import { showToast } from '../components/Toast';
import { errorMessage, toastError } from './errorHandler';
import { confirm } from '../components/ConfirmDialog';
import { deletionSummary, planBranchDeletion, type BranchDeleteInfo } from './branchDeletion';
import { appSettings, openModal } from '../stores/appStore';
import { openExternal } from './external';
import type { BranchInfo, CommitDetailsInfo, MergeResult, RebaseResult } from '../types';
import { summarizeOutcomes, type RemoteInfo, type RemoteOutcome } from './remotes';
import { parseRemoteUrl, splitRemoteBranch } from './shellUtils';
import { predictionNote, type ConflictPrediction } from './conflictPrediction';
import { withBackgroundNotice } from './notifications';

/** Branches and remotes of a repository, loaded on demand by menus and palette entries. */
export interface RefContext { branches: BranchInfo[]; remotes: RemoteInfo[] }

/** One failing list must not blank the other. */
export async function loadRefContext(repoId: string): Promise<RefContext> {
  const [branches, remotes] = await Promise.allSettled([
    invoke<BranchInfo[]>('cmd_list_branches', { repoId }),
    invoke<RemoteInfo[]>('cmd_get_remotes', { repoId }),
  ]);
  return {
    branches: (branches.status === 'fulfilled' && branches.value) || [],
    remotes: (remotes.status === 'fulfilled' && remotes.value) || [],
  };
}

/** Opens the remote dialog: edits `remote`, or adds a new one without it. */
export function openRemoteDialog(existing: string[], remote?: RemoteInfo): void {
  openModal('remote', remote ? { remote, existing } : { existing });
}

/** Removes a remote after a confirmation (when those are on); nothing is deleted on the server. */
export async function removeRemote(repoId: string, remote: string, branchCount: number): Promise<boolean> {
  const ok = !appSettings().confirm_destructive_ops || await confirm({
    title: 'Remove remote',
    message: `Remove remote ${remote}? Its ${branchCount} remote branch${branchCount === 1 ? '' : 'es'} disappear from this repository and local branches tracking it lose their upstream. Nothing is deleted on the server.`,
    confirmLabel: 'Remove remote',
    dangerConfirm: true,
  });
  if (!ok) return false;
  return runRepoAction(repoId, () => invoke('cmd_remove_remote', { repoId, name: remote }), `Removed remote ${remote}`, 'Remove remote failed');
}

/** The service a remote's repository can be forked on (not Bitbucket), or null. */
export function forkService(remote: RemoteInfo | undefined): 'GitHub' | 'GitLab' | null {
  const hosted = remote ? parseRemoteUrl(remote.url) : null;
  if (!hosted || hosted.provider === 'bitbucket') return null;
  return hosted.provider === 'github' ? 'GitHub' : 'GitLab';
}

export function openForkDialog(remote: RemoteInfo, existing: string[]): void {
  openModal('fork', { remoteUrl: remote.url, existing });
}

/** Opens the merge dialog into the current branch, optionally preselecting the source and squash. */
export function openMergeDialog(fromBranch?: string, squash = false): void {
  openModal('merge', { ...(fromBranch ? { fromBranch } : {}), ...(squash ? { squash } : {}) });
}

/**
 * Rebases the checked-out branch onto `onto` after a confirmation that includes the conflict
 * prediction when it is enabled. Conflicts open the resolver.
 */
export async function rebaseCurrentOnto(repoId: string, onto: string, current: string, repoName?: string): Promise<boolean> {
  const prediction = appSettings().conflict_prediction
    ? await invoke<ConflictPrediction>('cmd_predict_conflicts', { repoId, target: onto }).catch(() => null)
    : null;
  const note = predictionNote(prediction, 'rebase');
  const ok = await confirm({
    title: 'Rebase branch',
    message: `Rebase ${current} onto ${onto}? Commits of ${current} will be rewritten.${note ? ` ${note}` : ''}`,
    confirmLabel: 'Rebase',
  });
  if (!ok) return false;
  let done = false;
  await exclusive(repoId, 'rebase', async () => {
    try {
      const res = await withBackgroundNotice('Rebase', repoName, () => invoke<RebaseResult>('cmd_rebase', { repoId, ontoBranch: onto }));
      if (res.success) {
        showToast(`Rebased ${current} onto ${onto}`, 'success');
        done = true;
      } else {
        showToast('Rebase stopped on conflicts', 'warn', `${res.conflicts.length} conflicted file${res.conflicts.length === 1 ? '' : 's'} — resolve them to continue.`);
        openModal('conflicts');
      }
    } catch (e) {
      if (!(await openConflictsIfNeeded(repoId))) toastError(e, 'Rebase failed');
    }
  });
  return done;
}

/**
 * Merges `from` into the checked-out branch after a confirmation that includes the conflict
 * prediction when it is enabled. Conflicts open the resolver.
 */
export async function mergeIntoCurrent(repoId: string, from: string, current: string, repoName?: string): Promise<boolean> {
  const prediction = appSettings().conflict_prediction
    ? await invoke<ConflictPrediction>('cmd_predict_conflicts', { repoId, target: from }).catch(() => null)
    : null;
  const note = predictionNote(prediction, 'merge');
  const ok = await confirm({ title: 'Merge branch', message: `Merge ${from} into ${current}?${note ? ` ${note}` : ''}`, confirmLabel: 'Merge' });
  if (!ok) return false;
  let done = false;
  await exclusive(repoId, 'merge', async () => {
    try {
      const res = await withBackgroundNotice('Merge', repoName, () => invoke<MergeResult>('cmd_merge', { repoId, fromBranch: from, commitMessage: null }));
      if (res.success) {
        showToast(`Merged ${from} into ${current}`, 'success', res.message || undefined);
        done = true;
      } else {
        showToast('Merge stopped on conflicts', 'warn', `${res.conflicts.length} conflicted file${res.conflicts.length === 1 ? '' : 's'} — resolve them to continue.`);
        openModal('conflicts');
      }
    } catch (e) {
      if (!(await openConflictsIfNeeded(repoId))) toastError(e, 'Merge failed');
    }
  });
  return done;
}

/** Deletes a remote branch (`origin/feature`) on its remote, after a confirmation when those are on. */
export async function deleteRemoteBranch(repoId: string, fullName: string, remoteNames: readonly string[]): Promise<boolean> {
  const { remote, branch } = splitRemoteBranch(fullName, remoteNames);
  const ok = !appSettings().confirm_destructive_ops || await confirm({
    title: 'Delete remote branch',
    message: `Delete ${branch} on ${remote}? This removes it for everyone using that remote.`,
    confirmLabel: 'Delete on remote',
    dangerConfirm: true,
  });
  if (!ok) return false;
  return runRepoAction(
    repoId,
    () => invoke('cmd_delete_remote_branch', { repoId, remote, branch, interactive: true }),
    `Deleted ${fullName}`, 'Delete remote branch failed',
  );
}

/** Per-remote choices of a menu: the first few remotes one by one, then every remote (null) when there are several. */
export function remoteChoices(names: readonly string[], max = 4): (string[] | null)[] {
  const list: (string[] | null)[] = names.slice(0, max).map(r => [r]);
  if (names.length > 1) list.push(null);
  return list;
}

export interface FastForwardResult {
  moved: boolean;
  from: string;
  to: string;
  checked_out: boolean;
}

/**
 * Moves `branch` to `target` (default: its upstream) when that is a fast-forward. A branch that
 * is not checked out only has its ref moved; the checked-out one is updated like a pull.
 */
export async function fastForwardBranch(repoId: string, branch: string, target?: string): Promise<boolean> {
  let ok = false;
  await exclusive(repoId, 'fast-forward', async () => {
    try {
      const r = await invoke<FastForwardResult>('cmd_fast_forward_branch', { repoId, branch, target: target ?? null });
      showToast(r.moved ? `Fast-forwarded ${branch}` : `${branch} is up to date`, r.moved ? 'success' : 'info', r.moved ? `${r.from} → ${r.to}` : undefined);
      ok = true;
    } catch (e) {
      toastError(e, 'Fast-forward failed');
    }
  });
  return ok;
}

/** Sets (`"origin/main"`) or removes (`null`) the upstream of a local branch. */
export function setUpstream(repoId: string, branch: string, upstream: string | null): Promise<boolean> {
  return runRepoAction(
    repoId,
    () => invoke('cmd_set_upstream', { repoId, branch, upstream }),
    upstream ? `${branch} now tracks ${upstream}` : `${branch} no longer tracks an upstream`,
    'Could not change the upstream',
  );
}

/** Opens the upstream dialog for a local branch. */
export function openUpstreamDialog(branch: BranchInfo): void {
  openModal('upstream', { branch: branch.name, current: branch.upstream ?? null });
}

/** Whether "Fast-forward to upstream" applies: behind it and nothing of its own. */
export function canFastForward(b: BranchInfo): boolean {
  return b.is_local && !!b.upstream && (b.behind ?? 0) > 0 && (b.ahead ?? 0) === 0;
}

/** Pushes `branch` (default: the checked-out one) to every remote, under the repository lock. */
export async function pushToAllRemotes(repoId: string, branch: string | null = null): Promise<boolean> {
  let ok = false;
  await exclusive(repoId, 'push', async () => {
    try {
      const outcomes = await invoke<RemoteOutcome[]>('cmd_push_all_remotes', { repoId, branch, interactive: true });
      const s = summarizeOutcomes(outcomes, 'Pushed to');
      ok = s.ok;
      showToast(s.title, s.ok ? 'success' : 'warn', s.detail);
    } catch (e) {
      toastError(e, 'Push failed');
    }
  });
  return ok;
}

/** Opens the "Push to…" dialog (remote, remote branch name, upstream). */
export function openPushDialog(branch: string | null = null): void {
  openModal('push-to', { branch });
}

/**
 * Deletes several local branches (and, with `withRemote`, their upstream branches on the
 * remote) after a summary confirmation. Unmerged branches need a second, force confirmation;
 * the checked-out branch and branches checked out in another worktree are never deleted.
 */
export async function deleteBranches(repoId: string, names: string[], withRemote: boolean): Promise<void> {
  let infos: BranchDeleteInfo[];
  try {
    infos = await invoke<BranchDeleteInfo[]>('cmd_branch_delete_info', { repoId, names });
  } catch (e) {
    toastError(e, 'Delete failed');
    return;
  }
  const plan = planBranchDeletion(infos, withRemote);
  if (!plan.deletable.length) {
    showToast('Nothing to delete', 'warn', deletionSummary(plan));
    return;
  }
  const n = plan.deletable.length;
  const ok = await confirm({
    title: `Delete ${n} branch${n === 1 ? '' : 'es'}?`,
    message: plan.remote.length
      ? `The local branches and ${plan.remote.length} branch${plan.remote.length === 1 ? '' : 'es'} on their remote are deleted. Deleting on a remote affects everyone using it.`
      : 'The local branches are deleted; branches on remotes are kept.',
    detail: deletionSummary(plan),
    confirmLabel: 'Delete',
    dangerConfirm: true,
  });
  if (!ok) return;
  let force = false;
  if (plan.unmerged.length) {
    force = await confirm({
      title: 'Branches not fully merged',
      message: `${plan.unmerged.length} branch${plan.unmerged.length === 1 ? ' has' : 'es have'} commits that are not merged anywhere${withRemote ? ' (locally or on the remote)' : ''}. Force delete ${plan.unmerged.length === 1 ? 'it' : 'them'}? Those commits may be lost. Cancel keeps ${plan.unmerged.length === 1 ? 'it' : 'them'} and deletes the others.`,
      detail: plan.unmerged.join('\n'),
      confirmLabel: 'Force delete',
      dangerConfirm: true,
    });
  }
  await exclusive(repoId, 'delete', async () => {
    const deleted: string[] = [];
    const failures: string[] = [];
    for (const info of plan.deletable) {
      if (plan.unmerged.includes(info.name) && !force) continue;
      try {
        await invoke('cmd_delete_branch', { repoId, name: info.name, force: info.unmerged });
        deleted.push(info.name);
      } catch (e) {
        failures.push(`${info.name}: ${errorMessage(e)}`);
        continue;
      }
      if (withRemote && info.remote_branch) {
        const [remote, branch] = info.remote_branch;
        try {
          await invoke('cmd_delete_remote_branch', { repoId, remote, branch, interactive: true });
          deleted.push(`${remote}/${branch}`);
        } catch (e) {
          failures.push(`${remote}/${branch}: ${errorMessage(e)}`);
        }
      }
    }
    if (!deleted.length && !failures.length) showToast('Nothing deleted', 'info');
    else if (failures.length) showToast(`${failures.length} deletion${failures.length === 1 ? '' : 's'} failed`, 'warn', [...failures, ...(deleted.length ? [`Deleted: ${deleted.join(', ')}`] : [])].join('\n'));
    else showToast(`Deleted ${deleted.length === 1 ? deleted[0] : `${deleted.length} branches`}`, 'success', deleted.length > 1 ? deleted.join(', ') : undefined);
  });
}

export interface RemoteCheckoutStatus {
  local: string;
  local_exists: boolean;
  same: boolean;
  ahead: number;
  behind: number;
  unpushed: string[];
  is_head: boolean;
}

/**
 * Checks out a remote branch (`origin/feature`): through its local branch when that one points
 * at the same commit (or creates it), otherwise asks how to reconcile them.
 */
/** Resolves true when the branch was checked out here (false also when a choice dialog opened). */
export async function checkoutRemoteBranch(repoId: string, remoteBranch: string, localNames: string[]): Promise<boolean> {
  let st: RemoteCheckoutStatus;
  try {
    st = await invoke<RemoteCheckoutStatus>('cmd_remote_checkout_status', { repoId, remoteBranch });
  } catch (e) {
    toastError(e, 'Checkout failed');
    return false;
  }
  if (st.local_exists && !st.same) {
    openModal('diverged-checkout', { remoteBranch, status: st, existing: localNames });
    return false;
  }
  if (st.is_head) return false;
  return runRepoAction(repoId, () => invoke('cmd_checkout', { repoId, refName: st.local_exists ? st.local : remoteBranch }), `Checked out ${st.local}`, 'Checkout failed');
}

async function runOnRemotes(repoId: string, op: string, cmd: string, args: Record<string, unknown>, done: string, failTitle: string): Promise<boolean> {
  let ok = false;
  await exclusive(repoId, op, async () => {
    try {
      const outcomes = await invoke<RemoteOutcome[]>(cmd, { repoId, ...args, interactive: true });
      const s = summarizeOutcomes(outcomes, done);
      ok = s.ok;
      showToast(s.title, s.ok ? 'success' : 'warn', s.detail);
    } catch (e) {
      toastError(e, failTitle);
    }
  });
  return ok;
}

/** Pushes tag `tag` to `remotes` (null: every remote). */
export function pushTagToRemotes(repoId: string, tag: string, remotes: string[] | null): Promise<boolean> {
  return runOnRemotes(repoId, 'push', 'cmd_push_tag_remotes', { tag, remotes }, `Pushed ${tag} to`, 'Push tag failed');
}

/** Deletes tag `tag` on `remotes` (null: every remote) after a confirmation; the local tag stays. */
export async function deleteTagOnRemotes(repoId: string, tag: string, remotes: string[] | null, remoteNames: string[]): Promise<boolean> {
  const where = remotes ?? remoteNames;
  const ok = !appSettings().confirm_destructive_ops || await confirm({
    title: 'Delete remote tag',
    message: `Delete tag ${tag} on ${where.join(', ')}? It disappears for everyone using ${where.length === 1 ? 'that remote' : 'those remotes'}. The local tag is kept.`,
    confirmLabel: 'Delete on remote',
    dangerConfirm: true,
  });
  if (!ok) return false;
  return runOnRemotes(repoId, 'push', 'cmd_delete_tag_remotes', { tag, remotes }, `Deleted ${tag} on`, 'Delete remote tag failed');
}

/** Opens the message view / editor of a tag. */
export function openTagMessage(name: string): void {
  openModal('tag-message', { name });
}

export type LinkTarget =
  | { kind: 'repo' }
  | { kind: 'commit'; sha: string }
  | { kind: 'branch'; name: string }
  | { kind: 'tag'; name: string }
  | { kind: 'file'; rev: string; path: string; start: number | null; end: number | null };

/** Link of a local branch on its upstream's service; null without an upstream (nothing to link to). */
export function branchLink(b: BranchInfo, remoteNames: readonly string[]): { target: LinkTarget; remote: string | null } | null {
  if (!b.is_local || !b.upstream) return null;
  const up = splitRemoteBranch(b.upstream, remoteNames);
  return { target: { kind: 'branch', name: up.branch }, remote: up.remote || null };
}

/** Link of a remote branch (`origin/feature`) on that remote's service. */
export function remoteBranchLink(fullName: string, remoteNames: readonly string[]): { target: LinkTarget; remote: string | null } {
  const { remote, branch } = splitRemoteBranch(fullName, remoteNames);
  return { target: { kind: 'branch', name: branch }, remote: remote || null };
}

/** SHA of the checked-out commit (also when HEAD is detached), or null (error toasted). */
export async function headCommitSha(repoId: string): Promise<string | null> {
  try {
    const branches = await invoke<BranchInfo[]>('cmd_list_branches', { repoId });
    const head = branches?.find(b => b.is_local && b.is_head);
    if (head) return head.target_sha;
    return (await invoke<CommitDetailsInfo>('cmd_get_commit_details', { repoId, sha: 'HEAD' }))?.sha ?? null;
  } catch (e) {
    toastError(e, 'No current commit');
    return null;
  }
}

/** The web link of `target` on the remote's hosting service, or null (error toasted). */
export async function hostingLink(repoId: string, target: LinkTarget, remote: string | null = null): Promise<string | null> {
  try {
    return await invoke<string>('cmd_hosting_link', { repoId, target, remote });
  } catch (e) {
    toastError(e, 'No link available');
    return null;
  }
}

export async function copyHostingLink(repoId: string, target: LinkTarget, remote: string | null = null): Promise<void> {
  const url = await hostingLink(repoId, target, remote);
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    showToast('Link copied', 'success', url);
  } catch (e) {
    toastError(e, 'Copy failed');
  }
}

export async function openHostingLink(repoId: string, target: LinkTarget, remote: string | null = null): Promise<void> {
  const url = await hostingLink(repoId, target, remote);
  if (url) await openExternal(url);
}

/** 1-based first and last line of the text selected inside `el` (null when nothing is selected there). */
export function selectedLines(el: HTMLElement | undefined): { start: number; end: number } | null {
  const sel = typeof window !== 'undefined' ? window.getSelection() : null;
  if (!el || !sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return null;
  const before = (node: Node, offset: number) => {
    const r = document.createRange();
    r.setStart(el, 0);
    r.setEnd(node, offset);
    return r.toString();
  };
  const start = before(range.startContainer, range.startOffset).split('\n').length;
  const endText = before(range.endContainer, range.endOffset);
  // A selection ending right after a newline does not include the next line.
  const end = endText.split('\n').length - (endText.endsWith('\n') ? 1 : 0);
  return { start, end: Math.max(start, end) };
}

/**
 * 1-based first and last row of the text selected inside `el`, rows being the elements matching
 * `rowSelector` (one per line, as in the file view). Null when nothing is selected there.
 */
export function selectedRows(el: HTMLElement | undefined, rowSelector: string): { start: number; end: number } | null {
  const sel = typeof window !== 'undefined' ? window.getSelection() : null;
  if (!el || !sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return null;
  const rows = [...el.querySelectorAll(rowSelector)];
  const rowOf = (node: Node) => {
    const row = (node instanceof Element ? node : node.parentElement)?.closest(rowSelector);
    return row ? rows.indexOf(row) : -1;
  };
  const start = rowOf(range.startContainer);
  let end = rowOf(range.endContainer);
  if (start < 0 || end < 0) return null;
  if (end > start) {
    // A selection that stops before any text of its last row (dragged past a line end) does not include it.
    const head = document.createRange();
    head.setStart(rows[end], 0);
    head.setEnd(range.endContainer, range.endOffset);
    if (!head.toString().length) end -= 1;
  }
  return { start: start + 1, end: end + 1 };
}
