import { For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { confirm, promptText } from '../ConfirmDialog';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';
import { runRepoAction } from '../../gitActions';
import { MenuShell, MenuHeader, MenuItem, MenuSep } from './GraphMenu';
import { RefGroupIcons } from './RefPills';
import { describeRefGroup, type RefGroup } from './graphModel';

interface RefContextMenuProps {
  repoId:  string;
  sha:     string;
  /** All ref groups on the commit; `group` picks the one the menu is for. */
  groups:  RefGroup[];
  group:   RefGroup | null;
  x:       number;
  y:       number;
  onPick:  (group: RefGroup) => void;
  onClose: () => void;
}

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
  await runRepoAction(
    repoId,
    () => invoke('cmd_checkout', { repoId, refName: target }),
    g.kind === 'remote' ? `Checked out ${target} (tracking branch)` : `Checked out ${target}`,
    'Checkout failed',
  );
}

export function RefContextMenu(props: RefContextMenuProps) {
  // Actions run after onClose() unmounts the menu: never read props from them.
  const repoId = props.repoId;
  const act = (fn: () => void | Promise<unknown>) => () => { props.onClose(); void fn(); };
  const g = () => props.group;

  const checkoutGroup = (group: RefGroup) => act(() => checkoutRef(repoId, group));

  const copyName = (name: string) => act(async () => {
    try { await navigator.clipboard.writeText(name); showToast('Name copied', 'success'); }
    catch (e) { toastError(e, 'Copy failed'); }
  });

  const deleteBranch = (name: string, force: boolean) => act(async () => {
    const ok = await confirm({
      title: force ? 'Force delete branch' : 'Delete branch',
      message: force
        ? `Delete local branch "${name}" even if it has unmerged commits? They may be lost.`
        : `Delete local branch "${name}"?`,
      confirmLabel: 'Delete',
      dangerConfirm: true,
    });
    if (!ok) return;
    await runRepoAction(
      repoId,
      () => invoke('cmd_delete_branch', { repoId, name, force }),
      `Deleted branch ${name}`, 'Delete branch failed',
    );
  });

  const pushBranch = (name: string, remote: string) => act(() => runRepoAction(
    repoId,
    () => invoke('cmd_push', { repoId, remote, branch: name, force: false }),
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
    const ok = await confirm({ title: 'Delete tag', message: `Delete local tag "${name}"?`, confirmLabel: 'Delete', dangerConfirm: true });
    if (!ok) return;
    await runRepoAction(repoId, () => invoke('cmd_delete_tag', { repoId, name }), `Deleted tag ${name}`, 'Delete tag failed');
  });

  const stashIndex = (label: string) => Number(/\{(\d+)\}/.exec(label)?.[1] ?? 0);
  const stashOp = (cmd: 'cmd_stash_apply' | 'cmd_stash_pop' | 'cmd_stash_drop', label: string, done: string) => act(async () => {
    if (cmd === 'cmd_stash_drop') {
      const ok = await confirm({ title: 'Drop stash', message: `Permanently delete ${label}?`, confirmLabel: 'Drop', dangerConfirm: true });
      if (!ok) return;
    }
    await runRepoAction(repoId, () => invoke(cmd, { repoId, index: stashIndex(label) }), done, 'Stash operation failed');
  });

  return (
    <MenuShell x={props.x} y={props.y} onClose={props.onClose}>
      <Show
        when={g()}
        fallback={
          <>
            <MenuHeader kind={`${props.groups.length} refs`} title={`on ${props.sha.slice(0, 7)}`} />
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
            <MenuHeader kind={grp().kind === 'branch' ? (grp().isHead ? 'current branch' : 'local branch') : grp().kind} title={grp().label} sub={grp().remotes.length && grp().kind === 'branch' ? `tracks ${grp().remotes.join(', ')}` : undefined} />

            <Show when={grp().kind === 'branch' && grp().local}>
              {(local) => (
                <>
                  <MenuItem label={`Checkout ${local()}`} disabled={grp().isHead} onClick={checkoutGroup(grp())} />
                  <MenuItem label={`Push ${local()}`} onClick={pushBranch(local(), grp().remotes[0] ? remoteOf(grp().remotes[0]) : 'origin')} />
                  <MenuItem label="Rename…" onClick={renameBranch(local())} />
                  <MenuItem label="Copy branch name" onClick={copyName(local())} />
                  <MenuSep />
                  <MenuItem label="Delete branch…" danger disabled={grp().isHead} onClick={deleteBranch(local(), false)} />
                  <MenuItem label="Force delete branch…" danger disabled={grp().isHead} onClick={deleteBranch(local(), true)} />
                </>
              )}
            </Show>

            <Show when={grp().kind === 'remote'}>
              <MenuItem label={`Checkout ${grp().label}`} hint="new local branch" onClick={checkoutGroup(grp())} />
              <MenuItem label="Copy branch name" onClick={copyName(grp().label)} />
            </Show>

            <Show when={grp().kind === 'tag'}>
              <MenuItem label={`Checkout ${grp().label}`} hint="detached" onClick={checkoutGroup(grp())} />
              <MenuItem label="Copy tag name" onClick={copyName(grp().label)} />
              <MenuSep />
              <MenuItem label="Delete tag…" danger onClick={deleteTag(grp().label)} />
            </Show>

            <Show when={grp().kind === 'stash'}>
              <MenuItem label="Apply stash" onClick={stashOp('cmd_stash_apply', grp().label, `Applied ${grp().label}`)} />
              <MenuItem label="Pop stash" onClick={stashOp('cmd_stash_pop', grp().label, `Popped ${grp().label}`)} />
              <MenuSep />
              <MenuItem label="Drop stash…" danger onClick={stashOp('cmd_stash_drop', grp().label, `Dropped ${grp().label}`)} />
            </Show>
          </>
        )}
      </Show>
    </MenuShell>
  );
}
