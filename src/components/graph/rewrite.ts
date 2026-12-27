// History rewriting from the graph: reword, drop, move up / down, squash, fixup into the
// parent and edit. Availability is decided on the loaded rows (the current branch's
// first-parent chain); the backend builds the rebase plan (cmd_plan_rewrite) and runs it with
// the Git sequencer (cmd_apply_rebase), which may stop on an edit step or a conflict.
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { openModal } from '../../stores/appStore';
import { openRepos } from '../../stores/repoStore';
import { isDetachedBranch } from '../../utils/refNames';
import { confirm, promptText } from '../ConfirmDialog';
import { dropCommitsPrompt } from '../../utils/dialogCopy';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';
import type { RebasePlan, RebaseResult, RebaseRunOptions } from '../../types';
import { formatShortcut } from '../../keys';

export type RewriteKind = 'reword' | 'drop' | 'move-up' | 'move-down' | 'squash' | 'fixup' | 'edit';

export interface ChainRow { sha: string; parents: string[]; kind: string }

export const REWRITE_LABEL: Record<RewriteKind, string> = {
  'reword':    'Reword commit…',
  'edit':      'Edit commit…',
  'move-up':   'Move commit up',
  'move-down': 'Move commit down',
  'fixup':     'Fixup into parent commit',
  'squash':    'Squash…',
  'drop':      'Drop commit…',
};

/** The current branch's first-parent chain through the loaded commit rows, newest first. */
export function headChain(rows: readonly ChainRow[], headSha: string | null): string[] {
  const bySha = new Map<string, ChainRow>();
  for (const r of rows) if (r.kind === 'commit') bySha.set(r.sha, r);
  const chain: string[] = [];
  let cur = headSha ? bySha.get(headSha) : undefined;
  while (cur && chain.length <= bySha.size) {
    chain.push(cur.sha);
    cur = cur.parents[0] ? bySha.get(cur.parents[0]) : undefined;
  }
  return chain;
}

/** True when `kind` can rewrite `shas`, else why not (shown as the disabled reason). */
export function rewriteAvailability(kind: RewriteKind, shas: readonly string[], rows: readonly ChainRow[], headSha: string | null): true | string {
  if (!headSha) return 'No commit is checked out';
  if (kind === 'squash' ? shas.length < 2 : kind !== 'drop' && shas.length !== 1) {
    return kind === 'squash' ? 'Select at least two commits' : 'Select one commit';
  }
  if (!shas.length) return 'Select a commit';
  const chain = headChain(rows, headSha);
  const at = shas.map(s => chain.indexOf(s));
  if (at.some(i => i < 0)) return 'Only commits of the current branch can be rewritten';
  const row = new Map(rows.map(r => [r.sha, r] as const));
  let deepest = Math.max(...at);
  if (kind === 'move-down' || kind === 'fixup') {
    const parent = row.get(shas[0])?.parents[0];
    if (!parent) return kind === 'fixup' ? 'The first commit has no parent to meld into' : 'The first commit cannot move further down';
    deepest += 1;
  }
  if (kind === 'move-up' && at[0] === 0) return 'Already the newest commit of the branch';
  for (const sha of chain.slice(0, deepest + 1)) {
    if ((row.get(sha)?.parents.length ?? 0) > 1) {
      if (sha === shas[0] && shas.length === 1) return 'Merge commits cannot be rewritten from the graph';
      // Reached only through the parent step of move-down / fixup: the parent itself is the merge.
      if ((kind === 'move-down' || kind === 'fixup') && sha === chain[deepest]) return 'The parent is a merge commit: use Interactive rebase';
      return 'Merge commit in range: use Interactive rebase';
    }
  }
  return true;
}

/** The reason shared by every kind of a menu group when they are all blocked for the same one, else null. */
export function sharedRewriteReason(kinds: readonly RewriteKind[], can: (kind: RewriteKind) => true | string): string | null {
  const reasons = kinds.map(can);
  const first = reasons[0];
  return typeof first === 'string' && reasons.every(r => r === first) ? first : null;
}

/** Combined message of squashed commits, oldest first (the dialog is prefilled with it). */
export function squashMessage(messagesOldestFirst: readonly string[]): string {
  return messagesOldestFirst.map(m => m.trim()).filter(Boolean).join('\n\n');
}

/**
 * `published_upstream`: the remote ref holding the commit is the branch's own upstream (false: another branch has it).
 * Optional so an older backend reads as before (undefined = upstream).
 */
interface RewritePlanResult { plan: RebasePlan; published: string | null; published_upstream?: boolean; rewritten: number }

/** Risk line of the reword prompt; `target` names the checked-out branch ("“main”" or "the branch"). */
export function rewordWarning(published: string | null, publishedUpstream: boolean | undefined, target: string): string | undefined {
  if (!published) return undefined;
  // Found on another branch only: the force push would not concern this branch, but the commit is out there.
  if (publishedUpstream === false) return `This commit is already on ${published}: rewording it rewrites a commit others may have.`;
  return `This commit is already pushed (it is on ${published}): rewording it means force pushing ${target} afterwards.`;
}

const DONE: Record<RewriteKind, string> = {
  'reword': 'Commit reworded', 'drop': 'Commits dropped', 'move-up': 'Commit moved', 'move-down': 'Commit moved',
  'squash': 'Commits squashed', 'fixup': 'Commit melded into its parent', 'edit': 'Rebase finished',
};

/**
 * Asks what is needed (message, confirmation), then rewrites the branch. `messages` are the
 * full messages of `shas` in the same order (reword prefill, squash combination); `shas` of a
 * squash are oldest first.
 */
export async function rewriteHistory(repoId: string, kind: RewriteKind, shas: string[], messages: string[] = []): Promise<boolean> {
  let message: string | null = null;
  if (kind === 'reword') {
    // Say it before the message is typed, not after: a published commit needs a force push once reworded.
    const plan = await invoke<RewritePlanResult>('cmd_plan_rewrite', { repoId, request: { kind, shas, message: messages[0] ?? '' } })
      .catch(() => null);
    // The force push concerns the checked-out branch, whatever remote ref the backend found the commit on.
    const branch = openRepos().find(r => r.id === repoId)?.branch;
    const target = branch && !isDetachedBranch(branch) ? `“${branch}”` : 'the branch';
    const warning = rewordWarning(plan?.published ?? null, plan?.published_upstream, target);
    message = await promptText({
      title: 'Reword commit', message: `New message for ${shas[0].slice(0, 7)}`, warning, footerHint: `${formatShortcut('Mod+Enter')} to apply`,
      initial: messages[0] ?? '', confirmLabel: 'Reword', multiline: true, mono: false,
    });
    if (message === null) return false;
  } else if (kind === 'squash') {
    message = await promptText({
      title: `Squash ${shas.length} commits`, message: 'Message of the combined commit', footerHint: `${formatShortcut('Mod+Enter')} to apply`,
      initial: squashMessage(messages), confirmLabel: 'Squash', multiline: true, mono: false,
    });
    if (message === null) return false;
  } else if (kind === 'drop') {
    const ok = await confirm(dropCommitsPrompt(shas, messages));
    if (!ok) return false;
  }
  let planned: RewritePlanResult;
  try {
    planned = await invoke<RewritePlanResult>('cmd_plan_rewrite', { repoId, request: { kind, shas, message } });
  } catch (e) {
    toastError(e, 'Cannot rewrite history');
    return false;
  }
  if (planned.published) {
    const ok = await confirm({
      title: 'Rewrite published commits?',
      message: `These commits are already on ${planned.published}. After rewriting them you will have to force push, and anyone who based work on them must rebase it.`,
      confirmLabel: 'Rewrite anyway', dangerConfirm: true,
    });
    if (!ok) return false;
  }
  const options: RebaseRunOptions = { autostash: true, rebase_merges: false };
  let done = false;
  await exclusive(repoId, 'rewrite', async () => {
    try {
      const res = await invoke<RebaseResult>('cmd_apply_rebase', { repoId, plan: planned.plan, options });
      done = res.success;
      if (res.success) showToast(DONE[kind], 'success', res.message || `${planned.rewritten} commit${planned.rewritten === 1 ? '' : 's'} rewritten`);
      else if (res.conflicts.length) { showToast('Rewrite stopped on conflicts', 'warn', res.message); openModal('conflicts'); }
      else showToast('Rebase paused', 'info', res.message);
    } catch (e) {
      toastError(e, 'Rewrite failed');
    }
  });
  return done;
}
