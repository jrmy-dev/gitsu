import { For, Show, createEffect, createMemo, createResource, createSignal, onCleanup } from 'solid-js';
import type { JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { invoke } from '@tauri-apps/api/core';
import {
  getActiveRepo, sidebarSections, toggleSidebarSection, repoVersion, notifyRepoChanged,
  openRepo, setSelectedCommitSha, selectedCommitSha,
} from '../stores/repoStore';
import { openModal, setPrPanelOpen, appSettings } from '../stores/appStore';
import type { BranchInfo, TagInfo, StashInfo, WorktreeInfo, MergeResult, RebaseResult } from '../types';
import type { SidebarSections } from '../stores/repoStore';
import { useDraggable, registerDropTarget } from '../dnd';
import type { DropInfo } from '../dnd';
import { confirm, promptText } from './ConfirmDialog';
import { showToast } from './Toast';
import { errorMessage, toastError } from '../utils/errorHandler';
import { validateRefName } from '../utils/refNames';
import { joinPath, matchesFilter, splitRemoteBranch } from '../utils/shellUtils';
import { loadPullRequests } from './PRPanel';
import type { PRLoadResult } from './PRPanel';
import { exclusive } from '../gitActions';
import { Icon } from '../icons';
import { focusFirstMenuItem, handleMenuKey, isContextMenuKey, menuPointFor, nextIndex } from '../utils/a11y';

interface SubmoduleInfo {
  path: string;
  url: string;
  branch: string;
  sha: string;
  is_initialized: boolean;
  has_changes: boolean;
}

interface SidebarData {
  repoId?: string;
  branches: BranchInfo[];
  tags: TagInfo[];
  stashes: StashInfo[];
  worktrees: WorktreeInfo[];
  submodules: SubmoduleInfo[];
  errors: string[];
}

const EMPTY: SidebarData = { branches: [], tags: [], stashes: [], worktrees: [], submodules: [], errors: [] };

// ── Context menu ────────────────────────────────────────────────────────────

type MenuItem = { label: string; onClick: () => void; danger?: boolean; disabled?: boolean } | 'sep';
interface MenuState { x: number; y: number; items: MenuItem[] }

const [menu, setMenu] = createSignal<MenuState | null>(null);

function showMenu(x: number, y: number, items: MenuItem[]) {
  const height = items.reduce((h, it) => h + (it === 'sep' ? 9 : 28), 12);
  setMenu({
    x: Math.min(x, window.innerWidth - 236),
    y: Math.max(8, Math.min(y, window.innerHeight - height - 8)),
    items,
  });
}

function openMenu(e: MouseEvent, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  showMenu(e.clientX, e.clientY, items);
}

/** Keyboard equivalent of openMenu: the menu appears under the focused row. */
function openMenuAt(el: Element, items: MenuItem[]) {
  const p = menuPointFor(el);
  showMenu(p.x, p.y, items);
}

function ContextMenu() {
  let menuEl: HTMLDivElement | undefined;
  createEffect(() => {
    if (!menu()) return;
    const opener = document.activeElement as HTMLElement | null;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      else if (e.key === 'Tab') { e.preventDefault(); close(); }
      else if (menuEl) handleMenuKey(e, menuEl);
    };
    queueMicrotask(() => { if (menuEl) focusFirstMenuItem(menuEl); });
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest?.('.sb-ctx-menu')) close();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    onCleanup(() => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
      // Give focus back to the row the menu was opened from (keyboard users).
      const active = document.activeElement;
      if (opener?.isConnected && (!active || active === document.body || menuEl?.contains(active))) opener.focus({ preventScroll: true });
    });
  });

  return (
    <Show when={menu()}>
      {(m) => (
        <Portal>
          <div ref={menuEl} class="sb-ctx-menu" role="menu" style={{ left: `${m().x}px`, top: `${m().y}px` }} onContextMenu={e => e.preventDefault()}>
            <For each={m().items}>
              {(item) => item === 'sep'
                ? <div class="sb-ctx-sep" />
                : (
                  <button
                    class="sb-ctx-item"
                    role="menuitem"
                    classList={{ danger: !!item.danger }}
                    disabled={item.disabled}
                    onClick={() => { setMenu(null); item.onClick(); }}
                  >{item.label}</button>
                )}
            </For>
          </div>
        </Portal>
      )}
    </Show>
  );
}

// ── Section shell ───────────────────────────────────────────────────────────

interface SidebarSectionProps {
  label: string;
  sectionKey: keyof SidebarSections;
  count?: number;
  action?: JSX.Element;
  forceOpen?: boolean;
  children: JSX.Element;
}

function SidebarSection(props: SidebarSectionProps) {
  const open = () => props.forceOpen || sidebarSections()[props.sectionKey];

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleSidebarSection(props.sectionKey); }
    else if (e.key === 'ArrowRight' && !open()) { e.preventDefault(); toggleSidebarSection(props.sectionKey); }
    else if (e.key === 'ArrowLeft' && open() && !props.forceOpen) { e.preventDefault(); toggleSidebarSection(props.sectionKey); }
  };

  return (
    <div class="sidebar-section" data-section={props.sectionKey} role="none">
      <div
        class="sidebar-section-header"
        role="treeitem"
        aria-level={1}
        aria-expanded={open()}
        tabIndex={-1}
        data-nav=""
        onClick={() => toggleSidebarSection(props.sectionKey)}
        onKeyDown={onKeyDown}
      >
        <svg
          class="sidebar-chevron"
          classList={{ collapsed: !open() }}
          width="12" height="12" viewBox="0 0 12 12" fill="none"
        >
          <path d="M3 4.5l3 3 3-3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        </svg>
        <span class="sidebar-section-label">{props.label}</span>
        <Show when={props.count !== undefined}>
          <span class="sidebar-section-count">{props.count}</span>
        </Show>
        <Show when={props.action}>
          <div class="sidebar-section-action" onClick={e => e.stopPropagation()}>
            {props.action}
          </div>
        </Show>
      </div>
      <div class="sidebar-section-body" classList={{ open: open() }} role="group">
        <div class="sidebar-section-inner" role="none">
          {props.children}
        </div>
      </div>
    </div>
  );
}

function EmptyRow(props: { text: string }) {
  return <div class="sidebar-empty-row">{props.text}</div>;
}

// ── Tree row: one template (icon + name + meta) for every kind of entry ──────

interface TreeRowProps {
  class: string;
  classList?: Record<string, boolean>;
  icon: JSX.Element;
  name: string;
  /** Refs and paths are monospace; free text (stash messages, PR titles) is not. */
  mono?: boolean;
  meta?: JSX.Element;
  title?: string;
  level?: number;
  selected?: boolean;
  ref?: (el: HTMLDivElement) => void;
  /** Click / Space. */
  onSelect?: () => void;
  /** Double-click / Enter (checkout, open…). Enter falls back to onSelect. */
  onActivate?: () => void;
  onMouseDown?: (e: MouseEvent) => void;
  menu?: () => MenuItem[];
}

function TreeRow(props: TreeRowProps) {
  return (
    <div
      ref={props.ref}
      class={`sb-row ${props.class}`}
      classList={props.classList}
      role="treeitem"
      aria-level={props.level ?? 2}
      aria-selected={!!props.selected}
      tabIndex={-1}
      data-nav=""
      title={props.title}
      onMouseDown={(e) => props.onMouseDown?.(e)}
      onClick={() => props.onSelect?.()}
      onDblClick={() => props.onActivate?.()}
      onContextMenu={(e) => { const m = props.menu; if (m) openMenu(e, m()); }}
      onKeyDown={(e) => {
        if (isContextMenuKey(e)) {
          const m = props.menu;
          if (m) { e.preventDefault(); openMenuAt(e.currentTarget, m()); }
          return;
        }
        if (e.key === 'Enter') { e.preventDefault(); (props.onActivate ?? props.onSelect)?.(); }
        else if (e.key === ' ') { e.preventDefault(); props.onSelect?.(); }
      }}
    >
      <span class="sb-row-icon" aria-hidden="true">{props.icon}</span>
      <span class="sb-row-name" classList={{ 'branch-row-name': !!props.mono, 'stash-msg': !props.mono }}>{props.name}</span>
      <Show when={props.meta}><span class="sb-row-meta">{props.meta}</span></Show>
    </div>
  );
}

// ── Operations ──────────────────────────────────────────────────────────────

async function confirmDestructive(opts: Parameters<typeof confirm>[0]): Promise<boolean> {
  if (!appSettings().confirm_destructive_ops) return true;
  return confirm({ dangerConfirm: true, ...opts });
}

/** Runs a mutating command, toasts the outcome and always refreshes repo views. */
async function runOp(failTitle: string, fn: () => Promise<string | void>): Promise<boolean> {
  try {
    const msg = await fn();
    if (msg) showToast(msg, 'success');
    return true;
  } catch (e) {
    toastError(e, failTitle);
    return false;
  } finally {
    notifyRepoChanged();
  }
}

function handleMergeLike(result: MergeResult | RebaseResult, op: 'Merge' | 'Rebase', success: string): string | void {
  if (result.success) return success;
  showToast(`${op} stopped on conflicts`, 'warn',
    `${result.conflicts.length} conflicted file${result.conflicts.length === 1 ? '' : 's'} — resolve them to continue.`);
  openModal('conflicts');
}

export function Sidebar() {
  const repo = () => getActiveRepo();
  const repoId = () => repo()?.id;
  const [filter, setFilter] = createSignal('');
  const [busy, setBusy] = createSignal<string | null>(null);

  // Promise.allSettled: one failing list (e.g. submodules) must not blank the others.
  const [data] = createResource(
    () => {
      const id = repoId();
      return id ? { id, v: repoVersion() } : undefined;
    },
    async ({ id }): Promise<SidebarData> => {
      const results = await Promise.allSettled([
        invoke<BranchInfo[]>('cmd_list_branches', { repoId: id }),
        invoke<TagInfo[]>('cmd_list_tags', { repoId: id }),
        invoke<StashInfo[]>('cmd_list_stashes', { repoId: id }),
        invoke<WorktreeInfo[]>('cmd_list_worktrees', { repoId: id }),
        invoke<SubmoduleInfo[]>('cmd_list_submodules', { repoId: id }),
      ]);
      const val = <T,>(r: PromiseSettledResult<T>, fallback: T): T => (r.status === 'fulfilled' ? r.value : fallback);
      return {
        repoId: id,
        branches: val(results[0], []),
        tags: val(results[1], []),
        stashes: val(results[2], []),
        worktrees: val(results[3], []),
        submodules: val(results[4], []),
        errors: results.filter(r => r.status === 'rejected').map(r => errorMessage((r as PromiseRejectedResult).reason)),
      };
    },
  );

  // Keep showing the previous lists while a refresh is in flight (no flicker), but never
  // another repository's lists: clear on switch until the new repo's data arrives.
  const [snapshot, setSnapshot] = createSignal<SidebarData>(EMPTY);
  let shownRepo: string | undefined;
  createEffect(() => {
    const id = repoId();
    if (id !== shownRepo) { shownRepo = id; setSnapshot(EMPTY); }
    if (!id) return;
    const d = data();
    if (d && !data.loading && d.repoId === id) setSnapshot(d);
  });

  // PRs are remote API calls: load only when the section is open, not on every repo change.
  const [prs, { refetch: refetchPrs }] = createResource<PRLoadResult, string>(
    () => (sidebarSections().prs ? repoId() : undefined),
    (id) => loadPullRequests(id),
  );

  const f = () => filter();
  const branches = () => snapshot().branches;
  const head = () => branches().find(b => b.is_local && b.is_head);
  const localBranches = createMemo(() => branches().filter(b => b.is_local && matchesFilter(b.name, f())));
  const remoteGroups = createMemo(() => {
    const groups = new Map<string, BranchInfo[]>();
    for (const b of branches()) {
      if (b.is_local || b.name.endsWith('/HEAD') || !matchesFilter(b.name, f())) continue;
      const { remote } = splitRemoteBranch(b.name);
      if (!groups.has(remote)) groups.set(remote, []);
      groups.get(remote)!.push(b);
    }
    return [...groups.entries()].map(([remote, list]) => ({ remote, list }));
  });
  const remoteCount = () => remoteGroups().reduce((n, g) => n + g.list.length, 0);
  const tags = createMemo(() => snapshot().tags.filter(t => matchesFilter(t.name, f())));
  const stashes = createMemo(() => snapshot().stashes.filter(s => matchesFilter(`stash@{${s.index}} ${s.message}`, f())));
  const worktrees = createMemo(() => snapshot().worktrees.filter(w => !w.is_main && matchesFilter(`${w.branch} ${w.path}`, f())));
  const submodules = createMemo(() => snapshot().submodules.filter(s => matchesFilter(s.path, f())));
  const filtering = () => f().trim().length > 0;
  const remoteNames = () => remoteGroups().map(g => g.remote);
  const defaultRemote = () => (remoteNames().includes('origin') ? 'origin' : remoteNames()[0] ?? 'origin');

  /** Row busy marker + repository lock (no other mutation may run meanwhile). */
  async function guarded(key: string, fn: () => Promise<unknown>) {
    const id = repoId();
    if (busy() || !id) return;
    setBusy(key);
    try { await exclusive(id, key.split(':')[0], fn); } finally { setBusy(null); }
  }

  // ── Branch actions ──

  const checkout = (refName: string, label = refName) => guarded(`checkout:${refName}`, () =>
    runOp('Checkout failed', async () => {
      await invoke('cmd_checkout', { repoId: repoId(), refName });
      return `Checked out ${label}`;
    }));

  const mergeIntoCurrent = (from: string) => guarded(`merge:${from}`, async () => {
    const cur = head()?.name ?? 'HEAD';
    const ok = await confirm({ title: 'Merge branch', message: `Merge ${from} into ${cur}?`, confirmLabel: 'Merge' });
    if (!ok) return;
    await runOp('Merge failed', async () => {
      const res = await invoke<MergeResult>('cmd_merge', { repoId: repoId(), fromBranch: from, commitMessage: null });
      return handleMergeLike(res, 'Merge', `Merged ${from} into ${cur}`);
    });
  });

  const rebaseCurrentOnto = (onto: string) => guarded(`rebase:${onto}`, async () => {
    const cur = head()?.name ?? 'HEAD';
    const ok = await confirm({ title: 'Rebase branch', message: `Rebase ${cur} onto ${onto}? Commits of ${cur} will be rewritten.`, confirmLabel: 'Rebase' });
    if (!ok) return;
    await runOp('Rebase failed', async () => {
      const res = await invoke<RebaseResult>('cmd_rebase', { repoId: repoId(), ontoBranch: onto });
      return handleMergeLike(res, 'Rebase', `Rebased ${cur} onto ${onto}`);
    });
  });

  const renameBranch = async (oldName: string) => {
    const newName = await promptText({
      title: 'Rename branch',
      label: 'New name',
      initial: oldName,
      confirmLabel: 'Rename',
      validate: v => (v === oldName ? 'Choose a different name' : validateRefName(v, 'branch')),
    });
    if (!newName) return;
    await guarded(`rename:${oldName}`, () => runOp('Rename failed', async () => {
      await invoke('cmd_rename_branch', { repoId: repoId(), oldName, newName });
      return `Renamed ${oldName} → ${newName}`;
    }));
  };

  const deleteBranch = async (name: string) => {
    const ok = await confirmDestructive({ title: 'Delete branch', message: `Delete local branch ${name}?`, confirmLabel: 'Delete' });
    if (!ok) return;
    await guarded(`delete:${name}`, async () => {
      try {
        await invoke('cmd_delete_branch', { repoId: repoId(), name, force: false });
        showToast(`Deleted ${name}`, 'success');
      } catch (e) {
        const msg = errorMessage(e);
        if (!/not fully merged|unmerged|not merged/i.test(msg)) { toastError(e, 'Delete failed'); return; }
        const force = await confirm({
          title: 'Branch not fully merged',
          message: `${name} has commits that are not merged anywhere. Delete it anyway? Those commits may be lost.`,
          confirmLabel: 'Force delete',
          dangerConfirm: true,
        });
        if (!force) return;
        try {
          await invoke('cmd_delete_branch', { repoId: repoId(), name, force: true });
          showToast(`Deleted ${name}`, 'success');
        } catch (e2) { toastError(e2, 'Delete failed'); }
      } finally {
        notifyRepoChanged();
      }
    });
  };

  const pushBranch = (name: string) => guarded(`push:${name}`, () =>
    runOp('Push failed', async () => {
      // Pushing with an explicit remote + branch also sets the upstream.
      await invoke('cmd_push', { repoId: repoId(), remote: defaultRemote(), branch: name, force: null });
      return `Pushed ${name} to ${defaultRemote()}`;
    }));

  const deleteRemoteBranch = async (fullName: string) => {
    const { remote, branch } = splitRemoteBranch(fullName);
    const ok = await confirmDestructive({
      title: 'Delete remote branch',
      message: `Delete ${branch} on ${remote}? This removes it for everyone using that remote.`,
      confirmLabel: 'Delete on remote',
    });
    if (!ok) return;
    await guarded(`delete-remote:${fullName}`, () => runOp('Delete remote branch failed', async () => {
      await invoke('cmd_delete_remote_branch', { repoId: repoId(), remote, branch });
      return `Deleted ${fullName}`;
    }));
  };

  const copyText = async (text: string) => {
    try { await navigator.clipboard.writeText(text); showToast('Copied to clipboard', 'success', text); }
    catch (e) { toastError(e, 'Copy failed'); }
  };

  const localMenu = (b: BranchInfo): MenuItem[] => [
    { label: `Checkout ${b.name}`, onClick: () => checkout(b.name), disabled: b.is_head },
    'sep',
    { label: `Merge ${b.name} into ${head()?.name ?? 'current'}`, onClick: () => mergeIntoCurrent(b.name), disabled: b.is_head },
    { label: `Rebase ${head()?.name ?? 'current'} onto ${b.name}`, onClick: () => rebaseCurrentOnto(b.name), disabled: b.is_head },
    'sep',
    { label: `Push to ${defaultRemote()}${b.upstream ? '' : ' (set upstream)'}`, onClick: () => pushBranch(b.name), disabled: remoteNames().length === 0 },
    { label: 'Create branch from here…', onClick: () => openModal('new-branch', { from: b.name, sha: b.target_sha }) },
    { label: 'Rename…', onClick: () => renameBranch(b.name) },
    { label: 'Copy branch name', onClick: () => copyText(b.name) },
    'sep',
    { label: 'Delete…', onClick: () => deleteBranch(b.name), danger: true, disabled: b.is_head },
  ];

  const remoteMenu = (b: BranchInfo): MenuItem[] => {
    const { branch } = splitRemoteBranch(b.name);
    const hasLocal = branches().some(x => x.is_local && x.name === branch);
    return [
      { label: hasLocal ? `Checkout ${branch}` : `Checkout as local branch ${branch}`, onClick: () => checkout(hasLocal ? branch : b.name, branch) },
      { label: `Merge ${b.name} into ${head()?.name ?? 'current'}`, onClick: () => mergeIntoCurrent(b.name) },
      { label: `Rebase ${head()?.name ?? 'current'} onto ${b.name}`, onClick: () => rebaseCurrentOnto(b.name) },
      'sep',
      { label: 'Copy branch name', onClick: () => copyText(b.name) },
      { label: `Delete ${branch} on ${splitRemoteBranch(b.name).remote}…`, onClick: () => deleteRemoteBranch(b.name), danger: true },
    ];
  };

  // ── Tag actions ──

  const deleteTag = async (name: string) => {
    const ok = await confirmDestructive({ title: 'Delete tag', message: `Delete local tag ${name}? The tag stays on remotes it was pushed to.`, confirmLabel: 'Delete' });
    if (!ok) return;
    await guarded(`tag:${name}`, () => runOp('Delete tag failed', async () => {
      await invoke('cmd_delete_tag', { repoId: repoId(), name });
      return `Deleted tag ${name}`;
    }));
  };

  const pushTags = () => guarded('push-tags', () => runOp('Push tags failed', async () => {
    await invoke('cmd_push_tags', { repoId: repoId(), remote: defaultRemote() });
    return `Pushed tags to ${defaultRemote()}`;
  }));

  const pushTag = (name: string) => guarded(`push-tag:${name}`, () => runOp('Push tag failed', async () => {
    await invoke('cmd_push_tag', { repoId: repoId(), remote: defaultRemote(), tag: name });
    return `Pushed ${name} to ${defaultRemote()}`;
  }));

  const deleteRemoteTag = async (name: string) => {
    const ok = await confirmDestructive({
      title: 'Delete remote tag',
      message: `Delete tag ${name} on ${defaultRemote()}? The local tag is kept.`,
      confirmLabel: 'Delete on remote',
    });
    if (!ok) return;
    await guarded(`delete-remote-tag:${name}`, () => runOp('Delete remote tag failed', async () => {
      await invoke('cmd_delete_remote_tag', { repoId: repoId(), remote: defaultRemote(), tag: name });
      return `Deleted ${name} on ${defaultRemote()}`;
    }));
  };

  const tagMenu = (t: TagInfo): MenuItem[] => [
    { label: 'Show commit', onClick: () => setSelectedCommitSha(t.sha) },
    { label: `Checkout ${t.name} (detached)`, onClick: () => checkout(t.name) },
    { label: 'Create branch from tag…', onClick: () => openModal('new-branch', { from: t.name, sha: t.sha }) },
    { label: `Push ${t.name} to ${defaultRemote()}`, onClick: () => pushTag(t.name), disabled: remoteNames().length === 0 },
    { label: `Push all tags to ${defaultRemote()}`, onClick: pushTags, disabled: remoteNames().length === 0 },
    { label: 'Copy tag name', onClick: () => copyText(t.name) },
    'sep',
    { label: 'Delete…', onClick: () => deleteTag(t.name), danger: true },
    { label: `Delete on ${defaultRemote()}…`, onClick: () => deleteRemoteTag(t.name), danger: true, disabled: remoteNames().length === 0 },
  ];

  // ── Stash actions ──

  const stashOp = (cmd: 'cmd_stash_apply' | 'cmd_stash_pop' | 'cmd_stash_drop', s: StashInfo, verb: string) =>
    guarded(`stash:${s.index}`, () => runOp(`${verb} failed`, async () => {
      await invoke(cmd, { repoId: repoId(), index: s.index });
      return `${verb === 'Apply' ? 'Applied' : verb === 'Pop' ? 'Popped' : 'Dropped'} stash@{${s.index}}`;
    }));

  const dropStash = async (s: StashInfo) => {
    const ok = await confirmDestructive({ title: 'Drop stash', message: `Drop stash@{${s.index}} “${s.message}”? This cannot be undone.`, confirmLabel: 'Drop' });
    if (ok) await stashOp('cmd_stash_drop', s, 'Drop');
  };

  const stashMenu = (s: StashInfo): MenuItem[] => [
    { label: 'Apply', onClick: () => stashOp('cmd_stash_apply', s, 'Apply') },
    { label: 'Pop', onClick: () => stashOp('cmd_stash_pop', s, 'Pop') },
    { label: 'Show stash commit', onClick: () => setSelectedCommitSha(s.sha) },
    'sep',
    { label: 'Drop…', onClick: () => dropStash(s), danger: true },
  ];

  // ── Worktree / submodule actions ──

  const openAsTab = (path: string) => guarded(`open:${path}`, async () => {
    try { await openRepo(path); } catch (e) { toastError(e, 'Could not open'); }
  });

  const removeWorktree = async (wt: WorktreeInfo) => {
    const ok = await confirmDestructive({ title: 'Remove worktree', message: `Remove the worktree at ${wt.path}?`, confirmLabel: 'Remove' });
    if (!ok) return;
    await guarded(`wt:${wt.path}`, () => runOp('Remove worktree failed', async () => {
      await invoke('cmd_remove_worktree', { repoId: repoId(), path: wt.path, force: false });
      return 'Worktree removed';
    }));
  };

  const updateSubmodules = (path: string | null) => guarded(`sub:${path ?? '*'}`, () =>
    runOp('Submodule update failed', async () => {
      await invoke('cmd_update_submodules', { repoId: repoId(), path, recursive: path === null, init: true });
      return path ? `Updated ${path}` : 'Submodules updated';
    }));

  const syncSubmodules = () => guarded('sync-submodules:*', () =>
    runOp('Submodule sync failed', async () => {
      await invoke('cmd_sync_submodules', { repoId: repoId(), recursive: true });
      return 'Submodule URLs synced from .gitmodules';
    }));

  // ── Drag & drop between branches (radial menu: merge / rebase / compare) ──

  const onBranchDrop = (target: BranchInfo) => async (info: DropInfo) => {
    const cur = head();
    if (info.sourceKind === 'branch') {
      const source = info.sourceId;
      if (source === target.name) return;
      if (info.action === 'merge') {
        if (target.is_head) return mergeIntoCurrent(source);
        showToast(`Checkout ${target.name} first to merge into it`, 'info');
      } else if (info.action === 'rebase') {
        if (cur?.name === source) return rebaseCurrentOnto(target.name);
        showToast(`Checkout ${source} first to rebase it`, 'info');
      } else {
        openModal('compare', { base: target.name, target: source });
      }
    } else if (info.sourceKind === 'commit') {
      if (!target.is_head) { showToast(`Checkout ${target.name} first`, 'info'); return; }
      const sha = info.sourceId;
      if (info.action === 'cherry-pick') {
        await guarded(`pick:${sha}`, () => runOp('Cherry-pick failed', async () => {
          await invoke('cmd_cherry_pick', { repoId: repoId(), commitSha: sha });
          return `Cherry-picked ${sha.slice(0, 7)} onto ${target.name}`;
        }));
      } else if (info.action === 'reset-branch') {
        const ok = await confirmDestructive({ title: 'Reset branch', message: `Reset ${target.name} to ${sha.slice(0, 7)}? Local changes are kept (mixed reset).`, confirmLabel: 'Reset' });
        if (!ok) return;
        await guarded(`reset:${sha}`, () => runOp('Reset failed', async () => {
          await invoke('cmd_reset', { repoId: repoId(), toSha: sha, mode: 'mixed' });
          return `Reset ${target.name} to ${sha.slice(0, 7)}`;
        }));
      }
    }
  };

  // ── Keyboard: roving tabindex over the tree (one Tab stop, arrows move) ──
  let treeEl: HTMLDivElement | undefined;
  const allNav = () => (treeEl ? [...treeEl.querySelectorAll<HTMLElement>('[data-nav]')] : []);
  const visibleNav = () => allNav().filter(el => !el.closest('.sidebar-section-body:not(.open)'));
  const setRoving = (target: HTMLElement | undefined) => {
    for (const el of allNav()) el.tabIndex = el === target ? 0 : -1;
  };
  const ensureRoving = () => {
    const items = visibleNav();
    setRoving(items.find(el => el.tabIndex === 0) ?? items[0]);
  };
  createEffect(() => {
    snapshot(); sidebarSections(); filter(); void prs.state;
    queueMicrotask(ensureRoving);
  });

  const onTreeKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const cur = e.target as HTMLElement;
    if (!cur.hasAttribute('data-nav')) return;
    const items = visibleNav();
    const idx = nextIndex(items.indexOf(cur), items.length, e.key, false);
    if (idx >= 0) {
      e.preventDefault();
      items[idx]?.focus();
    } else if (e.key === 'ArrowLeft' && !cur.classList.contains('sidebar-section-header')) {
      e.preventDefault();
      cur.closest('.sidebar-section')?.querySelector<HTMLElement>('.sidebar-section-header')?.focus();
    } else if (e.key === 'ArrowRight' && cur.classList.contains('sidebar-section-header') && cur.getAttribute('aria-expanded') === 'true') {
      const next = items[items.indexOf(cur) + 1];
      if (next && !next.classList.contains('sidebar-section-header')) { e.preventDefault(); next.focus(); }
    }
  };
  const onTreeFocusIn = (e: FocusEvent) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-nav]');
    if (t && t.tabIndex !== 0) setRoving(t);
  };

  const prCount = () => {
    const r = prs();
    return r?.kind === 'ok' ? r.prs.length : undefined;
  };

  return (
    <div class="sidebar">
      <div class="sidebar-header">
        <div class="sidebar-logo" aria-hidden="true">
          <div class="sidebar-logo-mark">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="white" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
              <path d="M8 2c3 0 4.5 2 4.5 4.5v3c0 .5-.3.8-.8.8H4.3c-.5 0-.8-.3-.8-.8v-3C3.5 4 5 2 8 2Z"/>
              <path d="M5 10.5v3M6.5 11v3M8 11.5v3M9.5 11v3M11 10.5v3"/>
              <circle cx="6.5" cy="6" r="0.7" fill="white" stroke="none"/>
              <circle cx="9.5" cy="6" r="0.7" fill="white" stroke="none"/>
            </svg>
          </div>
        </div>
        <div class="sidebar-repo" title={repo()?.path ?? ''}>
          <span class="sidebar-repo-name">{repo()?.name ?? 'No repository'}</span>
          <Show when={repo()}>
            {(r) => <span class="sidebar-repo-branch">{r().branch || '(detached HEAD)'}</span>}
          </Show>
        </div>
      </div>

      <Show when={repo()}>
        <div class="sidebar-filter">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>
          <input
            placeholder="Filter branches, tags…"
            aria-label="Filter sidebar"
            value={filter()}
            onInput={e => setFilter(e.currentTarget.value)}
            onKeyDown={e => { if (e.key === 'Escape' && filter()) { e.stopPropagation(); setFilter(''); } }}
          />
          <Show when={filter()}>
            <button class="sidebar-filter-clear" aria-label="Clear filter" onClick={() => setFilter('')}>×</button>
          </Show>
        </div>
      </Show>

      <div
        class="sidebar-scroll"
        ref={treeEl}
        role="tree"
        aria-label="Branches, remotes, tags and stashes"
        onKeyDown={onTreeKeyDown}
        onFocusIn={onTreeFocusIn}
      >
        <Show when={repo()} fallback={
          <div class="sidebar-no-repo">
            Open a repository to see its branches, tags and stashes.
            <button class="sidebar-add-btn-text" onClick={() => openModal('repo-picker')}>Open repository…</button>
          </div>
        }>
          <Show when={snapshot().errors.length > 0}>
            <div class="sidebar-error" title={snapshot().errors.join('\n')}>Some lists failed to load: {snapshot().errors[0]}</div>
          </Show>

          <SidebarSection
            label="Local"
            sectionKey="local"
            count={localBranches().length}
            forceOpen={filtering()}
            action={<button class="sidebar-add-btn" onClick={() => openModal('new-branch')} title="New branch" aria-label="New branch">+</button>}
          >
            <For each={localBranches()} fallback={<EmptyRow text={filtering() ? 'No match' : 'No local branches'} />}>
              {(branch) => {
                const dnd = useDraggable({ kind: 'branch', id: branch.name, payload: branch, ghost: () => null as any });
                let rowEl: HTMLDivElement | undefined;
                createEffect(() => {
                  if (!rowEl) return;
                  const clean = registerDropTarget(rowEl, { kind: 'branch', id: branch.name }, ['commit', 'branch'], (info) => { void onBranchDrop(branch)(info); });
                  onCleanup(clean);
                });
                return (
                  <TreeRow
                    ref={el => rowEl = el}
                    class="sidebar-branch-row"
                    classList={{
                      head: branch.is_head,
                      selected: selectedCommitSha() === branch.target_sha,
                      busy: busy()?.endsWith(`:${branch.name}`) ?? false,
                    }}
                    selected={selectedCommitSha() === branch.target_sha}
                    title={`${branch.name} · ${branch.target_sha.slice(0, 7)}${branch.is_head ? ' (current)' : ' — double-click or Enter to checkout'}`}
                    icon={branch.is_head ? Icon.check(12) : Icon.branch(13)}
                    name={branch.name}
                    mono
                    meta={
                      <>
                        <Show when={(branch.ahead ?? 0) > 0}><span class="sidebar-ab ahead" title="Commits ahead of upstream">↑{branch.ahead}</span></Show>
                        <Show when={(branch.behind ?? 0) > 0}><span class="sidebar-ab behind" title="Commits behind upstream">↓{branch.behind}</span></Show>
                        <Show when={branch.is_head}><span class="head-pill">HEAD</span></Show>
                      </>
                    }
                    onMouseDown={dnd.onMouseDown}
                    onSelect={() => setSelectedCommitSha(branch.target_sha)}
                    onActivate={() => { if (!branch.is_head) void checkout(branch.name); else setSelectedCommitSha(branch.target_sha); }}
                    menu={() => localMenu(branch)}
                  />
                );
              }}
            </For>
          </SidebarSection>

          <SidebarSection label="Remotes" sectionKey="remotes" count={remoteCount()} forceOpen={filtering()}>
            <For each={remoteGroups()} fallback={<EmptyRow text={filtering() ? 'No match' : 'No remote branches'} />}>
              {(group) => (
                <>
                  <div class="sb-row sidebar-remote-group" role="none">
                    <span class="sb-row-icon" aria-hidden="true">{Icon.cloud(13)}</span>
                    <span class="sb-row-name branch-row-name">{group.remote}</span>
                  </div>
                  <For each={group.list}>
                    {(branch) => (
                      <TreeRow
                        class="sidebar-remote-row"
                        classList={{ selected: selectedCommitSha() === branch.target_sha }}
                        selected={selectedCommitSha() === branch.target_sha}
                        level={3}
                        title={`${branch.name} — double-click or Enter to checkout as a local tracking branch`}
                        icon={Icon.branch(13)}
                        name={splitRemoteBranch(branch.name).branch}
                        mono
                        onSelect={() => setSelectedCommitSha(branch.target_sha)}
                        onActivate={() => {
                          const { branch: local } = splitRemoteBranch(branch.name);
                          const hasLocal = branches().some(x => x.is_local && x.name === local);
                          void checkout(hasLocal ? local : branch.name, local);
                        }}
                        menu={() => remoteMenu(branch)}
                      />
                    )}
                  </For>
                </>
              )}
            </For>
          </SidebarSection>

          <SidebarSection
            label="Pull requests"
            sectionKey="prs"
            count={prCount()}
            action={<button class="sidebar-add-btn" onClick={() => refetchPrs()} title="Refresh pull requests" aria-label="Refresh pull requests">↻</button>}
          >
            <Show when={prs.loading}><EmptyRow text="Loading…" /></Show>
            <Show when={prs()?.kind === 'ok'}>
              <For each={(prs() as Extract<PRLoadResult, { kind: 'ok' }>).prs.slice(0, 8)} fallback={<EmptyRow text="No open pull requests" />}>
                {(pr) => (
                  <TreeRow
                    class="sidebar-pr-row"
                    title={pr.title}
                    icon={Icon.pullRequest(13)}
                    name={pr.title}
                    meta={<span class="sb-meta-mono">#{pr.number}</span>}
                    onSelect={() => setPrPanelOpen(true)}
                  />
                )}
              </For>
            </Show>
            <Show when={prs()?.kind === 'no-remote'}><EmptyRow text="No GitHub/GitLab/Bitbucket remote" /></Show>
            <Show when={prs()?.kind === 'unauth'}>
              <div class="sidebar-footer-action">
                <button class="sidebar-add-btn-text" onClick={() => openModal('settings', 'accounts')}>Connect account…</button>
              </div>
            </Show>
            <Show when={prs()?.kind === 'error'}><EmptyRow text="Could not load pull requests" /></Show>
            <div class="sidebar-pr-empty">
              <button class="sidebar-view-all" onClick={() => setPrPanelOpen(true)}>View all →</button>
            </div>
          </SidebarSection>

          <SidebarSection
            label="Tags"
            sectionKey="tags"
            count={tags().length}
            forceOpen={filtering()}
            action={
              <>
                <button class="sidebar-add-btn" onClick={() => openModal('new-tag')} title="New tag" aria-label="New tag">+</button>
                <button class="sidebar-add-btn" onClick={pushTags} title={`Push all tags to ${defaultRemote()}`} aria-label="Push tags" disabled={remoteNames().length === 0}>↑</button>
              </>
            }
          >
            <For each={tags()} fallback={<EmptyRow text={filtering() ? 'No match' : 'No tags'} />}>
              {(tag) => (
                <TreeRow
                  class="sidebar-tag-row"
                  classList={{ selected: selectedCommitSha() === tag.sha }}
                  selected={selectedCommitSha() === tag.sha}
                  title={`${tag.name} · ${tag.sha.slice(0, 7)}`}
                  icon={Icon.tag(12)}
                  name={tag.name}
                  mono
                  meta={<span class="sb-meta-mono">{tag.sha?.slice(0, 7)}</span>}
                  onSelect={() => setSelectedCommitSha(tag.sha)}
                  menu={() => tagMenu(tag)}
                />
              )}
            </For>
          </SidebarSection>

          <SidebarSection
            label="Stashes"
            sectionKey="stash"
            count={stashes().length}
            forceOpen={filtering()}
            action={<button class="sidebar-add-btn" onClick={() => openModal('stash')} title="Stash changes" aria-label="Stash changes">+</button>}
          >
            <For each={stashes()} fallback={<EmptyRow text={filtering() ? 'No match' : 'No stashes'} />}>
              {(stash) => (
                <TreeRow
                  class="sidebar-stash-row"
                  title={`${stash.message} — double-click to apply, right-click for more`}
                  icon={Icon.stashBox(13)}
                  name={stash.message}
                  meta={<span class="sb-meta-mono">stash@{'{'}{stash.index}{'}'}</span>}
                  onSelect={() => openModal('stash-actions', stash)}
                  onActivate={() => stashOp('cmd_stash_apply', stash, 'Apply')}
                  menu={() => stashMenu(stash)}
                />
              )}
            </For>
          </SidebarSection>

          <SidebarSection
            label="Worktrees"
            sectionKey="worktrees"
            count={worktrees().length}
            forceOpen={filtering()}
            action={<button class="sidebar-add-btn" onClick={() => openModal('add-worktree')} title="Add worktree" aria-label="Add worktree">+</button>}
          >
            <For each={worktrees()} fallback={
              <div class="sidebar-footer-action">
                <button class="sidebar-add-btn-text" onClick={() => openModal('add-worktree')}>+ Add worktree…</button>
              </div>
            }>
              {(wt) => (
                <TreeRow
                  class="sidebar-worktree-row"
                  title={`${wt.path} — double-click or Enter to open in a new tab`}
                  icon={Icon.worktree(13)}
                  name={wt.is_detached ? '(detached)' : wt.branch.replace('refs/heads/', '')}
                  mono
                  meta={
                    <>
                      <Show when={wt.is_locked}><span class="sidebar-badge" title="Locked worktree">locked</span></Show>
                      <span class="sb-meta-mono">{wt.head_sha.slice(0, 7)}</span>
                    </>
                  }
                  onActivate={() => openAsTab(wt.path)}
                  menu={() => [
                    { label: 'Open in new tab', onClick: () => openAsTab(wt.path) },
                    { label: 'Copy path', onClick: () => copyText(wt.path) },
                    'sep',
                    { label: 'Remove…', onClick: () => removeWorktree(wt), danger: true, disabled: wt.is_locked },
                  ]}
                />
              )}
            </For>
          </SidebarSection>

          <SidebarSection
            label="Submodules"
            sectionKey="submodules"
            count={submodules().length}
            forceOpen={filtering() && submodules().length > 0}
            action={<button class="sidebar-add-btn" onClick={() => updateSubmodules(null)} title="Update all submodules" aria-label="Update all submodules" disabled={submodules().length === 0}>↻</button>}
          >
            <For each={submodules()} fallback={<EmptyRow text={filtering() ? 'No match' : 'No submodules'} />}>
              {(sub) => {
                const fullPath = () => joinPath(repo()?.path ?? '', sub.path);
                return (
                  <TreeRow
                    class="sidebar-submodule-row"
                    title={`${sub.url}\n${sub.sha.slice(0, 7)} — double-click or Enter to open in a new tab`}
                    icon={Icon.submodule(13)}
                    name={sub.path}
                    mono
                    meta={
                      <>
                        <Show when={!sub.is_initialized}><span class="sidebar-badge warn">uninit</span></Show>
                        <Show when={sub.has_changes}><span class="sidebar-badge">modified</span></Show>
                        <span class="sb-meta-mono">{sub.sha.slice(0, 7)}</span>
                      </>
                    }
                    onActivate={() => { if (sub.is_initialized) openAsTab(fullPath()); }}
                    menu={() => [
                      { label: sub.is_initialized ? 'Update' : 'Initialize & update', onClick: () => updateSubmodules(sub.path) },
                      { label: 'Open in new tab', onClick: () => openAsTab(fullPath()), disabled: !sub.is_initialized },
                      { label: 'Sync URLs from .gitmodules', onClick: syncSubmodules },
                      { label: 'Copy URL', onClick: () => copyText(sub.url) },
                    ]}
                  />
                );
              }}
            </For>
          </SidebarSection>
        </Show>
      </div>

      <div class="sidebar-footer">
        <button class="sidebar-open-repo" onClick={() => openModal('repo-picker')}>
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M2 5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5Z"/>
          </svg>
          Open repository…
        </button>
        <button class="sidebar-settings-btn" onClick={() => openModal('settings')} title="Settings" aria-label="Settings">
          {Icon.gear(15)}
        </button>
      </div>

      <ContextMenu />
    </div>
  );
}
