// Palette actions on remotes, branches, tags and hosting links: the same operations as the
// sidebar and graph ref menus, with pickers to choose the remote, branch or tag.
import { invoke } from '@tauri-apps/api/core';
import { openPalette, registerPicker, type AppAction, type PickerItem } from './registry';
import { activeRepoId, getActiveRepo } from '../stores/repoStore';
import { isRepoBusy } from '../gitActions';
import { showToast } from '../components/Toast';
import { toastError } from '../utils/errorHandler';
import { splitRemoteBranch } from '../utils/shellUtils';
import {
  branchLink, canFastForward, checkoutRemoteBranch, copyHostingLink, deleteBranches, deleteTagOnRemotes, fastForwardBranch,
  forkService, headCommitSha, loadRefContext, openForkDialog, openHostingLink, openMergeDialog, openPushDialog,
  openMoveTag, openRemoteDialog, openTagMessage, openUpstreamDialog, pushTagToRemotes, pushToAllRemotes, removeRemote, type RefContext,
} from '../utils/refActions';
import type { BranchInfo, TagInfo } from '../types';
import { linkUnavailableReason, notHostedReason } from '../utils/remotes';
import { activeRemotes, noApiRemote, noRemoteReason } from '../stores/remotesStore';
import type { PickerRow } from './pickers';
import { activeOperationLabel } from '../stores/operationState';

// ── Availability ─────────────────────────────────────────────────────────────

export function repoReady(): true | string {
  const r = getActiveRepo();
  if (!r) return 'Open a repository first';
  return r.missing ? 'The repository folder was not found' : true;
}

export function notBusy(): true | string {
  const ready = repoReady();
  if (ready !== true) return ready;
  return isRepoBusy(activeRepoId()!) ? 'Another operation is in progress' : true;
}

/**
 * notBusy, and no merge, rebase, cherry-pick, revert or bisect in progress: the backend refuses merge, pull, rebase,
 * cherry-pick, bisect, fast-forward, squash merge and patches then (ensure_clean_state).
 */
export function notMidOperation(): true | string {
  const ok = notBusy();
  if (ok !== true) return ok;
  const op = activeOperationLabel();
  return op ? `Not available while ${op}` : true;
}

/** `base`, then notMidOperation: the command's own check keeps its reason first. */
export const cleanState = (base: () => true | string) => (): true | string => {
  const ok = base();
  return ok === true ? notMidOperation() : ok;
};

/** A branch is checked out (the backend reports a detached HEAD as "HEAD"). */
export function onBranch(): true | string {
  const ready = repoReady();
  if (ready !== true) return ready;
  const b = getActiveRepo()?.branch;
  return b && b !== 'HEAD' ? true : 'HEAD is detached: check out a branch first';
}

/** "Fast-forward current branch": behind its upstream with nothing of its own. */
export function canFastForwardCurrent(): true | string {
  const ok = onBranch();
  if (ok !== true) return ok;
  const busy = notBusy();
  if (busy !== true) return busy;
  const r = getActiveRepo()!;
  if (r.behind <= 0) return 'The branch is not behind its upstream';
  return r.ahead > 0 ? 'The branch has commits not on its upstream: merge or rebase instead' : true;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** notBusy, and the repository has a remote. */
const withRemote = (): true | string => { const ok = notBusy(); return ok === true ? noRemoteReason() ?? true : ok; };
/** repoReady, and the repository has a remote. */
const readyWithRemote = (): true | string => { const ok = repoReady(); return ok === true ? noRemoteReason() ?? true : ok; };
/** Hosting links need a remote on a service Gitsu builds links for (the commit menu's rule). */
const linkReady = (base: () => true | string) => (): true | string => {
  const ok = base();
  if (ok !== true) return ok;
  const remotes = activeRemotes();
  return (remotes && linkUnavailableReason(remotes, null)) ?? true;
};

const noLinks = () => { const r = activeRemotes(); return !!r && !!linkUnavailableReason(r, null); };

const withRepo = (fn: (repoId: string) => unknown) => () => { const id = activeRepoId(); if (id) void fn(id); };

async function refContext(): Promise<(RefContext & { repoId: string }) | null> {
  const repoId = activeRepoId();
  return repoId ? { repoId, ...(await loadRefContext(repoId)) } : null;
}

const remoteNamesOf = (c: RefContext) => c.remotes.map(r => r.name);
const localBranches = (c: RefContext) => c.branches.filter(b => b.is_local);
const remoteBranches = (c: RefContext) => c.branches.filter(b => !b.is_local && !b.name.endsWith('/HEAD'));
const currentBranch = (c: RefContext) => c.branches.find(b => b.is_local && b.is_head);

/** Why a local branch cannot be fast-forwarded to its upstream, or undefined when it can. */
export function fastForwardBlocker(b: BranchInfo): string | undefined {
  if (canFastForward(b)) return undefined;
  if (!b.upstream) return 'No upstream';
  // Behind is checked with ahead: a branch that is only ahead has nothing to merge or rebase.
  const ahead = b.ahead ?? 0, behind = b.behind ?? 0;
  if (ahead > 0 && behind > 0) return `Has commits not on ${b.upstream}`;
  if (ahead > 0) return `Ahead of ${b.upstream}`;
  return `Up to date with ${b.upstream}`;
}

/** Why a local branch cannot be deleted from the palette (with its remote branch), or undefined. */
export function deleteBlocker(b: BranchInfo, withRemote: boolean): string | undefined {
  if (b.is_head) return 'Checked out';
  if (withRemote && !b.upstream) return 'No upstream';
  return undefined;
}

const branchItem = (b: BranchInfo, disabledReason?: string): PickerRow => ({
  id: b.name,
  label: b.name,
  mono: true,
  detail: b.upstream ?? undefined,
  detailMono: !!b.upstream,
  // "Checked out" on the row already says it is the current branch.
  hint: b.is_head && !disabledReason ? 'current' : undefined,
  disabledReason,
});

async function loadTags(): Promise<PickerItem[]> {
  const id = activeRepoId();
  if (!id) return [];
  const tags = (await invoke<TagInfo[]>('cmd_list_tags', { repoId: id })) ?? [];
  return tags.map((t): PickerRow => ({ id: t.name, label: t.name, detail: t.sha.slice(0, 7), detailMono: true, mono: true }));
}

/** Runs `fn` with the active repository's branches and remotes (load errors toasted). */
const withContext = (fn: (c: RefContext & { repoId: string }) => unknown) => async () => {
  try {
    const c = await refContext();
    if (c) await fn(c);
  } catch (e) {
    toastError(e, 'Could not load branches and remotes');
  }
};

async function openCurrentBranchOnWeb(c: RefContext & { repoId: string }): Promise<void> {
  const head = currentBranch(c);
  const link = head ? branchLink(head, remoteNamesOf(c)) : null;
  if (!head || !link) {
    showToast('No branch to open', 'info', head ? `${head.name} has no upstream: push it first.` : 'HEAD is detached.');
    return;
  }
  await openHostingLink(c.repoId, link.target, link.remote);
}

// ── Pickers ──────────────────────────────────────────────────────────────────

export function registerRefPickers(): void {
  const remotePicker = (id: string, title: string, pick: (c: RefContext & { repoId: string }, name: string) => unknown, disabled?: (c: RefContext, name: string) => string | undefined, placeholder = 'Remote…') =>
    registerPicker({
      id, title, placeholder, needsRepo: true, noun: 'remote', emptyText: 'No remote: use “Add remote…” first',
      async load() {
        const c = await refContext();
        return (c?.remotes ?? []).map((r): PickerRow => ({ id: r.name, label: r.name, detail: r.url, detailMono: true, mono: true, disabledReason: c ? disabled?.(c, r.name) : undefined }));
      },
      pick: item => withContext(c => pick(c, item.id))(),
    });

  remotePicker('remote-edit', 'Edit remote', (c, name) => openRemoteDialog(remoteNamesOf(c), c.remotes.find(r => r.name === name)));
  remotePicker('remote-remove', 'Remove remote', (c, name) =>
    removeRemote(c.repoId, name, remoteBranches(c).filter(b => splitRemoteBranch(b.name, remoteNamesOf(c)).remote === name).length));
  remotePicker('remote-fork', 'Fork repository',
    (c, name) => { const r = c.remotes.find(x => x.name === name); if (r) openForkDialog(r, remoteNamesOf(c)); },
    (c, name) => (forkService(c.remotes.find(r => r.name === name)) ? undefined : notHostedReason(name)), 'Remote to fork…');

  registerPicker({
    id: 'branch-fast-forward', title: 'Fast-forward branch', placeholder: 'Local branch…', needsRepo: true, noun: 'branch', emptyText: 'No local branch',
    allBlockedText: 'No branch can be fast-forwarded: each one has no upstream or is ahead of it',
    async load() {
      const c = await refContext();
      return c ? localBranches(c).map(b => branchItem(b, fastForwardBlocker(b))) : [];
    },
    pick: item => { const id = activeRepoId(); if (id) return fastForwardBranch(id, item.id); },
  });

  for (const withRemote of [false, true]) {
    registerPicker({
      id: withRemote ? 'branch-delete-remote' : 'branch-delete',
      title: withRemote ? 'Delete branch and its remote branch' : 'Delete branch',
      placeholder: 'Local branch…', needsRepo: true, noun: 'branch', emptyText: 'No local branch',
      async load() {
        const c = await refContext();
        return c ? localBranches(c).map(b => branchItem(b, deleteBlocker(b, withRemote))) : [];
      },
      pick: item => { const id = activeRepoId(); if (id) return deleteBranches(id, [item.id], withRemote); },
    });
  }

  registerPicker({
    id: 'checkout-remote', title: 'Check out remote branch', placeholder: 'Remote branch…', needsRepo: true, noun: 'remote branch', emptyText: 'No remote branch: fetch first',
    async load() {
      const c = await refContext();
      if (!c) return [];
      const locals = new Set(localBranches(c).map(b => b.name));
      return remoteBranches(c).map(b => {
        const { branch } = splitRemoteBranch(b.name, remoteNamesOf(c));
        return { id: b.name, label: b.name, mono: true, detail: locals.has(branch) ? `checks out ${branch}` : 'creates a tracking branch' };
      });
    },
    pick: item => withContext(c => checkoutRemoteBranch(c.repoId, item.id, localBranches(c).map(b => b.name)))(),
  });

  registerPicker({
    id: 'tag-push', title: 'Push tag to every remote', placeholder: 'Tag…', needsRepo: true, noun: 'tag', emptyText: 'No tag',
    load: loadTags,
    pick: item => { const id = activeRepoId(); if (id) return pushTagToRemotes(id, item.id, null); },
  });
  registerPicker({
    id: 'tag-delete-remote', title: 'Delete tag on every remote', placeholder: 'Tag…', needsRepo: true, noun: 'tag', emptyText: 'No tag',
    load: loadTags,
    pick: item => withContext(c => deleteTagOnRemotes(c.repoId, item.id, null, remoteNamesOf(c)))(),
  });
  registerPicker({
    id: 'tag-message', title: 'Tag message', placeholder: 'Tag…', needsRepo: true, noun: 'tag', emptyText: 'No tag',
    load: loadTags,
    pick: item => openTagMessage(item.id),
  });
}

// ── Actions ──────────────────────────────────────────────────────────────────

const R = { needsRepo: true } as const;
const picker = (id: string) => ({ picker: id, run: () => openPalette({ picker: id }) });

export const REF_ACTIONS: AppAction[] = [
  // Remotes
  { id: 'remote.add', title: 'Add remote…', category: 'Remote', keywords: ['remote', 'origin', 'upstream', 'url'], ...R, enabled: repoReady,
    run: withContext(c => openRemoteDialog(remoteNamesOf(c))) },
  { id: 'remote.edit', title: 'Edit remote…', category: 'Remote', keywords: ['remote', 'url', 'rename'], ...R, enabled: readyWithRemote, ...picker('remote-edit') },
  { id: 'remote.remove', title: 'Remove remote…', category: 'Remote', keywords: ['remote', 'delete'], ...R, enabled: withRemote, ...picker('remote-remove') },
  { id: 'remote.fork', title: 'Fork repository…', category: 'Remote', keywords: ['fork', 'github', 'gitlab', 'copy'], ...R, hidden: noApiRemote, enabled: linkReady(readyWithRemote), ...picker('remote-fork') },

  // Branches
  { id: 'branch.fastForward', title: 'Fast-forward current branch to upstream', category: 'Branch', keywords: ['ff', 'update', 'pull'], ...R,
    enabled: cleanState(canFastForwardCurrent), run: withRepo(id => { const b = getActiveRepo()?.branch; if (b) return fastForwardBranch(id, b); }) },
  { id: 'branch.fastForwardOther', title: 'Fast-forward branch…', category: 'Branch', keywords: ['ff', 'update', 'without checkout'], ...R, enabled: notMidOperation, ...picker('branch-fast-forward') },
  { id: 'branch.setUpstream', title: 'Set upstream of current branch…', category: 'Branch', keywords: ['track', 'tracking', 'upstream'], ...R, enabled: onBranch,
    run: withContext(c => {
      const head = currentBranch(c);
      if (head) openUpstreamDialog(head);
      else showToast('HEAD is detached', 'info', 'Check out a branch first.');
    }) },
  { id: 'branch.pushTo', title: 'Push to…', category: 'Remote', keywords: ['push', 'remote', 'branch name', 'upstream'], ...R,
    enabled: () => { const r = onBranch(); return r === true ? noRemoteReason() ?? true : r; }, run: () => openPushDialog(null) },
  // With one remote it would repeat Push (the sync menu drops the row too); an unknown list keeps it.
  { id: 'branch.pushAllRemotes', title: 'Push to all remotes', category: 'Remote', keywords: ['push', 'every remote', 'mirror'], ...R,
    hidden: () => (activeRemotes()?.length ?? 2) < 2,
    enabled: () => { const r = onBranch(); return r === true ? notBusy() : r; }, run: withRepo(id => pushToAllRemotes(id)) },
  { id: 'branch.delete', title: 'Delete branch…', category: 'Branch', keywords: ['remove branch'], ...R, enabled: notBusy, ...picker('branch-delete') },
  { id: 'branch.deleteWithRemote', title: 'Delete branch and its remote branch…', category: 'Branch', keywords: ['remove branch', 'upstream'], ...R, enabled: notBusy, ...picker('branch-delete-remote') },
  { id: 'branch.checkoutRemote', title: 'Check out remote branch…', category: 'Branch', keywords: ['tracking branch', 'switch'], ...R, enabled: repoReady, ...picker('checkout-remote') },
  { id: 'branch.squashMerge', title: 'Squash merge branch into current…', category: 'Branch', keywords: ['squash', 'merge', 'single commit'], ...R, enabled: cleanState(onBranch),
    run: () => openMergeDialog(undefined, true) },

  // Tags
  { id: 'tag.push', title: 'Push tag…', category: 'Remote', keywords: ['tag', 'release', 'publish'], ...R, enabled: withRemote, ...picker('tag-push') },
  { id: 'tag.deleteRemote', title: 'Delete remote tag…', category: 'Remote', keywords: ['tag', 'remove', 'unpublish'], ...R, enabled: withRemote, ...picker('tag-delete-remote') },
  { id: 'tag.message', title: 'Edit tag message…', category: 'Branch', keywords: ['tag', 'annotation', 'annotated', 'lightweight'], ...R, enabled: repoReady, ...picker('tag-message') },
  { id: 'tag.move', title: 'Move tag…', category: 'Branch', keywords: ['tag', 'repoint', 're-point', 'retag', 'force'], ...R, enabled: notBusy, run: () => openMoveTag() },

  // Hosting links: hidden while no remote has web links (a lasting state); linkReady still guards an unknown list.
  { id: 'link.copyCommit', title: 'Copy link to current commit', category: 'Remote', keywords: ['url', 'web', 'share', 'permalink'], ...R, hidden: noLinks, enabled: linkReady(repoReady),
    run: withRepo(async id => { const sha = await headCommitSha(id); if (sha) await copyHostingLink(id, { kind: 'commit', sha }); }) },
  { id: 'link.openBranch', title: 'Open current branch on the web', category: 'Remote', keywords: ['url', 'browser', 'github', 'gitlab', 'bitbucket'], ...R, hidden: noLinks, enabled: linkReady(onBranch),
    run: withContext(openCurrentBranchOnWeb) },
  { id: 'link.openRepo', title: 'Open repository on the web', category: 'Remote', keywords: ['url', 'browser', 'github', 'gitlab', 'bitbucket'], ...R, hidden: noLinks, enabled: linkReady(repoReady),
    run: withRepo(id => openHostingLink(id, { kind: 'repo' })) },
];
