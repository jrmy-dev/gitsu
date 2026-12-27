// Branch, remote and tag actions shared by the sidebar, the toolbar, the graph's ref menus and
// the command palette. Each runs under the repository lock and toasts its outcome.
import { invoke } from '@tauri-apps/api/core';
import { checkoutWithStashOffer, exclusive, openConflictsIfNeeded, runRepoAction } from '../gitActions';
import { showToast } from '../components/Toast';
import { errorMessage, toastError } from './errorHandler';
import { confirm } from '../components/ConfirmDialog';
import { deletionSummary, planBranchDeletion, type BranchDeleteInfo } from './branchDeletion';
import { appSettings, openModal } from '../stores/appStore';
import { openExternal } from './external';
import type { BranchInfo, CommitDetailsInfo, CommitInfo, MergeResult, RebaseResult } from '../types';
import { summarizeOutcomes, type RemoteInfo, type RemoteOutcome } from './remotes';
import { parseRemoteUrl, splitRemoteBranch } from './shellUtils';
import { predictionHint, type ConflictPrediction } from './conflictPrediction';
import { deleteRemoteBranchPrompt, deleteRemoteTagPrompt, mergePrompt, plural, rebasePrompt, refLabel, removeRemotePrompt } from './dialogCopy';
import { withBackgroundNotice } from './notifications';
import { REPLAY_LIMIT, replayCountLabel } from './rebaseOnto';
import { moveTagRemotePrompt } from './tagMove';

/** Branches and remotes of a repository, loaded on demand by menus and palette entries. */
export interface RefContext { branches: BranchInfo[]; remotes: RemoteInfo[]; /** Set when the branch list could not be loaded: dependent items explain it instead of looking empty. */ error?: string }

/** One failing list must not blank the other. */
export async function loadRefContext(repoId: string): Promise<RefContext> {
  const [branches, remotes] = await Promise.allSettled([
    invoke<BranchInfo[]>('cmd_list_branches', { repoId }),
    invoke<RemoteInfo[]>('cmd_get_remotes', { repoId }),
  ]);
  return {
    branches: (branches.status === 'fulfilled' && branches.value) || [],
    remotes: (remotes.status === 'fulfilled' && remotes.value) || [],
    ...(branches.status === 'rejected' ? { error: `Could not load branches: ${errorMessage(branches.reason)}` } : {}),
  };
}

/** Opens the remote dialog: edits `remote`, or adds a new one without it. */
export function openRemoteDialog(existing: string[], remote?: RemoteInfo): void {
  openModal('remote', remote ? { remote, existing } : { existing });
}

/** Removes a remote after a confirmation (when those are on); nothing is deleted on the server. */
export async function removeRemote(repoId: string, remote: string, branchCount: number): Promise<boolean> {
  const ok = !appSettings().confirm_destructive_ops || await confirm(removeRemotePrompt(remote, branchCount));
  if (!ok) return false;
  return runRepoAction(repoId, () => invoke('cmd_remove_remote', { repoId, name: remote }), `Removed remote ${remote}`, 'Remove remote failed');
}

/** The service a remote's repository can be forked on, or null. */
export function forkService(remote: RemoteInfo | undefined): 'GitHub' | 'GitLab' | 'Bitbucket' | null {
  const hosted = remote ? parseRemoteUrl(remote.url) : null;
  if (!hosted) return null;
  return hosted.provider === 'github' ? 'GitHub' : hosted.provider === 'gitlab' ? 'GitLab' : 'Bitbucket';
}

export function openForkDialog(remote: RemoteInfo, existing: string[]): void {
  openModal('fork', { remoteUrl: remote.url, existing });
}

/** Opens the merge dialog into the current branch, optionally preselecting the source and squash. */
export function openMergeDialog(fromBranch?: string, squash = false): void {
  openModal('merge', { ...(fromBranch ? { fromBranch } : {}), ...(squash ? { squash } : {}) });
}

/** Commits of HEAD that a rebase onto `onto` replays; null when it cannot be counted. */
async function replayCount(repoId: string, onto: string): Promise<number | null> {
  try {
    const list = await invoke<CommitInfo[]>('cmd_commits_between', { repoId, base: onto, head: 'HEAD', limit: REPLAY_LIMIT });
    return Array.isArray(list) ? list.length : null;
  } catch {
    return null;
  }
}

/**
 * Whether some of the `replayed` commits are already on the checked-out branch's upstream, so the rebase needs a
 * force push: false without an upstream, null when it cannot be told (detached HEAD, list or count unavailable).
 */
async function replayedArePushed(repoId: string, replayed: number | null): Promise<{ pushed: boolean | null; upstream?: string }> {
  try {
    const head = (await invoke<BranchInfo[]>('cmd_list_branches', { repoId }))?.find(b => b.is_local && b.is_head);
    if (!head) return { pushed: null };
    if (!head.upstream) return { pushed: false };
    // The commits not on the upstream are the newest `ahead` ones: replaying more than those replays pushed commits.
    const ahead = head.ahead ?? null;
    if (replayed === null || ahead === null) return { pushed: null, upstream: head.upstream };
    if (replayed > ahead) return { pushed: true, upstream: head.upstream };
    // The count stops at REPLAY_LIMIT: a capped count cannot prove that no pushed commit is replayed.
    return { pushed: replayed >= REPLAY_LIMIT ? null : false, upstream: head.upstream };
  } catch {
    return { pushed: null };
  }
}

/**
 * Rebases the checked-out branch onto `onto` after a confirmation that includes the conflict
 * prediction when it is enabled. Conflicts open the resolver.
 */
export async function rebaseCurrentOnto(repoId: string, onto: string, current: string, repoName?: string): Promise<boolean> {
  const ontoLabel = /^[0-9a-f]{40}$/i.test(onto) ? onto.slice(0, 7) : onto;
  const replayed = await replayCount(repoId, onto);
  const { pushed, upstream } = await replayedArePushed(repoId, replayed);
  const prediction = appSettings().conflict_prediction
    ? await invoke<ConflictPrediction>('cmd_predict_conflicts', { repoId, target: onto }).catch(() => null)
    : null;
  const ok = await confirm(rebasePrompt(
    current, ontoLabel, replayed === null ? 'The commits' : `The ${replayCountLabel(replayed)}`, predictionHint(prediction), replayed === 1,
    pushed, upstream,
  ));
  if (!ok) return false;
  let done = false;
  await exclusive(repoId, 'rebase', async () => {
    try {
      const res = await withBackgroundNotice('Rebase', repoName, () => invoke<RebaseResult>('cmd_rebase', { repoId, ontoBranch: onto }));
      if (res.success) {
        showToast(`Rebased ${current} onto ${ontoLabel}`, 'success');
        done = true;
      } else {
        showToast('Rebase stopped on conflicts', 'warn', res.conflicts.length === 1 ? '1 conflicted file: resolve it to continue.' : `${res.conflicts.length} conflicted files: resolve them to continue.`);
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
  const ok = await confirm(mergePrompt(from, current, predictionHint(prediction)));
  if (!ok) return false;
  let done = false;
  await exclusive(repoId, 'merge', async () => {
    try {
      const res = await withBackgroundNotice('Merge', repoName, () => invoke<MergeResult>('cmd_merge', { repoId, fromBranch: from, commitMessage: null }));
      if (res.success) {
        showToast(`Merged ${from} into ${current}`, 'success', res.message || undefined);
        done = true;
      } else {
        showToast('Merge stopped on conflicts', 'warn', res.conflicts.length === 1 ? '1 conflicted file: resolve it to continue.' : `${res.conflicts.length} conflicted files: resolve them to continue.`);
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
  const ok = !appSettings().confirm_destructive_ops || await confirm(deleteRemoteBranchPrompt(branch, remote));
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

/**
 * Whether menus show the "Fast-forward to upstream" row: only behind it (enabled, or disabled when diverged).
 * Ahead only or up to date is a lasting refusal, which is not a row.
 */
export function fastForwardShown(b: BranchInfo): boolean {
  return b.is_local && !!b.upstream && (b.behind ?? 0) > 0;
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
  const one = n === 1;
  const r = plan.remote.length;
  const remotes = plural(r, 'remote branch', 'remote branches');
  const ok = await confirm({
    title: one
      ? `Delete branch ${refLabel(plan.deletable[0].name)}${r ? ' and its remote branch' : ''}?`
      : `Delete ${n} branches${r ? ` and ${remotes}` : ''}?`,
    message: [
      r
        ? (one ? `The local branch and ${refLabel(plan.remote[0])} are deleted.` : `The ${n} local branches and ${remotes} are deleted.`)
        : (one ? (plan.deletable[0].remote_branch ? 'The local branch is deleted; its remote branch is kept.' : 'The local branch is deleted.')
          // Several merged branches: what reassures is that no commit goes with them.
          : plan.unmerged.length ? 'The local branches are deleted; branches on remotes are kept.' : 'Nothing is lost: their commits are already merged elsewhere.'),
      r ? 'Deleting on a remote affects everyone who uses it, and Gitsu cannot undo that.' : 'Undo can bring the last deleted branch back.',
    ].join('\n'),
    detail: deletionSummary(plan),
    confirmLabel: one ? (r ? 'Delete both' : 'Delete branch') : `Delete ${n} branches`,
    // Red only when a remote deletion is planned (Undo cannot reach it); unmerged commits get their own red confirm below.
    dangerConfirm: r > 0,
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
  return checkoutWithStashOffer(repoId, st.local_exists ? st.local : remoteBranch, st.local);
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
  const ok = !appSettings().confirm_destructive_ops || await confirm(deleteRemoteTagPrompt(tag, where));
  if (!ok) return false;
  return runOnRemotes(repoId, 'push', 'cmd_delete_tag_remotes', { tag, remotes }, `Deleted ${tag} on`, 'Delete remote tag failed');
}

/** Opens the message view / editor of a tag. */
export function openTagMessage(name: string): void {
  openModal('tag-message', { name });
}

/** Opens the "Move tag" dialog; `name` and `target` (a commit SHA or revision) preselect its fields. */
export function openMoveTag(opts: { name?: string; target?: string } = {}): void {
  openModal('move-tag', opts);
}

interface RemoteTagState {
  remote: string;
  remote_sha: string | null;
  remote_commit: string | null;
  error: string | null;
}

/**
 * After a tag was moved locally: asks each remote whether it has the tag and, one remote at a
 * time, offers to overwrite it there (a confirmation naming the remote).
 */
export async function updateMovedTagOnRemotes(repoId: string, tag: string): Promise<void> {
  let states: RemoteTagState[];
  try {
    states = await invoke<RemoteTagState[]>('cmd_probe_remote_tags', { repoId, tag, remotes: null, interactive: true });
  } catch (e) {
    toastError(e, 'Could not check the remotes for the tag');
    return;
  }
  for (const s of states) {
    if (s.error) { showToast(`Could not check ${s.remote}`, 'warn', s.error); continue; }
    if (!s.remote_sha) continue;
    if (!await confirm({ ...moveTagRemotePrompt(tag, s.remote, s.remote_sha, s.remote_commit), dangerConfirm: true })) continue;
    await exclusive(repoId, 'push', async () => {
      try {
        await invoke('cmd_force_push_tag', { repoId, tag, remote: s.remote, expectedSha: s.remote_sha, interactive: true });
        showToast(`Updated ${tag} on ${s.remote}`, 'success');
      } catch (e) {
        toastError(e, 'Update tag failed');
      }
    });
  }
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
