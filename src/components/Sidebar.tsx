import { For, Show, createEffect, createMemo, createResource, createSignal, onCleanup } from 'solid-js';
import type { JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { invoke } from '@tauri-apps/api/core';
import { exportChanges } from '../patches';
import { prepareStashApply, renameStash } from '../stashActions';
import {
  getActiveRepo, sidebarSections, toggleSidebarSection, hiddenSections, maximizedSection, toggleMaximizeSection, toggleSectionVisibility, repoVersion, notifyRepoChanged,
  openRepo, setSelectedCommitSha, selectedCommitSha,
} from '../stores/repoStore';
import { openModal, setPrPanelOpen, appSettings } from '../stores/appStore';
import { noApiRemote } from '../stores/remotesStore';
import { predictionHint, type ConflictPrediction } from '../utils/conflictPrediction';
import type { BranchInfo, TagInfo, StashInfo, WorktreeInfo, MergeResult, RebaseResult, LfsInfo } from '../types';
import { LFS_ACTIONS } from '../utils/lfs';
import { SIDEBAR_SECTION_LABELS, type SidebarSectionKey } from '../utils/sidebarSections';
import type { SidebarSections } from '../stores/repoStore';
import { dragSubject, registerSubjectTarget } from './DropMenu';
import type { DragRef } from '../utils/dropPlan';
import { confirm, promptText } from './ConfirmDialog';
import { showToast } from './Toast';
import { errorMessage, toastError } from '../utils/errorHandler';
import { withBackgroundNotice } from '../utils/notifications';
import { confirmDestructive } from '../utils/destructive';
import { hasCommits } from '../stores/headStore';
import { stashBlockedReason } from '../stores/operationState';
import { validateRefName } from '../utils/refNames';
import { joinPath, matchesFilter, parseRemoteUrl, splitRemoteBranch } from '../utils/shellUtils';
import { loadPullRequests } from './PRPanel';
import { openPullRequest } from '../hosting/pullRequests';
import { BranchPrPill } from './hosting/BranchPrPill';
import type { PRLoadResult } from './PRPanel';
import { checkoutWithStashOffer, exclusive } from '../gitActions';
import { Icon } from '../icons';
import { isMac } from '../keys';
import { focusFirstMenuItem, handleMenuKey, isContextMenuKey, menuPointFor, nextIndex } from '../utils/a11y';
import { fitMenu } from '../utils/menuPlacement';
import { hostingLinkReason, linkUnavailableReason, type RemoteInfo } from '../utils/remotes';
import { MenuHeader, MenuItem as SubmenuRow, SubmenuItem, shortReason } from './graph/GraphMenu';
import { REF_KIND } from './graph/RefContextMenu';
import { fastForwardBlocker } from '../actions/refActions';
import { tagsHidden, setTagsHidden } from '../utils/hiddenTags';
import { deleteBranchPrompt, deleteRemoteBranchPrompt, deleteTagPrompt, dropStashPrompt, mergePrompt, removeRemotePrompt } from '../utils/dialogCopy';
import { copyHostingLink, deleteTagOnRemotes, forkService, openHostingLink, openMoveTag, openTagMessage, pushTagToRemotes, type LinkTarget } from '../utils/refActions';
import { canFastForward, checkoutRemoteBranch, fastForwardShown, deleteBranches, fastForwardBranch, openPushDialog, openUpstreamDialog, pushToAllRemotes, rebaseCurrentOnto } from '../utils/refActions';
import { explainBranch, explainStash } from '../actions/aiActions';
import { createWorktreeFrom, lockWorktree, requestRemoveWorktree, unlockWorktree } from '../repoTools/worktrees';
import {
  commitPointerBlocker, commitSubmodulePointers, confirmUpdateSubmodules, discardChangesBlocker, discardSubmoduleChanges,
  openSubmoduleSettings, removeSubmodule, requestAddSubmodule, requestEditSubmodule, type SubmoduleInfo,
} from '../repoTools/submodules';
import { GitFlowSection } from './repoTools/GitFlowSection';
import {
  ALL_TAGS, graphPrefsFor, hiddenCount, isHiddenBy, showAllRefs, updateGraphPrefs, withHidden, withSolo, type GraphRefPrefs,
} from './graph/graphPrefs';

interface SidebarData {
  repoId?: string;
  branches: BranchInfo[];
  tags: TagInfo[];
  stashes: StashInfo[];
  worktrees: WorktreeInfo[];
  submodules: SubmoduleInfo[];
  remotes: RemoteInfo[];
  errors: string[];
}

/** A remote URL that is a path on this machine (file://, drive letter, absolute or relative path). */
const LOCAL_REMOTE_URL = /^(file:\/\/|[A-Za-z]:[\\/]|\/|\.{1,2}[\\/])/;

const EMPTY: SidebarData = { branches: [], tags: [], stashes: [], worktrees: [], submodules: [], remotes: [], errors: [] };

// ── Context menu ────────────────────────────────────────────────────────────

/**
 * `reason`: why a disabled item is unavailable (short form on the row, sentence in the tooltip; `hideReason` when a note says it).
 * `checked`: the item is a toggle (shown with a check mark). `hint`: a shortcut or count after the label. `title`: tooltip of an enabled item.
 * `{ note }`: one explanation shared by the disabled rows below it. `{ header }`: the graph menus' header for the same object.
 * `{ submenu, items }`: a row opening a nested menu of plain items (AI), as in the graph's menus.
 */
type MenuAction = { label: string; onClick: () => void; danger?: boolean; disabled?: boolean; reason?: string; hideReason?: boolean; checked?: boolean; hint?: string; title?: string };
export type MenuItem = MenuAction
  | { note: string } | { header: { kind?: string; title: string; sub?: string } } | { submenu: string; items: MenuAction[] } | 'sep';
/** `label`: accessible name of a menu without a header item (a header names the menu itself). */
interface MenuState { x: number; y: number; items: MenuItem[]; label?: string }

const [menu, setMenu] = createSignal<MenuState | null>(null);

/** Drops leading, trailing and doubled separators left by conditional groups. */
function tidyItems(items: MenuItem[]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const it of items) {
    if (it === 'sep' && (out.length === 0 || out[out.length - 1] === 'sep')) continue;
    out.push(it);
  }
  if (out[out.length - 1] === 'sep') out.pop();
  return out;
}

const hasChecks = (items: MenuItem[]) => items.some((it) => it !== 'sep' && 'label' in it && it.checked !== undefined);

// The menu clamps itself to the viewport once rendered (fitMenu).
function showMenu(x: number, y: number, items: MenuItem[], label?: string) {
  setMenu({ x, y, items, label });
}

function openMenu(e: MouseEvent, items: MenuItem[], label?: string) {
  e.preventDefault();
  e.stopPropagation();
  showMenu(e.clientX, e.clientY, items, label);
}

/** Keyboard equivalent of openMenu: the menu appears under the focused row. */
function openMenuAt(el: Element, items: MenuItem[], label?: string) {
  const p = menuPointFor(el);
  showMenu(p.x, p.y, items, label);
}

/** The menu's accessible name: its header ("Branch feature/pricing"), else the label it was opened with. */
function menuName(m: MenuState): string | undefined {
  const h = m.items.find((it): it is Extract<MenuItem, { header: unknown }> => typeof it === 'object' && 'header' in it);
  return h ? [h.header.kind, h.header.title].filter(Boolean).join(' ') : m.label;
}

function ContextMenu() {
  let menuEl: HTMLDivElement | undefined;
  createEffect(() => {
    const at = menu();
    if (!at) return;
    const opener = document.activeElement as HTMLElement | null;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') { e.preventDefault(); close(); }
      // An open submenu handles its own keys (arrows inside it, Left/Escape back to its row).
      else if ((e.target as Element | null)?.closest?.('.gmenu-submenu')) return;
      else if (e.key === 'Escape') { e.stopPropagation(); close(); }
      else if (menuEl) handleMenuKey(e, menuEl);
    };
    queueMicrotask(() => { if (menuEl) { fitMenu(menuEl, at.x, at.y); focusFirstMenuItem(menuEl); } });
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest?.('.sb-ctx-menu, .gmenu-submenu')) close();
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
      if (opener?.isConnected && (!active || active === document.body || menuEl?.contains(active) || active.closest('.gmenu-submenu'))) opener.focus({ preventScroll: true });
    });
  });

  return (
    <Show when={menu()}>
      {(m) => (
        <Portal>
          <div ref={menuEl} class="sb-ctx-menu" role="menu" aria-label={menuName(m())} style={{ left: `${m().x}px`, top: `${m().y}px` }} onContextMenu={e => e.preventDefault()}>
            <For each={tidyItems(m().items)}>
              {(item) => item === 'sep'
                ? <div class="sb-ctx-sep" role="separator" />
                : 'note' in item ? <div class="gmenu-note sb-ctx-note" role="presentation">{item.note}</div>
                : 'header' in item ? <MenuHeader kind={item.header.kind} title={item.header.title} sub={item.header.sub} />
                : 'submenu' in item ? (
                  <SubmenuItem label={item.submenu} itemClass="sb-ctx-item">
                    <For each={item.items}>
                      {(sub) => <SubmenuRow label={sub.label} danger={sub.danger} disabled={sub.disabled} title={sub.disabled ? sub.reason : sub.title}
                        onClick={() => { setMenu(null); sub.onClick(); }} />}
                    </For>
                  </SubmenuItem>
                )
                : (
                  <button
                    class="sb-ctx-item"
                    role={item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
                    aria-checked={item.checked !== undefined ? item.checked : undefined}
                    classList={{ danger: !!item.danger }}
                    // aria-disabled, not disabled: the arrows still reach the row and its reason (APG menu pattern).
                    aria-disabled={item.disabled ? 'true' : undefined}
                    title={item.disabled ? item.reason : item.title}
                    onClick={() => { if (item.disabled) return; setMenu(null); item.onClick(); }}
                  >
                    {/* Every row of a menu with toggles gets the check column, so labels stay aligned. */}
                    <Show when={hasChecks(m().items)}>
                      <span class="gmenu-check" aria-hidden="true">{item.checked ? Icon.check(12) : null}</span>
                    </Show>
                    <span class="sb-ctx-label">{item.label}</span>
                    <Show when={item.disabled ? (item.hideReason ? undefined : shortReason(item.reason)) : item.hint}>{(text) => <span class="sb-ctx-reason">{text()}</span>}</Show>
                  </button>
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
  /** The section shows a row (an action) even with a count of 0, so its chevron follows the open state. */
  emptyBody?: boolean;
  children: JSX.Element;
}

/** The sections in the order the sidebar renders them below: the header menu lists them in the same order. */
const SECTION_ORDER: readonly SidebarSectionKey[] = ['local', 'remotes', 'prs', 'tags', 'stash', 'worktrees', 'submodules', 'gitflow', 'lfs'];

/** Header menu: show / hide each section, maximize this one, and the "Sections…" dialog. */
function sectionMenuItems(key: SidebarSectionKey): MenuItem[] {
  const maximized = maximizedSection() === key;
  return [
    { label: maximized ? 'Restore sections' : 'Maximize this section', onClick: () => toggleMaximizeSection(key) },
    'sep',
    ...SECTION_ORDER.map((k): MenuItem => ({
      label: SIDEBAR_SECTION_LABELS[k],
      checked: !hiddenSections().includes(k),
      onClick: () => toggleSectionVisibility(k),
    })),
    'sep',
    { label: 'Sections…', onClick: () => openModal('sidebar-sections') },
  ];
}

export function SidebarSection(props: SidebarSectionProps) {
  const open = () => props.forceOpen || sidebarSections()[props.sectionKey];

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); openMenuAt(e.currentTarget as Element, sectionMenuItems(props.sectionKey), 'Sidebar sections'); }
    else if (e.shiftKey && e.key === 'Enter') { e.preventDefault(); toggleMaximizeSection(props.sectionKey); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleSidebarSection(props.sectionKey); }
    else if (e.key === 'ArrowRight' && !open()) { e.preventDefault(); toggleSidebarSection(props.sectionKey); }
    else if (e.key === 'ArrowLeft' && open() && !props.forceOpen) { e.preventDefault(); toggleSidebarSection(props.sectionKey); }
  };

  return (
    <Show when={!hiddenSections().includes(props.sectionKey)}>
    <div class="sidebar-section" data-section={props.sectionKey} classList={{ maximized: maximizedSection() === props.sectionKey }} role="none">
      <div
        class="sidebar-section-header"
        role="treeitem"
        aria-level={1}
        aria-expanded={open()}
        aria-keyshortcuts="Shift+Enter ContextMenu"
        tabIndex={-1}
        data-nav=""
        data-key={`section:${props.sectionKey}`}
        title="Double-click to maximize, right-click to choose the sections"
        onClick={() => toggleSidebarSection(props.sectionKey)}
        onDblClick={() => toggleMaximizeSection(props.sectionKey)}
        onContextMenu={(e) => openMenu(e, sectionMenuItems(props.sectionKey), 'Sidebar sections')}
        onKeyDown={onKeyDown}
      >
        <svg
          class="sidebar-chevron"
          // An empty section reads as closed: an open chevron over nothing promised rows.
          classList={{ collapsed: !open() || (props.count === 0 && !props.emptyBody) }}
          width="12" height="12" viewBox="0 0 12 12" fill="none"
        >
          <path d="M3 4.5l3 3 3-3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        </svg>
        <span class="sidebar-section-label">{props.label}</span>
        <Show when={props.count !== undefined}>
          <span class="sidebar-section-count">{props.count}</span>
        </Show>
        <Show when={maximizedSection() === props.sectionKey}>
          <button
            class="sidebar-restore-btn"
            title="Restore the other sections"
            aria-label={`Restore the sidebar sections (${props.label} is maximized)`}
            onMouseDown={e => e.stopPropagation()}
            onDblClick={e => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); toggleMaximizeSection(props.sectionKey); }}
          >
            {Icon.collapse(12)}
          </button>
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
    </Show>
  );
}

export function EmptyRow(props: { text: string }) {
  return <div class="sidebar-empty-row">{props.text}</div>;
}

/** Show / hide in the commit graph (eye toggle). */
function EyeToggle(props: { hidden: boolean; what: string; onToggle: () => void }) {
  const stop = (e: Event) => e.stopPropagation();
  return (
    <button
      class="sb-eye"
      classList={{ off: props.hidden }}
      tabIndex={-1}
      title={props.hidden ? `Show ${props.what} in the graph` : `Hide ${props.what} in the graph`}
      aria-label={props.hidden ? `Show ${props.what} in the graph` : `Hide ${props.what} in the graph`}
      onMouseDown={stop}
      onDblClick={stop}
      onClick={(e) => { e.stopPropagation(); props.onToggle(); }}
    >
      {props.hidden ? Icon.eyeOff(12) : Icon.eye(12)}
    </button>
  );
}

// ── Tree row: one template (icon + name + meta) for every kind of entry ──────

interface TreeRowProps {
  class: string;
  classList?: Record<string, boolean>;
  icon: JSX.Element;
  name: string;
  /** Refs and paths are monospace; free text (stash messages, PR titles) is not. */
  mono?: boolean;
  /** The sidebar filter: its occurrence in the name is marked, as the palette marks its matches. */
  match?: string;
  meta?: JSX.Element;
  title?: string;
  level?: number;
  selected?: boolean;
  ref?: (el: HTMLDivElement) => void;
  /** Click / Space (with the event, for Ctrl / Shift multi-selection). */
  onSelect?: (e?: MouseEvent | KeyboardEvent) => void;
  /** Double-click / Enter (checkout, open…). Enter falls back to onSelect. */
  onActivate?: () => void;
  onMouseDown?: (e: MouseEvent) => void;
  menu?: () => MenuItem[];
}

/** `text` with the first occurrence of `match` (case-insensitive, the filter's own rule) in bold ink. */
function Marked(props: { text: string; match?: string }) {
  const parts = () => {
    const q = props.match?.trim().toLowerCase();
    const i = q ? props.text.toLowerCase().indexOf(q) : -1;
    return i < 0 ? null : [props.text.slice(0, i), props.text.slice(i, i + q!.length), props.text.slice(i + q!.length)] as const;
  };
  return <Show when={parts()} fallback={props.text}>{(p) => <>{p()[0]}<b class="match-hit">{p()[1]}</b>{p()[2]}</>}</Show>;
}

export function TreeRow(props: TreeRowProps) {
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
      // Stable across refreshes (the row element is not): focus finds its row again after the lists reload.
      data-key={`${props.class.split(' ')[0]}:${props.name}`}
      title={props.title}
      onMouseDown={(e) => props.onMouseDown?.(e)}
      onClick={(e) => props.onSelect?.(e)}
      onDblClick={() => props.onActivate?.()}
      onContextMenu={(e) => { const m = props.menu; if (m) openMenu(e, m()); }}
      onKeyDown={(e) => {
        if (isContextMenuKey(e)) {
          const m = props.menu;
          if (m) { e.preventDefault(); openMenuAt(e.currentTarget, m()); }
          return;
        }
        if (e.key === 'Enter') { e.preventDefault(); (props.onActivate ?? props.onSelect)?.(); }
        else if (e.key === ' ') { e.preventDefault(); props.onSelect?.(e); }
      }}
    >
      <span class="sb-row-icon" aria-hidden="true">{props.icon}</span>
      <span class="sb-row-name" classList={{ 'branch-row-name': !!props.mono, 'stash-msg': !props.mono }}><Marked text={props.name} match={props.match} /></span>
      <Show when={props.meta}><span class="sb-row-meta">{props.meta}</span></Show>
    </div>
  );
}

// ── Operations ──────────────────────────────────────────────────────────────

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
    result.conflicts.length === 1 ? '1 conflicted file: resolve it to continue.' : `${result.conflicts.length} conflicted files: resolve them to continue.`);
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
      return id && !repo()?.missing ? { id, v: repoVersion() } : undefined;
    },
    async ({ id }): Promise<SidebarData> => {
      const results = await Promise.allSettled([
        invoke<BranchInfo[]>('cmd_list_branches', { repoId: id }),
        invoke<TagInfo[]>('cmd_list_tags', { repoId: id }),
        invoke<StashInfo[]>('cmd_list_stashes', { repoId: id }),
        invoke<WorktreeInfo[]>('cmd_list_worktrees', { repoId: id }),
        invoke<SubmoduleInfo[]>('cmd_list_submodules', { repoId: id }),
        invoke<RemoteInfo[]>('cmd_get_remotes', { repoId: id }),
      ]);
      const val = <T,>(r: PromiseSettledResult<T>, fallback: T): T => (r.status === 'fulfilled' ? r.value : fallback);
      return {
        repoId: id,
        branches: val(results[0], []),
        tags: val(results[1], []),
        stashes: val(results[2], []),
        worktrees: val(results[3], []),
        submodules: val(results[4], []),
        remotes: val(results[5], []),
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
    const d = data.error ? undefined : data();
    if (d && !data.loading && d.repoId === id) setSnapshot(d);
  });
  // The snapshot is reset to EMPTY on a repo switch, so empty lists mean "not loaded yet"
  // while the resource loads; once it has settled, an empty list is real.
  const listsLoaded = () => snapshot() !== EMPTY || !data.loading;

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
    // Remotes without fetched branches are listed too (just added, never fetched).
    const groups = new Map<string, BranchInfo[]>();
    for (const r of snapshot().remotes) if (matchesFilter(r.name, f())) groups.set(r.name, []);
    for (const b of branches()) {
      if (b.is_local || b.name.endsWith('/HEAD') || !matchesFilter(b.name, f())) continue;
      const { remote } = splitRemoteBranch(b.name, snapshot().remotes.map(r => r.name));
      if (!groups.has(remote)) groups.set(remote, []);
      groups.get(remote)!.push(b);
    }
    return [...groups.entries()].map(([remote, list]) => ({ remote, list }));
  });
  // The "Remotes" header counts remotes; each remote row carries its own branch count.
  const remoteCount = () => remoteGroups().length;
  const tags = createMemo(() => snapshot().tags.filter(t => matchesFilter(t.name, f())));
  const stashes = createMemo(() => snapshot().stashes.filter(s => matchesFilter(`stash@{${s.index}} ${s.message}`, f())));
  const worktrees = createMemo(() => snapshot().worktrees.filter(w => !w.is_main && matchesFilter(`${w.branch} ${w.path}`, f())));
  const submodules = createMemo(() => snapshot().submodules.filter(s => matchesFilter(s.path, f())));
  const filtering = () => f().trim().length > 0;
  // A repository without a first commit: its empty sections could only show a 0 (Worktrees and GitFlow already wait for the commit).
  const emptyOnUnborn = (count: number) => hasCommits() === false && listsLoaded() && count === 0;
  const noMatches = () => filtering() && localBranches().length + remoteGroups().length + tags().length + stashes().length + worktrees().length + submodules().length === 0;
  const remoteNames = () => (snapshot().remotes.length ? snapshot().remotes.map(r => r.name) : remoteGroups().map(g => g.remote));
  const remoteInfo = (name: string) => snapshot().remotes.find(r => r.name === name);

  // ── Graph visibility (hide / solo / pin), shared with the graph ──
  const gp = () => graphPrefsFor(repo()?.path);
  const setGp = (fn: (p: GraphRefPrefs) => GraphRefPrefs) => {
    const path = repo()?.path;
    if (path) updateGraphPrefs(path, fn);
  };
  const refHidden = (full: string) => isHiddenBy(gp().hidden, full);
  const toggleRef = (full: string) => setGp(p => withHidden(p, full, !isHiddenBy(p.hidden, full)));
  const graphMenu = (full: string, pinnable: boolean): MenuItem[] => {
    const p = gp();
    const soloed = p.solo.includes(full);
    return [
      'sep',
      { label: refHidden(full) ? 'Show in graph' : 'Hide in graph', onClick: () => toggleRef(full) },
      { label: soloed ? 'Remove from graph solo' : 'Solo in graph', onClick: () => setGp(x => withSolo(x, full, !soloed)) },
      ...(pinnable ? [{
        label: p.pinned === full ? 'Unpin from the left of the graph' : 'Pin to the left of the graph',
        onClick: () => setGp(x => ({ ...x, pinned: x.pinned === full ? null : full })),
      }] : []),
      ...(hiddenCount(p) > 0 ? [{ label: 'Show all in graph', onClick: () => setGp(showAllRefs) }] : []),
    ];
  };
  const defaultRemote = () => (remoteNames().includes('origin') ? 'origin' : remoteNames()[0] ?? 'origin');

  /** Row busy marker + repository lock (no other mutation may run meanwhile). */
  async function guarded(key: string, fn: () => Promise<unknown>) {
    const id = repoId();
    if (busy() || !id) return;
    setBusy(key);
    try { await exclusive(id, key.split(':')[0], fn); } finally { setBusy(null); }
  }

  // ── Branch actions ──

  // Not `guarded`: the helper takes the repository lock itself, twice when it offers a stash.
  const checkout = async (refName: string, label = refName) => {
    const id = repoId();
    if (busy() || !id) return;
    setBusy(`checkout:${refName}`);
    try { await checkoutWithStashOffer(id, refName, label); } finally { setBusy(null); }
  };

  /** A remote branch whose local branch differs opens the reconcile dialog. */
  const checkoutRemote = (remoteBranch: string) => {
    const id = repoId();
    if (id && !busy()) void checkoutRemoteBranch(id, remoteBranch, branches().filter(b => b.is_local).map(b => b.name));
  };

  /** Conflict prediction for the confirmation (bounded by the backend's time budget). */
  const predictHint = async (target: string) => {
    const id = repoId();
    if (!id || !appSettings().conflict_prediction) return predictionHint(null);
    const p = await invoke<ConflictPrediction>('cmd_predict_conflicts', { repoId: id, target }).catch(() => null);
    return predictionHint(p);
  };

  const mergeIntoCurrent = (from: string) => guarded(`merge:${from}`, async () => {
    const cur = head()?.name ?? 'HEAD';
    const hint = await predictHint(from);
    const ok = await confirm(mergePrompt(from, cur, hint));
    if (!ok) return;
    await runOp('Merge failed', async () => {
      const res = await invoke<MergeResult>('cmd_merge', { repoId: repoId(), fromBranch: from, commitMessage: null });
      return handleMergeLike(res, 'Merge', `Merged ${from} into ${cur}`);
    });
  });

  // The graph's rebase: its confirm counts the replayed commits and warns about a force push only when some are pushed.
  // Not `guarded`: the helper takes the repository lock itself, after the confirmation.
  const rebaseOnto = async (onto: string) => {
    const id = repoId();
    if (busy() || !id) return;
    setBusy(`rebase:${onto}`);
    try { await rebaseCurrentOnto(id, onto, head()?.name ?? 'HEAD', repo()?.name); } finally { setBusy(null); }
  };

  const renameBranch = async (oldName: string) => {
    const newName = await promptText({
      title: 'Rename branch',
      label: 'New name',
      initial: oldName,
      confirmLabel: 'Rename',
      validate: v => (v === oldName ? 'Type a new name' : validateRefName(v, 'branch')),
    });
    if (!newName) return;
    await guarded(`rename:${oldName}`, () => runOp('Rename failed', async () => {
      await invoke('cmd_rename_branch', { repoId: repoId(), oldName, newName });
      return `Renamed ${oldName} → ${newName}`;
    }));
  };

  // `force`: the graph menu's "Force delete branch…", so both menus offer the same rows.
  const deleteBranch = async (name: string, force = false) => {
    const ok = await confirmDestructive(deleteBranchPrompt(name, force, branches().find(b => b.is_local && b.name === name)?.upstream ?? null));
    if (!ok) return;
    await guarded(`delete:${name}`, async () => {
      try {
        await invoke('cmd_delete_branch', { repoId: repoId(), name, force });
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

  const pushBranch = (name: string, remote = defaultRemote()) => guarded(`push:${name}`, () =>
    runOp('Push failed', async () => {
      // Pushing with an explicit remote + branch also sets the upstream.
      await invoke('cmd_push', { repoId: repoId(), remote, branch: name, force: null, interactive: true });
      return `Pushed ${name} to ${remote}`;
    }));
  /** The remote a branch pushes to: its upstream's, else the default one. */
  const pushRemote = (b: BranchInfo) => (b.upstream ? splitRemoteBranch(b.upstream, remoteNames()).remote : '') || defaultRemote();
  const NO_REMOTE = 'This repository has no remote';
  const HEAD_DELETE_REASON = 'Delete: switch to another branch first';
  const noRemote = () => (remoteNames().length ? undefined : NO_REMOTE);

  const deleteRemoteBranch = async (fullName: string) => {
    const { remote, branch } = splitRemoteBranch(fullName, remoteNames());
    const ok = await confirmDestructive(deleteRemoteBranchPrompt(branch, remote));
    if (!ok) return;
    await guarded(`delete-remote:${fullName}`, () => runOp('Delete remote branch failed', async () => {
      await invoke('cmd_delete_remote_branch', { repoId: repoId(), remote, branch, interactive: true });
      return `Deleted ${fullName}`;
    }));
  };

  // ── Remote actions ──

  const fetchRemote = (remote: string, prune: boolean | null) => guarded(`fetch:${remote}`, () =>
    runOp(`Fetch from ${remote} failed`, async () => {
      await invoke('cmd_fetch', { repoId: repoId(), remote, all: false, prune, interactive: true });
      return prune ? `Fetched and pruned ${remote}` : `Fetched ${remote}`;
    }));

  const removeRemote = async (remote: string) => {
    const count = remoteGroups().find(g => g.remote === remote)?.list.length ?? 0;
    const ok = await confirmDestructive(removeRemotePrompt(remote, count));
    if (!ok) return;
    await guarded(`remote:${remote}`, () => runOp('Remove remote failed', async () => {
      await invoke('cmd_remove_remote', { repoId: repoId(), name: remote });
      return `Removed remote ${remote}`;
    }));
  };

  const addRemote = () => openModal('remote', { existing: remoteNames() });

  const forkItem = (info: RemoteInfo | undefined): MenuItem[] => {
    const service = forkService(info);
    if (!info || !service) return [];
    return [{ label: `Fork on ${service}…`, onClick: () => openModal('fork', { remoteUrl: info.url, existing: remoteNames() }) }];
  };

  const remoteGroupMenu = (remote: string): MenuItem[] => {
    const info = remoteInfo(remote);
    return [
      { label: `Fetch ${remote}`, onClick: () => fetchRemote(remote, null) },
      { label: `Fetch ${remote} and prune`, onClick: () => fetchRemote(remote, true) },
      'sep',
      { label: 'Edit remote…', onClick: () => openModal('remote', { remote: info, existing: remoteNames() }), disabled: !info },
      { label: 'Copy URL', onClick: () => copyText(info?.url ?? ''), disabled: !info },
      { label: 'Open on the web', onClick: () => { const id = repoId(); if (id) void openHostingLink(id, { kind: 'repo' }, remote); }, disabled: !info || info.hosted === false,
        reason: info ? linkUnavailableReason([info], remote) ?? undefined : undefined },
      ...forkItem(info),
      { label: 'Add remote…', onClick: addRemote },
      'sep',
      { label: 'Remove remote…', onClick: () => removeRemote(remote), disabled: !info },
    ];
  };

  /** "Copy link" / "Open on the web" entries for a target on a remote's hosting service, a group of its own. */
  const linkItems = (target: LinkTarget, remote: string | null, what: string, hasUpstream = true): MenuItem[] => {
    const id = repoId();
    const reason = hostingLinkReason(snapshot().remotes, remote, hasUpstream, remoteNames()) ?? undefined;
    // Both blocked for one reason: one dead row says it instead of a note and two rows.
    if (reason) return ['sep', { label: 'Copy link or open on the web', onClick: () => {}, disabled: true, reason }, 'sep'];
    return [
      'sep',
      { label: `Copy link to ${what}`, onClick: () => { if (id) void copyHostingLink(id, target, remote); } },
      { label: `Open ${what} on the web`, onClick: () => { if (id) void openHostingLink(id, target, remote); } },
      'sep',
    ];
  };

  const copyText = async (text: string) => {
    try { await navigator.clipboard.writeText(text); showToast('Copied to clipboard', 'success', text, undefined, undefined, { metaMono: true }); }
    catch (e) { toastError(e, 'Copy failed'); }
  };

  // ── Multi-selection of local branches (Ctrl / Shift click) ──

  const [multi, setMulti] = createSignal<string[]>([]);
  let anchor: string | null = null;
  createEffect(() => {
    repoId();
    const names = new Set(localBranches().map(b => b.name));
    setMulti(m => m.filter(n => names.has(n)));
  });
  const selectBranch = (b: BranchInfo, e?: MouseEvent | KeyboardEvent) => {
    if (e && (e.ctrlKey || e.metaKey)) {
      const base = multi().length ? multi() : (anchor && anchor !== b.name ? [anchor] : []);
      setMulti(base.includes(b.name) ? base.filter(n => n !== b.name) : [...base, b.name]);
      anchor = b.name;
      return;
    }
    if (e?.shiftKey && anchor) {
      const names = localBranches().map(x => x.name);
      const [from, to] = [names.indexOf(anchor), names.indexOf(b.name)].sort((x, y) => x - y);
      if (from >= 0) { setMulti(names.slice(from, to + 1)); return; }
    }
    setMulti([]);
    anchor = b.name;
    setSelectedCommitSha(b.target_sha);
  };
  const deleteSelected = (names: string[], withRemote: boolean) => {
    const id = repoId();
    if (id) void deleteBranches(id, names, withRemote).then(() => setMulti([]));
  };
  const multiMenu = (names: string[]): MenuItem[] => [
    { label: `Delete ${names.length} branches…`, onClick: () => deleteSelected(names, false) },
    { label: `Delete ${names.length} branches and their remote branches…`, onClick: () => deleteSelected(names, true), danger: true, disabled: remoteNames().length === 0, reason: NO_REMOTE },
    'sep',
    { label: 'Clear selection', onClick: () => setMulti([]) },
  ];

  const localMenu = (b: BranchInfo): MenuItem[] => [
    { header: { kind: REF_KIND.branch, title: b.name, sub: b.upstream ? `Tracks ${b.upstream}` : undefined } },
    // Checking out, merging or rebasing the current branch onto itself means nothing: no such entries.
    ...(b.is_head ? [] : [
      { label: `Check out ${b.name}`, onClick: () => checkout(b.name) },
      'sep' as const,
      { label: `Merge ${b.name} into ${head()?.name ?? 'current'}…`, onClick: () => mergeIntoCurrent(b.name) },
      { label: `Rebase ${head()?.name ?? 'current'} onto ${b.name}…`, onClick: () => rebaseOnto(b.name) },
      'sep' as const,
    ]),
    // Only a branch behind its upstream can fast-forward; ahead only or up to date is a lasting refusal: no row. Diverged keeps its reason.
    ...(fastForwardShown(b) ? [{ label: `Fast-forward to ${b.upstream}`, onClick: () => { const id = repoId(); if (id) void fastForwardBranch(id, b.name); }, disabled: !canFastForward(b),
      reason: fastForwardBlocker(b) }] : []),
    { label: noRemote() ? 'Push…' : `Push ${b.name} to ${pushRemote(b)}`, onClick: () => pushBranch(b.name, pushRemote(b)), disabled: !!noRemote(), reason: NO_REMOTE,
      title: b.upstream ? undefined : 'Also sets it as the upstream' },
    { label: 'Push to…', onClick: () => openPushDialog(b.name), disabled: !!noRemote(), reason: NO_REMOTE },
    ...(remoteNames().length >= 2 ? [{ label: 'Push to all remotes', onClick: () => { const id = repoId(); if (id) void pushToAllRemotes(id, b.name); } }] : []),
    { label: b.upstream ? 'Change upstream…' : 'Set upstream…', onClick: () => openUpstreamDialog(b), disabled: !!noRemote(), reason: NO_REMOTE },
    'sep',
    { label: 'Create branch here…', onClick: () => openModal('new-branch', { from: b.name, sha: b.target_sha }) },
    { label: 'Create worktree from branch…', onClick: () => createWorktreeFrom(b.name) },
    { label: 'Rename…', onClick: () => renameBranch(b.name) },
    { label: 'Copy branch name', onClick: () => copyText(b.name) },
    ...(() => {
      const up = b.upstream ? splitRemoteBranch(b.upstream, remoteNames()) : null;
      return linkItems({ kind: 'branch', name: up?.branch ?? b.name }, up?.remote ?? null, 'branch', !!up);
    })(),
    { submenu: 'AI', items: [{ label: 'Explain branch with AI', onClick: () => explainBranch(b.name) }] },
    ...graphMenu(`refs/heads/${b.name}`, true),
    'sep',
    // The checked-out branch cannot be deleted (a lasting state): one note names the action instead of dead rows.
    ...(b.is_head ? [{ note: HEAD_DELETE_REASON }] : [
      { label: 'Delete branch…', onClick: () => deleteBranch(b.name) },
      { label: 'Force delete branch…', onClick: () => deleteBranch(b.name, true), danger: true },
    ]),
    // Deleting the checked-out branch is impossible, and without an upstream there is no remote branch: no such row.
    ...(b.is_head || !b.upstream ? [] : [{ label: 'Delete branch and its remote branch…', onClick: () => deleteSelected([b.name], true), danger: true,
      title: `Also deletes ${b.upstream}` }]),
  ];

  const remoteMenu = (b: BranchInfo): MenuItem[] => {
    const { remote, branch } = splitRemoteBranch(b.name, remoteNames());
    const hasLocal = branches().some(x => x.is_local && x.name === branch);
    return [
      { header: { kind: REF_KIND.remote, title: b.name } },
      { label: `Check out ${b.name}`, onClick: () => checkoutRemote(b.name),
        title: hasLocal ? `Switches to the local branch ${branch}` : `Creates the local branch ${branch}` },
      { label: `Merge ${b.name} into ${head()?.name ?? 'current'}…`, onClick: () => mergeIntoCurrent(b.name) },
      { label: `Rebase ${head()?.name ?? 'current'} onto ${b.name}…`, onClick: () => rebaseOnto(b.name) },
      'sep',
      { label: 'Create worktree from branch…', onClick: () => createWorktreeFrom(b.name) },
      { label: 'Copy branch name', onClick: () => copyText(b.name) },
      ...linkItems({ kind: 'branch', name: branch }, remote, 'branch'),
      { submenu: 'AI', items: [{ label: 'Explain branch with AI', onClick: () => explainBranch(b.name) }] },
      ...graphMenu(`refs/remotes/${b.name}`, true),
      'sep',
      { label: `Delete ${branch} on ${remote}…`, onClick: () => deleteRemoteBranch(b.name), danger: true },
    ];
  };

  // ── Tag actions ──

  const deleteTag = async (name: string) => {
    const ok = await confirmDestructive(deleteTagPrompt(name));
    if (!ok) return;
    await guarded(`tag:${name}`, () => runOp('Delete tag failed', async () => {
      await invoke('cmd_delete_tag', { repoId: repoId(), name });
      return `Deleted tag ${name}`;
    }));
  };

  const pushTags = () => guarded('push-tags', () => runOp('Push tags failed', async () => {
    await invoke('cmd_push_tags', { repoId: repoId(), remote: defaultRemote(), interactive: true });
    return `Pushed tags to ${defaultRemote()}`;
  }));

  /** One entry per remote (the first few), plus "all remotes" when there are several. */
  const perRemote = (label: (r: string) => string, run: (remotes: string[] | null) => void, allLabel: string, danger = false): MenuItem[] => {
    const names = remoteNames();
    if (!names.length) return [{ label: label(defaultRemote()), onClick: () => {}, disabled: true, danger, reason: NO_REMOTE }];
    const items: MenuItem[] = names.slice(0, 4).map(r => ({ label: label(r), onClick: () => run([r]), danger }));
    if (names.length > 1) items.push({ label: allLabel, onClick: () => run(null), danger });
    return items;
  };

  const tagMenu = (t: TagInfo): MenuItem[] => {
    const id = repoId();
    return [
      { header: { kind: REF_KIND.tag, title: t.name } },
      { label: 'Show commit', onClick: () => setSelectedCommitSha(t.sha) },
      { label: 'Edit message…', onClick: () => openTagMessage(t.name) },
      { label: 'Move tag…', onClick: () => openMoveTag({ name: t.name }) },
      { label: `Check out ${t.name}`, title: 'Detached HEAD: no branch is checked out', onClick: () => checkout(t.name) },
      { label: 'Create branch from tag…', onClick: () => openModal('new-branch', { from: t.name, sha: t.sha }) },
      'sep',
      ...perRemote(r => `Push ${t.name} to ${r}`, (remotes) => { if (id) void pushTagToRemotes(id, t.name, remotes); }, `Push ${t.name} to all remotes`),
      { label: `Push all tags to ${defaultRemote()}`, onClick: pushTags, disabled: !!noRemote(), reason: NO_REMOTE },
      { label: 'Copy tag name', onClick: () => copyText(t.name) },
      ...linkItems({ kind: 'tag', name: t.name }, null, 'tag'),
      // Graph rows before the danger group, which comes last as in the graph's menus.
      ...graphMenu(`refs/tags/${t.name}`, false),
      { label: refHidden(ALL_TAGS) ? 'Show all tags' : 'Hide all tags', onClick: () => toggleRef(ALL_TAGS) },
      'sep',
      { label: 'Delete tag…', onClick: () => deleteTag(t.name), danger: true },
      ...perRemote(r => `Delete on ${r}…`, (remotes) => { if (id) void deleteTagOnRemotes(id, t.name, remotes, remoteNames()); }, 'Delete on all remotes…', true),
    ];
  };

  // ── Stash actions ──

  const stashOp = async (cmd: 'cmd_stash_apply' | 'cmd_stash_pop' | 'cmd_stash_drop', s: StashInfo, verb: string) => {
    const id = repoId();
    const index = id && cmd !== 'cmd_stash_drop' ? await prepareStashApply(id, s.index, verb) : s.index;
    if (index === null) return;
    return guarded(`stash:${s.index}`, () => runOp(`${verb} failed`, async () => {
      await invoke(cmd, { repoId: repoId(), index });
      return `${verb === 'Apply' ? 'Applied' : verb === 'Pop' ? 'Popped' : 'Dropped'} stash@{${index}}`;
    }));
  };

  const dropStash = async (s: StashInfo) => {
    const ok = await confirmDestructive(dropStashPrompt(s));
    if (ok) await stashOp('cmd_stash_drop', s, 'Drop');
  };

  const stashMenu = (s: StashInfo): MenuItem[] => [
    { header: { kind: REF_KIND.stash, title: s.message, sub: `stash@{${s.index}}` } },
    { label: 'Apply stash', onClick: () => stashOp('cmd_stash_apply', s, 'Apply') },
    { label: 'Pop stash', onClick: () => stashOp('cmd_stash_pop', s, 'Pop') },
    { label: 'Show stash commit', onClick: () => setSelectedCommitSha(s.sha) },
    { label: 'Show files…', onClick: () => openModal('stash-actions', s) },
    { label: 'Rename…', onClick: () => { const id = repoId(); if (id) void renameStash(id, s); } },
    { label: 'Export as patch…', onClick: () => { const id = repoId(); if (id) void exportChanges(id, { stashIndex: s.index }); } },
    { label: 'Explain with AI', onClick: () => explainStash(s.index) },
    'sep',
    { label: gp().hideStashes ? 'Show stashes' : 'Hide stashes', onClick: () => setGp(x => ({ ...x, hideStashes: !x.hideStashes })) },
    'sep',
    { label: 'Drop stash…', onClick: () => dropStash(s), danger: true },
  ];

  // ── Worktree / submodule actions ──

  const openAsTab = (path: string) => guarded(`open:${path}`, async () => {
    try { await openRepo(path); } catch (e) { toastError(e, 'Could not open'); }
  });


  const updateSubmodules = (path: string | null) => guarded(`sub:${path ?? '*'}`, async () => {
    const id = repoId();
    if (id && !(await confirmUpdateSubmodules(id, path))) return;
    await runOp('Submodule update failed', async () => {
      await invoke('cmd_update_submodules', { repoId: repoId(), path, recursive: path === null, init: true });
      return path ? `Updated ${path}` : 'Submodules updated';
    });
  });

  const syncSubmodules = () => guarded('sync-submodules:*', () =>
    runOp('Submodule sync failed', async () => {
      await invoke('cmd_sync_submodules', { repoId: repoId(), recursive: true });
      return 'Submodule URLs synced from .gitmodules';
    }));

  // ── Git LFS ──

  // Patterns and missing objects cost two `git lfs` commands: only while the section is open.
  const [lfsData] = createResource(
    () => {
      const id = repoId();
      return id ? { id, v: repoVersion(), details: !!sidebarSections().lfs } : undefined;
    },
    async ({ id, details }) => {
      try {
        return { repoId: id, info: await invoke<LfsInfo>('cmd_lfs_info', { repoId: id, details }), error: null };
      } catch (e) {
        return { repoId: id, info: null, error: errorMessage(e) };
      }
    },
  );
  const lfsCurrent = () => {
    const d = lfsData.latest;
    return d && d.repoId === repoId() ? d : null;
  };
  const lfsInfo = (): LfsInfo | null => lfsCurrent()?.info ?? null;
  const lfsError = (): string | null => lfsCurrent()?.error ?? null;

  const lfsRun = (a: (typeof LFS_ACTIONS)[number]) => guarded(`lfs:${a.action}`, () =>
    runOp(`LFS ${a.action} failed`, async () => {
      await withBackgroundNotice(`Git LFS ${a.action}`, repo()?.name, () => invoke('cmd_lfs_run', { repoId: repoId(), action: a.action }));
      return a.done;
    }));

  const lfsInstall = () => guarded('lfs:install', () =>
    runOp('Git LFS initialization failed', async () => {
      await invoke('cmd_lfs_install', { repoId: repoId() });
      return 'Git LFS initialized for this repository';
    }));

  const lfsTrack = async () => {
    const pattern = await promptText({
      title: 'Track with Git LFS',
      label: 'Pattern (as in .gitattributes)',
      placeholder: '*.psd',
      confirmLabel: 'Track',
      validate: v => (v.trim() ? null : 'Enter a pattern'),
    });
    if (!pattern) return;
    await guarded('lfs:track', () => runOp('Track with Git LFS failed', async () => {
      await invoke('cmd_lfs_track', { repoId: repoId(), pattern, literal: false });
      return `Tracking ${pattern} with Git LFS`;
    }));
  };

  const lfsUntrack = (pattern: string) => guarded('lfs:untrack', () =>
    runOp('Untrack failed', async () => {
      await invoke('cmd_lfs_untrack', { repoId: repoId(), pattern });
      return `${pattern} is no longer tracked with Git LFS`;
    }));

  const lfsNetworkBusy = () => ['lfs:pull', 'lfs:push', 'lfs:fetch'].includes(busy() ?? '');
  const cancelLfs = () => {
    const id = repoId();
    if (id) invoke('cmd_cancel_operation', { repoId: id }).catch(e => toastError(e, 'Cancel failed'));
  };

  // ── Drag & drop: branches onto branches, commits onto branches (menu at the drop point) ──

  const localSubject = (b: BranchInfo): DragRef => ({ kind: 'ref', name: b.name, local: true, current: b.is_head, sha: b.target_sha, upstream: b.upstream ?? null });
  const remoteSubject = (b: BranchInfo): DragRef => ({
    kind: 'ref', name: b.name, local: false, current: false, sha: b.target_sha, remote: splitRemoteBranch(b.name, remoteNames()).remote,
  });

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
  // Key of the focused row: a refresh rebuilds the rows and drops the focus to <body>, so it is handed back to the same row.
  let focusedKey: string | null = null;
  const restoreFocus = () => {
    if (!focusedKey || document.activeElement !== document.body) return;
    const row = allNav().find(el => el.dataset.key === focusedKey);
    row?.focus({ preventScroll: true });
  };
  createEffect(() => {
    snapshot(); sidebarSections(); filter(); void prs.state;
    queueMicrotask(() => { restoreFocus(); ensureRoving(); });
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
    focusedKey = t?.dataset.key ?? null;
    if (t && t.tabIndex !== 0) setRoving(t);
  };
  // Focus moved away on purpose (the row is still there): a later refresh must not pull it back.
  const onTreeFocusOut = (e: FocusEvent) => {
    const t = e.target as HTMLElement;
    queueMicrotask(() => { if (t.isConnected && !treeEl?.contains(document.activeElement)) focusedKey = null; });
  };

  const prCount = () => {
    const r = prs();
    return r?.kind === 'ok' ? r.prs.length : undefined;
  };

  return (
    <aside class="sidebar" aria-label="Branches and refs">
      {/* No repository: no header band and rule over an empty column (the welcome screen says what to do). */}
      <Show when={repo()}>
      <div class="sidebar-header">
        {/* Decoration beside the repository name. */}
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
          {/* The branch pill right above names the branch: no subtitle repeating it. With no repository the pill says so: said once. */}
          <span class="sidebar-repo-name">{repo()?.name ?? ''}</span>
        </div>
        <Show when={repo()}>
          {(r) => (
            <button
              class="sidebar-add-btn sidebar-repo-settings"
              onClick={() => openModal('repo-settings', r().id)}
              title="Repository settings"
              aria-label="Repository settings"
            >{Icon.gear(13)}</button>
          )}
        </Show>
      </div>
      </Show>

      <Show when={repo() && !repo()!.missing}>
        <div class="sidebar-filter">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>
          <input
            placeholder="Filter refs"
            aria-label="Filter sidebar"
            value={filter()}
            onInput={e => setFilter(e.currentTarget.value)}
            onKeyDown={e => { if (e.key === 'Escape' && filter()) { e.stopPropagation(); setFilter(''); } }}
          />
          <Show when={filter()}>
            <button class="sidebar-filter-clear" aria-label="Clear filter" onClick={() => setFilter('')}>{Icon.cross(10)}</button>
          </Show>
        </div>
      </Show>

      <div
        class="sidebar-scroll"
        ref={(el) => {
          treeEl = el;
          // A menu on a row outside the branch multi-selection is for that row alone (capture: before the row builds its menu).
          el.addEventListener('contextmenu', (e) => { if (multi().length && !(e.target as HTMLElement).closest('.multi-selected')) setMulti([]); }, true);
        }}
        role="tree"
        aria-label="Branches, remotes, tags and stashes"
        onKeyDown={onTreeKeyDown}
        onFocusIn={onTreeFocusIn}
        onFocusOut={onTreeFocusOut}
      >
        {/* A missing folder is said once, by the main panel, with its Locate and Remove actions. */}
        <Show when={repo() && !repo()!.missing}>
          <Show when={noMatches()}>
            <div class="sidebar-no-repo">No ref matches “{filter().trim()}”</div>
          </Show>
          <Show when={snapshot().errors.length > 0}>
            <div class="sidebar-error" title={snapshot().errors.join('\n')}>Some lists failed to load: {snapshot().errors[0]}</div>
          </Show>

          <Show when={!filtering() || localBranches().length > 0}>
          <SidebarSection
            label="Local"
            sectionKey="local"
            count={listsLoaded() ? localBranches().length : undefined}
            forceOpen={filtering()}
            action={<button class="sidebar-add-btn" onClick={() => openModal('new-branch')} title="New branch" aria-label="New branch">{Icon.plus(12)}</button>}
          >
            {/* An empty section is its header and its 0: a "No …" row under every header only repeated the count. */}
            <For each={localBranches()} fallback={<Show when={!listsLoaded()}><EmptyRow text="Loading…" /></Show>}>
              {(branch) => {
                const dnd = dragSubject(() => localSubject(branch));
                let rowEl: HTMLDivElement | undefined;
                createEffect(() => {
                  if (!rowEl) return;
                  onCleanup(registerSubjectTarget(rowEl, localSubject(branch)));
                });
                return (
                  <TreeRow
                    ref={el => rowEl = el}
                    class="sidebar-branch-row"
                    classList={{
                      head: branch.is_head,
                      selected: selectedCommitSha() === branch.target_sha,
                      'multi-selected': multi().includes(branch.name),
                      busy: busy()?.endsWith(`:${branch.name}`) ?? false,
                      'graph-hidden': refHidden(`refs/heads/${branch.name}`),
                    }}
                    selected={selectedCommitSha() === branch.target_sha || multi().includes(branch.name)}
                    title={`${branch.name} · ${branch.target_sha.slice(0, 7)}${branch.is_head ? ' (current)' : ': double-click or Enter to check out'} · ${isMac ? '⌘' : 'Ctrl'} / ${isMac ? '⇧' : 'Shift'} click to select several`}
                    icon={branch.is_head ? Icon.check(12) : Icon.branch(13)}
                    name={branch.name}
                    mono
                    match={f()}
                    meta={
                      <>
                        <BranchPrPill branch={branch.name} />
                        <Show when={(branch.ahead ?? 0) > 0}><span class="sidebar-ab ahead" data-tip={`${branch.ahead} to push`}>↑{branch.ahead}</span></Show>
                        <Show when={(branch.behind ?? 0) > 0}><span class="sidebar-ab behind" data-tip={`${branch.behind} to pull`}>↓{branch.behind}</span></Show>
                        <Show when={branch.is_head}><span class="head-pill">HEAD</span></Show>
                        <Show when={gp().pinned === `refs/heads/${branch.name}`}><span class="sb-pin" title="Pinned to the left of the graph">{Icon.pin(11)}</span></Show>
                        <EyeToggle hidden={refHidden(`refs/heads/${branch.name}`)} what={branch.name} onToggle={() => toggleRef(`refs/heads/${branch.name}`)} />
                      </>
                    }
                    onMouseDown={dnd.onMouseDown}
                    onSelect={(e) => selectBranch(branch, e)}
                    onActivate={() => { if (!branch.is_head) void checkout(branch.name); else setSelectedCommitSha(branch.target_sha); }}
                    menu={() => {
                      if (multi().length > 1 && multi().includes(branch.name)) return multiMenu(multi());
                      // The menu is for this row alone: drop a stale multi-selection so it does not contradict it.
                      if (multi().length) setMulti([]);
                      return localMenu(branch);
                    }}
                  />
                );
              }}
            </For>
          </SidebarSection>
          </Show>

          <Show when={(!filtering() || remoteGroups().length > 0) && !emptyOnUnborn(remoteGroups().length)}>
          <SidebarSection
            label="Remotes"
            sectionKey="remotes"
            count={listsLoaded() ? remoteCount() : undefined}
            forceOpen={filtering()}
            action={<button class="sidebar-add-btn" onClick={addRemote} title="Add remote" aria-label="Add remote">{Icon.plus(12)}</button>}
          >
            <For each={remoteGroups()} fallback={<Show when={!listsLoaded()}><EmptyRow text="Loading…" /></Show>}>
              {(group) => (
                <>
                  <TreeRow
                    class="sidebar-remote-group"
                    classList={{ busy: busy()?.endsWith(`:${group.remote}`) ?? false, 'graph-hidden': refHidden(`refs/remotes/${group.remote}/`) }}
                    title={remoteInfo(group.remote)?.url ?? group.remote}
                    icon={Icon.cloud(13)}
                    name={group.remote}
                    mono
                    meta={<>
                      <Show when={!branches().some(b => !b.is_local && b.name.startsWith(`${group.remote}/`))}><span class="sb-meta-mono">not fetched</span></Show>
                      <EyeToggle hidden={refHidden(`refs/remotes/${group.remote}/`)} what={`all branches of ${group.remote}`} onToggle={() => toggleRef(`refs/remotes/${group.remote}/`)} />
                    </>}
                    onActivate={() => fetchRemote(group.remote, null)}
                    menu={() => remoteGroupMenu(group.remote)}
                  />
                  <For each={group.list}>
                    {(branch) => {
                      const dnd = dragSubject(() => remoteSubject(branch));
                      let rowEl: HTMLDivElement | undefined;
                      createEffect(() => {
                        if (!rowEl) return;
                        onCleanup(registerSubjectTarget(rowEl, remoteSubject(branch)));
                      });
                      return (
                      <TreeRow
                        ref={el => rowEl = el}
                        onMouseDown={dnd.onMouseDown}
                        class="sidebar-remote-row"
                        classList={{ selected: selectedCommitSha() === branch.target_sha, 'graph-hidden': refHidden(`refs/remotes/${branch.name}`) }}
                        meta={<EyeToggle hidden={refHidden(`refs/remotes/${branch.name}`)} what={branch.name} onToggle={() => toggleRef(`refs/remotes/${branch.name}`)} />}
                        selected={selectedCommitSha() === branch.target_sha}
                        level={3}
                        title={`${branch.name}: double-click or Enter to check out as a local tracking branch`}
                        icon={Icon.branch(13)}
                        name={splitRemoteBranch(branch.name, remoteNames()).branch}
                        mono
                        match={f()}
                        onSelect={() => setSelectedCommitSha(branch.target_sha)}
                        onActivate={() => checkoutRemote(branch.name)}
                        menu={() => remoteMenu(branch)}
                      />
                      );
                    }}
                  </For>
                </>
              )}
            </For>
          </SidebarSection>
          </Show>

          {/* No remote a hosting API can talk to: the section could only ever fail. Unknown remotes keep it. */}
          <Show when={!filtering() && !noApiRemote()}>
          <SidebarSection
            label="Pull requests"
            sectionKey="prs"
            count={prCount()}
            action={<button class="sidebar-add-btn" onClick={() => refetchPrs()} title="Refresh pull requests" aria-label="Refresh pull requests">{Icon.refresh(12)}</button>}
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
                    onActivate={() => {
                      const r = prs();
                      const id = repoId();
                      if (r?.kind === 'ok' && id) openPullRequest({ repoId: id, remote: r.remote, number: pr.number });
                    }}
                  />
                )}
              </For>
            </Show>
            <Show when={prs()?.kind === 'no-remote' && listsLoaded()}>
              {/* A remote on an unsupported host is not fixed by adding another remote: its server is. */}
              <Show when={snapshot().remotes.length > 0} fallback={
                <>
                  <EmptyRow text="No remote" />
                  <div class="sidebar-footer-action">
                    <button class="sidebar-add-btn-text" onClick={addRemote}>Add remote…</button>
                  </div>
                </>
              }>
                <EmptyRow text={linkUnavailableReason(snapshot().remotes, null) ?? 'No GitHub, GitLab or Bitbucket remote'} />
                {/* No server can host a folder on this machine: the link would lead nowhere. */}
                <Show when={!snapshot().remotes.every(r => LOCAL_REMOTE_URL.test(r.url))}>
                  <div class="sidebar-footer-action">
                    <button class="sidebar-add-btn-text" onClick={() => openModal('settings', 'accounts')}>Add a server…</button>
                  </div>
                </Show>
              </Show>
            </Show>
            <Show when={prs()?.kind === 'unauth'}>
              <div class="sidebar-footer-action">
                <button class="sidebar-add-btn-text" onClick={() => openModal('settings', 'accounts')}>Connect account…</button>
              </div>
            </Show>
            <Show when={prs()?.kind === 'error'}><EmptyRow text="Could not load pull requests" /></Show>
            {/* Only a truncated list has more to show; the panel adds nothing to an empty one. */}
            <Show when={prs()?.kind === 'ok' && (prs() as Extract<PRLoadResult, { kind: 'ok' }>).prs.length > 8}>
              <div class="sidebar-pr-empty">
                <button class="sidebar-view-all" onClick={() => setPrPanelOpen(true)}>View all</button>
              </div>
            </Show>
          </SidebarSection>
          </Show>

          <Show when={(!filtering() || tags().length > 0) && !emptyOnUnborn(tags().length)}>
          <SidebarSection
            label="Tags"
            sectionKey="tags"
            count={listsLoaded() ? tags().length : undefined}
            forceOpen={filtering()}
            action={
              <>
                <EyeToggle hidden={refHidden(ALL_TAGS)} what="all tags" onToggle={() => toggleRef(ALL_TAGS)} />
                <button class="sidebar-add-btn" onClick={() => openModal('new-tag')} title="New tag" aria-label="New tag">{Icon.plus(12)}</button>
                <button class="sidebar-add-btn" onClick={pushTags} title={noRemote() ?? `Push all tags to ${defaultRemote()}`} aria-label="Push tags" disabled={remoteNames().length === 0}>{Icon.push(12)}</button>
                <button
                  class="sidebar-add-btn"
                  onClick={() => { const p = repo()?.path; if (p) setTagsHidden(p, !tagsHidden(p)); }}
                  title={tagsHidden(repo()?.path) ? 'Show tags in the sidebar' : 'Hide tags in the sidebar'}
                  aria-label={tagsHidden(repo()?.path) ? 'Show tags' : 'Hide tags'}
                >{tagsHidden(repo()?.path) ? Icon.eyeOff(12) : Icon.eye(12)}</button>
              </>
            }
          >
            <Show when={tagsHidden(repo()?.path) && !filtering()}>
              <div class="sidebar-footer-action">
                <button class="sidebar-add-btn-text" onClick={() => { const p = repo()?.path; if (p) setTagsHidden(p, false); }}>Show {tags().length} hidden tag{tags().length === 1 ? '' : 's'}</button>
              </div>
            </Show>
            <For each={tagsHidden(repo()?.path) && !filtering() ? [] : tags()} fallback={<Show when={!listsLoaded()}><EmptyRow text="Loading…" /></Show>}>
              {(tag) => (
                <TreeRow
                  class="sidebar-tag-row"
                  classList={{ selected: selectedCommitSha() === tag.sha }}
                  selected={selectedCommitSha() === tag.sha}
                  title={`${tag.name} · ${tag.sha.slice(0, 7)}`}
                  icon={Icon.tag(12)}
                  name={tag.name}
                  mono
                  match={f()}
                  meta={<span class="sb-meta-mono">{tag.sha?.slice(0, 7)}</span>}
                  onSelect={() => setSelectedCommitSha(tag.sha)}
                  menu={() => tagMenu(tag)}
                />
              )}
            </For>
          </SidebarSection>
          </Show>

          <Show when={(!filtering() || stashes().length > 0) && !emptyOnUnborn(stashes().length)}>
          <SidebarSection
            label="Stashes"
            sectionKey="stash"
            count={listsLoaded() ? stashes().length : undefined}
            forceOpen={filtering()}
            action={
              <>
                <EyeToggle hidden={gp().hideStashes} what="stashes" onToggle={() => setGp(x => ({ ...x, hideStashes: !x.hideStashes }))} />
                {/* aria-disabled keeps the reason reachable from the keyboard. */}
                <button class="sidebar-add-btn" aria-disabled={stashBlockedReason() ? 'true' : undefined}
                  onClick={() => { if (!stashBlockedReason()) openModal('stash'); }} title={stashBlockedReason() ?? 'Stash changes'} aria-label="Stash changes">{Icon.plus(12)}</button>
              </>
            }
          >
            <For each={stashes()} fallback={<Show when={!listsLoaded()}><EmptyRow text="Loading…" /></Show>}>
              {(stash) => (
                <TreeRow
                  class="sidebar-stash-row"
                  title={`${stash.message}: double-click to apply, right-click for more`}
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
          </Show>

          {/* A repository without a commit has nothing to check out in a worktree: no add rows until the first commit. */}
          <Show when={(!filtering() || worktrees().length > 0) && (hasCommits() !== false || worktrees().length > 0)}>
          <SidebarSection
            label="Worktrees"
            sectionKey="worktrees"
            count={listsLoaded() ? worktrees().length : undefined}
            forceOpen={filtering()}
            emptyBody
            action={<Show when={hasCommits() !== false}><button class="sidebar-add-btn" onClick={() => openModal('add-worktree')} title="Add worktree" aria-label="Add worktree">{Icon.plus(12)}</button></Show>}
          >
            <For each={worktrees()} fallback={
              <Show when={listsLoaded()} fallback={<EmptyRow text="Loading…" />}>
                <div class="sidebar-footer-action">
                  <button class="sidebar-add-btn-text" onClick={() => openModal('add-worktree')}>Add worktree…</button>
                </div>
              </Show>
            }>
              {(wt) => (
                <TreeRow
                  class="sidebar-worktree-row"
                  title={`${wt.is_detached ? '(detached)' : wt.branch.replace('refs/heads/', '')}${wt.is_locked ? ` (locked${wt.lock_reason ? `: ${wt.lock_reason}` : ''})` : ''} · ${wt.path}
Double-click or Enter to open in a new tab`}
                  icon={Icon.worktree(13)}
                  name={wt.is_detached ? '(detached)' : wt.branch.replace('refs/heads/', '')}
                  mono
                  meta={
                    <>
                      <Show when={wt.is_locked}><span class="sidebar-badge" title={wt.lock_reason ? `Locked: ${wt.lock_reason}` : 'Locked worktree'}>locked</span></Show>
                      <span class="sb-meta-mono">{wt.head_sha.slice(0, 7)}</span>
                    </>
                  }
                  onActivate={() => openAsTab(wt.path)}
                  menu={() => [
                    { label: 'Open in new tab', onClick: () => openAsTab(wt.path) },
                    { label: 'Copy path', onClick: () => copyText(wt.path) },
                    'sep',
                    wt.is_locked
                      ? { label: 'Unlock', onClick: () => { const id = repoId(); if (id) void unlockWorktree(id, wt); } }
                      : { label: 'Lock…', onClick: () => { const id = repoId(); if (id) void lockWorktree(id, wt); } },
                    { label: 'Manage worktrees…', onClick: () => openModal('add-worktree') },
                    'sep',
                    { label: 'Remove…', onClick: () => { const id = repoId(); if (id) requestRemoveWorktree(id, wt); }, danger: true, disabled: wt.is_locked, reason: 'Unlock it first' },
                  ]}
                />
              )}
            </For>
          </SidebarSection>
          </Show>

          <Show when={(!filtering() || submodules().length > 0) && !emptyOnUnborn(submodules().length)}>
          <SidebarSection
            label="Submodules"
            sectionKey="submodules"
            count={listsLoaded() ? submodules().length : undefined}
            forceOpen={filtering() && submodules().length > 0}
            action={
              <>
                <button class="sidebar-add-btn" onClick={() => updateSubmodules(null)} title="Update all submodules" aria-label="Update all submodules" disabled={submodules().length === 0}>{Icon.refresh(12)}</button>
                <button class="sidebar-add-btn" onClick={requestAddSubmodule} title="Add submodule" aria-label="Add submodule">{Icon.plus(12)}</button>
              </>
            }
          >
            <For each={submodules()} fallback={<Show when={!listsLoaded()}><EmptyRow text="Loading…" /></Show>}>
              {(sub) => {
                const fullPath = () => joinPath(repo()?.path ?? '', sub.path);
                return (
                  <TreeRow
                    class="sidebar-submodule-row"
                    title={`${sub.url}\n${sub.sha.slice(0, 7)}: double-click or Enter to open in a new tab`}
                    icon={Icon.submodule(13)}
                    name={sub.path}
                    mono
                    meta={
                      <>
                        <Show when={!sub.is_initialized}><span class="sidebar-badge warn" data-tip="Not initialized: use Initialize and update">not initialized</span></Show>
                        <Show when={sub.pointer_staged}><span class="sidebar-badge">staged</span></Show>
                        <Show when={sub.has_changes}><span class="sidebar-badge">modified</span></Show>
                        <span class="sb-meta-mono">{sub.sha.slice(0, 7)}</span>
                      </>
                    }
                    onActivate={() => { if (sub.is_initialized) openAsTab(fullPath()); }}
                    menu={() => [
                      { header: { kind: 'Submodule', title: sub.path, sub: sub.sha.slice(0, 7) } },
                      { label: sub.is_initialized ? 'Update' : 'Initialize and update', onClick: () => updateSubmodules(sub.path) },
                      { label: 'Open in new tab', onClick: () => openAsTab(fullPath()), disabled: !sub.is_initialized, reason: 'Not initialized: update it first' },
                      { label: 'Commit pointer change', onClick: () => { const id = repoId(); if (id) void commitSubmodulePointers(id, sub.path); }, disabled: commitPointerBlocker(sub) !== null, reason: commitPointerBlocker(sub) ?? undefined },
                      'sep',
                      { label: 'Edit URL or branch…', onClick: () => requestEditSubmodule(sub) },
                      { label: 'Sync URLs from .gitmodules', onClick: syncSubmodules },
                      { label: 'Copy URL', onClick: () => copyText(sub.url) },
                      { label: 'Submodule settings…', onClick: openSubmoduleSettings },
                      'sep',
                      { label: 'Discard submodule changes…', onClick: () => { const id = repoId(); if (id) void discardSubmoduleChanges(id, sub); }, disabled: discardChangesBlocker(sub) !== null, reason: discardChangesBlocker(sub) ?? undefined, danger: true },
                      { label: 'Remove…', onClick: () => { const id = repoId(); if (id) void removeSubmodule(id, sub); }, danger: true },
                    ]}
                  />
                );
              }}
            </For>
          </SidebarSection>
          </Show>

          {/* GitFlow needs a first commit to branch develop from: the section (and its Initialize row) waits for it. */}
          <Show when={!filtering() && hasCommits() !== false}><GitFlowSection filter={f()} /></Show>

          <Show when={!filtering() && lfsError()}>
            {(err) => (
              <SidebarSection label="LFS" sectionKey="lfs">
                <EmptyRow text={`Git LFS status unavailable: ${err()}`} />
              </SidebarSection>
            )}
          </Show>
          <Show when={!filtering() && lfsInfo() && (lfsInfo()!.used || lfsInfo()!.version) ? lfsInfo() : null}>
            {(lfs) => (
              <SidebarSection
                label="LFS"
                sectionKey="lfs"
                count={lfs().patterns.length}
                action={<>
                  <button class="sidebar-add-btn" onClick={lfsTrack} disabled={!lfs().version} title="Track a pattern with Git LFS" aria-label="Track a pattern with Git LFS">{Icon.plus(12)}</button>
                  {/* Five sync commands as bordered buttons outweighed the patterns they serve: one menu on the header, like the other sections' actions. */}
                  <Show when={lfs().version && (lfs().patterns.length > 0 || lfs().missing.length > 0)}>
                    <button class="sidebar-add-btn" data-tip="Git LFS actions" aria-label="Git LFS actions" aria-haspopup="menu" disabled={busy() !== null}
                      onClick={(e) => openMenuAt(e.currentTarget, LFS_ACTIONS.map((a): MenuItem => ({ label: a.label, title: a.hint, onClick: () => lfsRun(a) })), 'Git LFS actions')}>{Icon.more(12)}</button>
                  </Show>
                </>}
              >
                <Show when={lfs().version} fallback={<EmptyRow text="This repository uses Git LFS, which is not installed" />}>
                  <Show when={!lfs().initialized}>
                    <div class="sidebar-lfs-row">
                      <button class="sidebar-lfs-btn" disabled={busy() !== null} onClick={lfsInstall}>Initialize LFS on this repository</button>
                    </div>
                  </Show>
                  <Show when={lfs().missing.length > 0}>
                    <div class="sidebar-lfs-row warn" role="status" title={lfs().missing.slice(0, 20).join('\n')}>
                      <span>{lfs().missing.length} LFS file{lfs().missing.length === 1 ? '' : 's'} not downloaded</span>
                      <button class="sidebar-lfs-btn" disabled={busy() !== null} onClick={() => lfsRun(LFS_ACTIONS[0])}>
                        {busy() === 'lfs:pull' ? 'Pulling…' : 'Pull LFS'}
                      </button>
                    </div>
                  </Show>
                  <For each={lfs().patterns}>
                    {(p) => (
                      <TreeRow
                        class="sidebar-lfs-pattern"
                        title={`${p.pattern} (${p.source})`}
                        icon={Icon.folder(13)}
                        name={p.pattern}
                        mono
                        meta={<span class="sb-meta-mono">{p.source}</span>}
                        menu={() => [
                          { header: { kind: 'LFS pattern', title: p.pattern } },
                          { label: 'Untrack', onClick: () => lfsUntrack(p.pattern) },
                          { label: 'Copy pattern', onClick: () => copyText(p.pattern) },
                        ]}
                      />
                    )}
                  </For>
                  {/* A running network command stays visible with its way out; the commands themselves live in the header menu. */}
                  <Show when={busy()?.startsWith('lfs:') && LFS_ACTIONS.find(a => busy() === `lfs:${a.action}`)}>
                    {(a) => (
                      <div class="sidebar-lfs-row" role="status">
                        <span>{a().busy}</span>
                        <Show when={lfsNetworkBusy()}>
                          <button class="sidebar-lfs-btn" onClick={cancelLfs}>Cancel</button>
                        </Show>
                      </div>
                    )}
                  </Show>
                </Show>
              </SidebarSection>
            )}
          </Show>
        </Show>
      </div>

      <div class="sidebar-footer">
        {/* With no repository the welcome screen's primary button is the way in: no second copy here. */}
        <Show when={repo()}>
          <button class="sidebar-open-repo" onClick={() => openModal('repo-picker')}>
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2 5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5Z"/>
            </svg>
            Open repository…
          </button>
        </Show>
        <button class="sidebar-settings-btn" onClick={() => openModal('settings')} title="Settings" aria-label="Settings">
          {Icon.gear(15)}
        </button>
      </div>

      <ContextMenu />
    </aside>
  );
}
