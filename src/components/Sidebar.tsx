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

/** Branch fields some backend versions add; rendered when present. */
type SidebarBranch = BranchInfo & { ahead?: number; behind?: number; upstream?: string | null };

interface SubmoduleInfo {
  path: string;
  url: string;
  branch: string;
  sha: string;
  is_initialized: boolean;
  has_changes: boolean;
}

interface SidebarData {
  branches: SidebarBranch[];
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

function openMenu(e: MouseEvent, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  const height = items.reduce((h, it) => h + (it === 'sep' ? 9 : 28), 12);
  setMenu({
    x: Math.min(e.clientX, window.innerWidth - 236),
    y: Math.max(8, Math.min(e.clientY, window.innerHeight - height - 8)),
    items,
  });
}

function ContextMenu() {
  createEffect(() => {
    if (!menu()) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
    };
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
    });
  });

  return (
    <Show when={menu()}>
      {(m) => (
        <Portal>
          <div class="sb-ctx-menu" role="menu" style={{ left: `${m().x}px`, top: `${m().y}px` }} onContextMenu={e => e.preventDefault()}>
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

  return (
    <div class="sidebar-section" data-section={props.sectionKey}>
      <div
        class="sidebar-section-header"
        role="button"
        aria-expanded={open()}
        onClick={() => toggleSidebarSection(props.sectionKey)}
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
      <div class="sidebar-section-body" classList={{ open: open() }}>
        <div class="sidebar-section-inner">
          {props.children}
        </div>
      </div>
    </div>
  );
}

function EmptyRow(props: { text: string }) {
  return <div class="sidebar-empty-row">{props.text}</div>;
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
        invoke<SidebarBranch[]>('cmd_list_branches', { repoId: id }),
        invoke<TagInfo[]>('cmd_list_tags', { repoId: id }),
        invoke<StashInfo[]>('cmd_list_stashes', { repoId: id }),
        invoke<WorktreeInfo[]>('cmd_list_worktrees', { repoId: id }),
        invoke<SubmoduleInfo[]>('cmd_list_submodules', { repoId: id }),
      ]);
      const val = <T,>(r: PromiseSettledResult<T>, fallback: T): T => (r.status === 'fulfilled' ? r.value : fallback);
      return {
        branches: val(results[0], []),
        tags: val(results[1], []),
        stashes: val(results[2], []),
        worktrees: val(results[3], []),
        submodules: val(results[4], []),
        errors: results.filter(r => r.status === 'rejected').map(r => errorMessage((r as PromiseRejectedResult).reason)),
      };
    },
  );

  // Keep showing the previous lists while a refresh is in flight (no flicker).
  const [snapshot, setSnapshot] = createSignal<SidebarData>(EMPTY);
  createEffect(() => {
    if (!repoId()) { setSnapshot(EMPTY); return; }
    const d = data();
    if (d && !data.loading) setSnapshot(d);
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
    const groups = new Map<string, SidebarBranch[]>();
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

  async function guarded(key: string, fn: () => Promise<unknown>) {
    if (busy()) return;
    setBusy(key);
    try { await fn(); } finally { setBusy(null); }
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

  const copyText = async (text: string) => {
    try { await navigator.clipboard.writeText(text); showToast('Copied to clipboard', 'success', text); }
    catch (e) { toastError(e, 'Copy failed'); }
  };

  const localMenu = (b: SidebarBranch): MenuItem[] => [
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

  const remoteMenu = (b: SidebarBranch): MenuItem[] => {
    const { branch } = splitRemoteBranch(b.name);
    const hasLocal = branches().some(x => x.is_local && x.name === branch);
    return [
      { label: hasLocal ? `Checkout ${branch}` : `Checkout as local branch ${branch}`, onClick: () => checkout(hasLocal ? branch : b.name, branch) },
      { label: `Merge ${b.name} into ${head()?.name ?? 'current'}`, onClick: () => mergeIntoCurrent(b.name) },
      { label: `Rebase ${head()?.name ?? 'current'} onto ${b.name}`, onClick: () => rebaseCurrentOnto(b.name) },
      'sep',
      { label: 'Copy branch name', onClick: () => copyText(b.name) },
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

  const tagMenu = (t: TagInfo): MenuItem[] => [
    { label: 'Show commit', onClick: () => setSelectedCommitSha(t.sha) },
    { label: `Checkout ${t.name} (detached)`, onClick: () => checkout(t.name) },
    { label: 'Create branch from tag…', onClick: () => openModal('new-branch', { from: t.name, sha: t.sha }) },
    { label: `Push all tags to ${defaultRemote()}`, onClick: pushTags, disabled: remoteNames().length === 0 },
    { label: 'Copy tag name', onClick: () => copyText(t.name) },
    'sep',
    { label: 'Delete…', onClick: () => deleteTag(t.name), danger: true },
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

  // ── Drag & drop between branches (radial menu: merge / rebase / compare) ──

  const onBranchDrop = (target: SidebarBranch) => async (info: DropInfo) => {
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
        showToast('Branch comparison is not available yet', 'info');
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

      <div class="sidebar-scroll">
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
                  <div
                    ref={el => rowEl = el}
                    class="sidebar-branch-row"
                    classList={{
                      head: branch.is_head,
                      selected: selectedCommitSha() === branch.target_sha,
                      busy: busy()?.endsWith(`:${branch.name}`) ?? false,
                    }}
                    title={`${branch.name} · ${branch.target_sha.slice(0, 7)}${branch.is_head ? ' (current)' : ' — double-click to checkout'}`}
                    onMouseDown={dnd.onMouseDown}
                    onClick={() => setSelectedCommitSha(branch.target_sha)}
                    onDblClick={() => { if (!branch.is_head) void checkout(branch.name); }}
                    onContextMenu={e => openMenu(e, localMenu(branch))}
                  >
                    <span class="branch-lane-dot" classList={{ head: branch.is_head }} />
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                      <circle cx="4" cy="3.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><circle cx="12" cy="3.5" r="1.5"/>
                      <path d="M4 5v6M4 9c0-3 8-2 8-4"/>
                    </svg>
                    <span class="branch-row-name">{branch.name}</span>
                    <Show when={(branch.ahead ?? 0) > 0}><span class="sidebar-ab ahead" title="Commits ahead of upstream">↑{branch.ahead}</span></Show>
                    <Show when={(branch.behind ?? 0) > 0}><span class="sidebar-ab behind" title="Commits behind upstream">↓{branch.behind}</span></Show>
                    <Show when={branch.is_head}>
                      <span class="head-pill">HEAD</span>
                    </Show>
                  </div>
                );
              }}
            </For>
          </SidebarSection>

          <SidebarSection label="Remotes" sectionKey="remotes" count={remoteCount()} forceOpen={filtering()}>
            <For each={remoteGroups()} fallback={<EmptyRow text={filtering() ? 'No match' : 'No remote branches'} />}>
              {(group) => (
                <>
                  <div class="sidebar-remote-group">
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="var(--fg-3)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                      <circle cx="8" cy="8" r="6"/><path d="M2.5 8h11M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"/>
                    </svg>
                    {group.remote}
                  </div>
                  <For each={group.list}>
                    {(branch) => (
                      <div
                        class="sidebar-remote-row"
                        classList={{ selected: selectedCommitSha() === branch.target_sha }}
                        title={`${branch.name} — double-click to checkout as a local tracking branch`}
                        onClick={() => setSelectedCommitSha(branch.target_sha)}
                        onDblClick={() => {
                          const { branch: local } = splitRemoteBranch(branch.name);
                          const hasLocal = branches().some(x => x.is_local && x.name === local);
                          void checkout(hasLocal ? local : branch.name, local);
                        }}
                        onContextMenu={e => openMenu(e, remoteMenu(branch))}
                      >
                        <span class="branch-row-name">{splitRemoteBranch(branch.name).branch}</span>
                      </div>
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
                  <div class="sidebar-stash-row" title={pr.title} onClick={() => setPrPanelOpen(true)}>
                    <span class="stash-index">#{pr.number}</span>
                    <span class="stash-msg">{pr.title}</span>
                  </div>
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
                <div
                  class="sidebar-tag-row"
                  classList={{ selected: selectedCommitSha() === tag.sha }}
                  title={`${tag.name} · ${tag.sha.slice(0, 7)}`}
                  onClick={() => setSelectedCommitSha(tag.sha)}
                  onContextMenu={e => openMenu(e, tagMenu(tag))}
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="var(--fix)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M2 8.5V3a1 1 0 0 1 1-1h5.5L14 7.5l-5.5 5.5L2 8.5Z M6 6a1 1 0 1 0-2 0 1 1 0 0 0 2 0Z"/>
                  </svg>
                  <span class="branch-row-name">{tag.name}</span>
                  <span class="tag-sha">{tag.sha?.slice(0, 7)}</span>
                </div>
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
                <div
                  class="sidebar-stash-row"
                  title={`${stash.message} — double-click to apply, right-click for more`}
                  onClick={() => openModal('stash-actions', stash)}
                  onDblClick={() => stashOp('cmd_stash_apply', stash, 'Apply')}
                  onContextMenu={e => openMenu(e, stashMenu(stash))}
                >
                  <span class="stash-index">stash@{'{'}{stash.index}{'}'}</span>
                  <span class="stash-msg">{stash.message}</span>
                </div>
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
                <div
                  class="sidebar-stash-row"
                  title={`${wt.path} — double-click to open in a new tab`}
                  onDblClick={() => openAsTab(wt.path)}
                  onContextMenu={e => openMenu(e, [
                    { label: 'Open in new tab', onClick: () => openAsTab(wt.path) },
                    { label: 'Copy path', onClick: () => copyText(wt.path) },
                    'sep',
                    { label: 'Remove…', onClick: () => removeWorktree(wt), danger: true, disabled: wt.is_locked },
                  ])}
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                    <rect x="2" y="5" width="12" height="8" rx="1"/><path d="M5 5V4a3 3 0 0 1 6 0v1"/>
                  </svg>
                  <span class="stash-msg">{wt.is_detached ? '(detached)' : wt.branch.replace('refs/heads/', '')}</span>
                  <span class="tag-sha">{wt.head_sha.slice(0, 7)}</span>
                </div>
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
                  <div
                    class="sidebar-stash-row"
                    title={`${sub.url}\n${sub.sha.slice(0, 7)} — double-click to open in a new tab`}
                    onDblClick={() => { if (sub.is_initialized) openAsTab(fullPath()); }}
                    onContextMenu={e => openMenu(e, [
                      { label: sub.is_initialized ? 'Update' : 'Initialize & update', onClick: () => updateSubmodules(sub.path) },
                      { label: 'Open in new tab', onClick: () => openAsTab(fullPath()), disabled: !sub.is_initialized },
                      { label: 'Copy URL', onClick: () => copyText(sub.url) },
                    ])}
                  >
                    <span class="stash-msg">{sub.path}</span>
                    <Show when={!sub.is_initialized}><span class="sidebar-badge warn">uninit</span></Show>
                    <Show when={sub.has_changes}><span class="sidebar-badge">modified</span></Show>
                    <span class="tag-sha">{sub.sha.slice(0, 7)}</span>
                  </div>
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
          Open Repo
        </button>
        <button class="sidebar-settings-btn" onClick={() => openModal('settings')} title="Settings" aria-label="Settings">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="8" cy="8" r="2"/>
            <path d="M8 1.5v2M8 12.5v2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M1.5 8h2M12.5 8h2M3.5 12.5l1.4-1.4M11.1 4.9l1.4-1.4"/>
          </svg>
        </button>
      </div>

      <ContextMenu />
    </div>
  );
}
