import { createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { confirm, promptText } from '../ConfirmDialog';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { runRepoAction } from '../../gitActions';
import { prepareStashApply } from '../../stashActions';
import { getActiveRepo } from '../../stores/repoStore';
import { MenuShell, MenuHeader, MenuItem, MenuSep } from './GraphMenu';
import { RefGroupIcons } from './RefPills';
import { describeRefGroup, type RefGroup } from './graphModel';
import { groupPinTarget, groupRefNames, refDisplayName } from './graphPrefs';
import { explainBranch, explainStash } from '../../actions/aiActions';
import { createWorktreeFrom } from '../../repoTools/worktrees';
import {
  branchLink, canFastForward, checkoutRemoteBranch, copyHostingLink, deleteBranches, deleteRemoteBranch, deleteTagOnRemotes,
  fastForwardBranch, loadRefContext, type RefContext, openHostingLink, openMergeDialog, openMoveTag, openPushDialog, openTagMessage, openUpstreamDialog,
  pushTagToRemotes, pushToAllRemotes, rebaseCurrentOnto, remoteBranchLink, remoteChoices, type LinkTarget,
} from '../../utils/refActions';
import { splitRemoteBranch } from '../../utils/shellUtils';
import type { BranchInfo } from '../../types';
import { linkUnavailableReason } from '../../utils/remotes';
import { deleteBranchPrompt, deleteTagPrompt, dropStashPrompt } from '../../utils/dialogCopy';

/** Graph view actions on refs (hide, solo, pin), provided by the graph. */
export interface RefViewActions {
  pinned:      string | null;
  solo:        readonly string[];
  anyHidden:   boolean;
  hide:        (fullNames: string[]) => void;
  setSolo:     (fullNames: string[], on: boolean) => void;
  pin:         (fullName: string | null) => void;
  hideStashes: () => void;
  showAll:     () => void;
}

interface RefContextMenuProps {
  repoId:  string;
  sha:     string;
  /** Message of the commit the refs are on: a stash is named by it. */
  subject?: string;
  /** All ref groups on the commit; `group` picks the one the menu is for. */
  groups:  RefGroup[];
  group:   RefGroup | null;
  x:       number;
  y:       number;
  onPick:  (group: RefGroup) => void;
  onClose: () => void;
  view?:   RefViewActions;
}

type Link = { target: LinkTarget; remote: string | null };

const remoteOf = (full: string) => full.slice(0, Math.max(0, full.indexOf('/'))) || 'origin';

/** Checkout target for a pill: the local branch, else the full remote ref (backend creates a tracking branch). */
export function checkoutTarget(g: RefGroup): string | null {
  if (g.kind === 'branch') return g.local ?? null;
  if (g.kind === 'remote') return g.remotes[0] ?? null;
  if (g.kind === 'tag') return g.label;
  return null;
}

export async function checkoutRef(repoId: string, g: RefGroup) {
  const target = checkoutTarget(g);
  if (!target || g.isHead) return;
  if (g.kind === 'remote') {
    // Like the sidebar: a local branch that differs from the remote one opens the reconcile dialog.
    const branches = await invoke<BranchInfo[]>('cmd_list_branches', { repoId }).catch(() => null);
    await checkoutRemoteBranch(repoId, target, (branches ?? []).filter(b => b.is_local).map(b => b.name));
    return;
  }
  await runRepoAction(
    repoId,
    () => invoke('cmd_checkout', { repoId, refName: target }),
    `Checked out ${target}`,
    'Checkout failed',
  );
}

export function RefContextMenu(props: RefContextMenuProps) {
  // Actions run after onClose() unmounts the menu: never read props or signals from them,
  // pass the values they need when the item is clicked (before the menu closes).
  const repoId = props.repoId;
  const repoName = getActiveRepo()?.name;
  const act = (fn: () => void | Promise<unknown>) => () => { props.onClose(); void fn(); };
  const g = () => props.group;

  // Upstreams, ahead / behind and remotes for the items that depend on them.
  const [ctx] = createResource(() => repoId, id => loadRefContext(id).catch((e): RefContext => ({ branches: [], remotes: [], error: `Could not load branches: ${errorMessage(e)}` })));
  const loaded = () => !!ctx() && !ctx()!.error;
  const loadError = () => ctx()?.error;
  const branches = () => ctx()?.branches ?? [];
  const remoteNames = () => {
    const c = ctx();
    if (!c) return [];
    if (c.remotes.length) return c.remotes.map(r => r.name);
    return [...new Set(c.branches.filter(b => !b.is_local && !b.name.endsWith('/HEAD')).map(b => remoteOf(b.name)))];
  };
  const current = () => branches().find(b => b.is_local && b.is_head)?.name ?? 'HEAD';
  const localInfo = (name: string) => branches().find(b => b.is_local && b.name === name);

  const checkoutGroup = (group: RefGroup) => act(() => checkoutRef(repoId, group));

  const copyName = (name: string) => act(async () => {
    try { await navigator.clipboard.writeText(name); showToast('Name copied', 'success'); }
    catch (e) { toastError(e, 'Copy failed'); }
  });

  const deleteBranch = (name: string, force: boolean) => act(async () => {
    const ok = await confirm(deleteBranchPrompt(name, force));
    if (!ok) return;
    await runRepoAction(
      repoId,
      () => invoke('cmd_delete_branch', { repoId, name, force }),
      `Deleted branch ${name}`, 'Delete branch failed',
    );
  });

  const pushBranch = (name: string, remote: string) => act(() => runRepoAction(
    repoId,
    () => invoke('cmd_push', { repoId, remote, branch: name, force: false, interactive: true }),
    `Pushed ${name} to ${remote}`, 'Push failed',
  ));

  const renameBranch = (name: string) => act(async () => {
    const next = await promptText({
      title: 'Rename branch', label: 'New name', initial: name, confirmLabel: 'Rename',
      validate: v => /\s/.test(v) ? 'Branch names cannot contain spaces' : null,
    });
    if (!next || next === name) return;
    await runRepoAction(
      repoId,
      () => invoke('cmd_rename_branch', { repoId, oldName: name, newName: next }),
      `Renamed ${name} to ${next}`, 'Rename failed',
    );
  });

  const deleteTag = (name: string) => act(async () => {
    const ok = await confirm(deleteTagPrompt(name));
    if (!ok) return;
    await runRepoAction(repoId, () => invoke('cmd_delete_tag', { repoId, name }), `Deleted tag ${name}`, 'Delete tag failed');
  });

  const stashIndex = (label: string) => Number(/\{(\d+)\}/.exec(label)?.[1] ?? 0);
  const stashOp = (cmd: 'cmd_stash_apply' | 'cmd_stash_pop' | 'cmd_stash_drop', label: string, done: string) => act(async () => {
    if (cmd === 'cmd_stash_drop') {
      const ok = await confirm(dropStashPrompt({ index: stashIndex(label), message: label }));
      if (!ok) return;
    }
    const index = cmd === 'cmd_stash_drop' ? stashIndex(label) : await prepareStashApply(repoId, stashIndex(label), cmd === 'cmd_stash_pop' ? 'Pop' : 'Apply');
    if (index === null) return;
    await runRepoAction(repoId, () => invoke(cmd, { repoId, index }), done, 'Stash operation failed');
  });

  const worktreeFrom = (name: string) => act(() => createWorktreeFrom(name));
  const explainRef = (name: string) => act(() => explainBranch(name));
  const explainStashAt = (label: string) => act(() => explainStash(stashIndex(label)));

  const fastForward = (name: string) => act(() => fastForwardBranch(repoId, name));
  const pushTo = (name: string) => act(() => openPushDialog(name));
  const pushAll = (name: string) => act(() => pushToAllRemotes(repoId, name));
  const upstreamDialog = (b: BranchInfo | undefined) => act(() => { if (b) openUpstreamDialog(b); });
  const deleteWithRemote = (name: string) => act(() => deleteBranches(repoId, [name], true));
  const deleteOnRemote = (full: string, names: string[]) => act(() => deleteRemoteBranch(repoId, full, names));
  const tagMessage = (name: string) => act(() => openTagMessage(name));
  const rebaseOnto = (onto: string, cur: string) => act(() => rebaseCurrentOnto(repoId, onto, cur, repoName));

  /** Same entries as the sidebar; the merge dialog also offers a squash merge. */
  const mergeItems = (name: string) => (
    <>
      <MenuItem label={`Merge ${name} into ${current()}…`} hint="or squash"
        onClick={act(() => openMergeDialog(name))} />
      <MenuItem label={`Rebase ${current()} onto ${name}`} disabled={!loaded()} title={loadError()}
        onClick={rebaseOnto(name, current())} />
    </>
  );

  const copyLink = (link: Link | null) => act(() => (link ? copyHostingLink(repoId, link.target, link.remote) : undefined));
  const openLink = (link: Link | null) => act(() => (link ? openHostingLink(repoId, link.target, link.remote) : undefined));
  const linkReason = (link: Link | null) => {
    if (!remoteNames().length) return 'No remote';
    if (!link) return 'No upstream branch';
    const remotes = ctx()?.remotes ?? [];
    return (remotes.length ? linkUnavailableReason(remotes, link.remote) : null) ?? undefined;
  };
  /** "Copy link" / "Open on the web" for a target on a remote's hosting service. */
  const linkItems = (what: string, link: () => Link | null) => (
    <>
      <MenuItem label={`Copy link to ${what}`} disabled={!!linkReason(link())} title={linkReason(link())} onClick={copyLink(link())} />
      <MenuItem label={`Open ${what} on the web`} disabled={!!linkReason(link())} title={linkReason(link())} onClick={openLink(link())} />
    </>
  );

  /** One entry per remote (the first few), plus "all remotes" when there are several. */
  const perRemote = (label: (remote: string | null) => string, run: (remotes: string[] | null, names: string[]) => Promise<unknown>, danger = false) => {
    const onRemotes = (remotes: string[] | null, names: string[]) => act(() => run(remotes, names));
    return (
      <For each={remoteChoices(remoteNames())}>
        {(remotes) => <MenuItem label={label(remotes?.[0] ?? null)} danger={danger} onClick={onRemotes(remotes, remoteNames())} />}
      </For>
    );
  };
  const tagRemoteItems = (tag: string, del: boolean) => (del
    ? perRemote(r => (r ? `Delete on ${r}…` : 'Delete on all remotes…'), (remotes, names) => deleteTagOnRemotes(repoId, tag, remotes, names), true)
    : perRemote(r => (r ? `Push ${tag} to ${r}` : `Push ${tag} to all remotes`), (remotes) => pushTagToRemotes(repoId, tag, remotes)));

  const view = props.view;
  const viewItems = (grp: RefGroup) => {
    if (!view) return null;
    const names = groupRefNames(grp);
    const pinTarget = groupPinTarget(grp);
    const soloed = names.length > 0 && names.every(n => view.solo.includes(n));
    const remote = grp.kind === 'remote' ? grp.remotes[0]?.split('/')[0] : undefined;
    return (
      <>
        <MenuSep />
        <Show when={grp.kind === 'stash'} fallback={
          <>
            <MenuItem label={grp.kind === 'tag' ? 'Hide tag' : `Hide ${grp.label}`} hint={grp.remotes.length && grp.kind === 'branch' ? 'and its remotes' : undefined}
              onClick={act(() => view.hide(names))} />
            <Show when={grp.kind === 'tag'}>
              <MenuItem label="Hide all tags" onClick={act(() => view.hide(['refs/tags/']))} />
            </Show>
            <Show when={remote}>
              {(r) => <MenuItem label={`Hide all of ${r()}`} onClick={act(() => view.hide([`refs/remotes/${r()}/`]))} />}
            </Show>
            <MenuItem label={soloed ? 'Remove from solo' : `Solo ${grp.label}`} hint={soloed ? undefined : 'only its history'}
              onClick={act(() => view.setSolo(names, !soloed))} />
            <Show when={pinTarget}>
              {(t) => (
                <MenuItem label={view.pinned === t() ? `Unpin ${refDisplayName(t())}` : 'Pin to the left'}
                  onClick={act(() => view.pin(view.pinned === t() ? null : t()))} />
              )}
            </Show>
          </>
        }>
          <MenuItem label="Hide stashes" onClick={act(view.hideStashes)} />
        </Show>
        <Show when={view.anyHidden}>
          <MenuItem label="Show all refs" onClick={act(view.showAll)} />
        </Show>
      </>
    );
  };

  return (
    <MenuShell x={props.x} y={props.y} onClose={props.onClose}>
      <Show
        when={g()}
        fallback={
          <>
            <MenuHeader kind="Refs" title={`${props.groups.length} refs on this commit`} sub={props.sha.slice(0, 7)} />
            <For each={props.groups}>
              {(item) => (
                <button role="menuitem" class="gmenu-item gmenu-ref" title={describeRefGroup(item)} onClick={() => props.onPick(item)}>
                  <span class={`ref-pill ref-pill-${item.kind}`} classList={{ 'ref-pill-head': item.isHead }}>
                    <RefGroupIcons group={item} />
                    <span class="ref-pill-label">{item.label}</span>
                  </span>
                </button>
              )}
            </For>
          </>
        }
      >
        {(grp) => (
          <>
            <MenuHeader kind={grp().kind === 'branch' ? (grp().isHead ? 'Current branch' : 'Local branch') : grp().kind === 'remote' ? 'Remote branch' : grp().kind === 'tag' ? 'Tag' : 'Stash'} title={grp().kind === 'stash' && props.subject ? props.subject : grp().label} sub={grp().kind === 'stash' ? (props.subject ? grp().label : undefined) : grp().remotes.length && grp().kind === 'branch' ? `Tracks ${grp().remotes.join(', ')}` : undefined} />

            <Show when={grp().kind === 'branch' && grp().local}>
              {(local) => {
                const info = () => localInfo(local());
                const upstream = () => info()?.upstream ?? null;
                return (
                  <>
                    <MenuItem label={`Checkout ${local()}`} disabled={grp().isHead} title={grp().isHead ? 'Already checked out' : undefined} onClick={checkoutGroup(grp())} />
                    <MenuSep />
                    <Show when={!grp().isHead}>
                      {mergeItems(local())}
                      <MenuSep />
                    </Show>
                    <MenuItem label={upstream() ? `Fast-forward to ${upstream()}` : 'Fast-forward to upstream'}
                      disabled={!info() || !canFastForward(info()!)} onClick={fastForward(local())}
                      title={info() && canFastForward(info()!) ? undefined : !upstream() ? 'No upstream branch' : (info()?.ahead ?? 0) > 0 ? `Has commits not on ${upstream()}: merge or rebase instead` : `Up to date with ${upstream()}`} />
                    <MenuItem label={`Push ${local()}`} onClick={pushBranch(local(), grp().remotes[0] ? remoteOf(grp().remotes[0]) : 'origin')} />
                    <MenuItem label="Push to…" disabled={!remoteNames().length} onClick={pushTo(local())} />
                    <MenuItem label="Push to all remotes" disabled={remoteNames().length < 2} title={remoteNames().length < 2 ? 'Only one remote' : undefined} onClick={pushAll(local())} />
                    <MenuItem label={upstream() ? 'Change upstream…' : 'Set upstream…'} disabled={!info() || !remoteNames().length}
                      onClick={upstreamDialog(info())} />
                    <MenuItem label="Rename…" onClick={renameBranch(local())} />
                    <MenuItem label="Copy branch name" onClick={copyName(local())} />
                    {linkItems('branch', () => { const b = info(); return b ? branchLink(b, remoteNames()) : null; })}
                    <MenuItem label="Create worktree from branch…" onClick={worktreeFrom(local())} />
                    <MenuItem label="Explain branch with AI" onClick={explainRef(local())} />
                    {viewItems(grp())}
                    <MenuSep />
                    <MenuItem label="Delete branch…" danger disabled={grp().isHead} title={grp().isHead ? 'Checked out: switch to another branch first' : undefined} onClick={deleteBranch(local(), false)} />
                    <MenuItem label="Force delete branch…" danger disabled={grp().isHead} title={grp().isHead ? 'Checked out: switch to another branch first' : undefined} onClick={deleteBranch(local(), true)} />
                    <Show when={!grp().isHead}>
                      <MenuItem label={`Delete local and ${upstream() ?? 'remote'}…`} danger disabled={!upstream()}
                        title={!upstream() ? 'No upstream branch' : undefined}
                        onClick={deleteWithRemote(local())} />
                    </Show>
                  </>
                );
              }}
            </Show>

            <Show when={grp().kind === 'remote' ? (grp().remotes[0] ?? grp().label) : null}>
              {(full) => {
                const parts = () => splitRemoteBranch(full(), remoteNames());
                const hasLocal = () => branches().some(b => b.is_local && b.name === parts().branch);
                return (
                  <>
                    <MenuItem label={`Checkout ${grp().label}`} hint={loaded() && hasLocal() ? `as ${parts().branch}` : 'new local branch'} onClick={checkoutGroup(grp())} />
                    {mergeItems(full())}
                    <MenuSep />
                    <MenuItem label="Copy branch name" onClick={copyName(grp().label)} />
                    {linkItems('branch', () => remoteBranchLink(full(), remoteNames()))}
                    <MenuItem label="Create worktree from branch…" onClick={worktreeFrom(full())} />
                    <MenuItem label="Explain branch with AI" onClick={explainRef(full())} />
                    {viewItems(grp())}
                    <MenuSep />
                    <MenuItem label={`Delete ${parts().branch} on ${parts().remote || remoteOf(full())}…`} danger disabled={!loaded()} title={loadError()}
                      onClick={deleteOnRemote(full(), remoteNames())} />
                  </>
                );
              }}
            </Show>

            <Show when={grp().kind === 'tag'}>
              <MenuItem label={`Checkout ${grp().label}`} hint="detached" onClick={checkoutGroup(grp())} />
              <MenuItem label="Message…" onClick={tagMessage(grp().label)} />
              <MenuItem label="Move tag…" onClick={act(() => openMoveTag({ name: grp().label }))} />
              <MenuItem label="Copy tag name" onClick={copyName(grp().label)} />
              <MenuSep />
              {tagRemoteItems(grp().label, false)}
              {linkItems('tag', () => ({ target: { kind: 'tag', name: grp().label }, remote: null }))}
              {viewItems(grp())}
              <MenuSep />
              <MenuItem label="Delete tag…" danger onClick={deleteTag(grp().label)} />
              {tagRemoteItems(grp().label, true)}
            </Show>

            <Show when={grp().kind === 'stash'}>
              <MenuItem label="Apply stash" onClick={stashOp('cmd_stash_apply', grp().label, `Applied ${grp().label}`)} />
              <MenuItem label="Pop stash" onClick={stashOp('cmd_stash_pop', grp().label, `Popped ${grp().label}`)} />
              <MenuItem label="Explain with AI" onClick={explainStashAt(grp().label)} />
              {viewItems(grp())}
              <MenuSep />
              <MenuItem label="Drop stash…" danger onClick={stashOp('cmd_stash_drop', grp().label, `Dropped ${grp().label}`)} />
            </Show>
          </>
        )}
      </Show>
    </MenuShell>
  );
}
