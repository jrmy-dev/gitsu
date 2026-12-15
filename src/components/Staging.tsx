import { createSignal, createEffect, createMemo, createResource, For, Show, onCleanup, onMount } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { registerDropTarget, useDraggable } from '../dnd';
import type { DropInfo } from '../dnd';
import type { DragSource } from '../stores/dragStore';
import { dragging, dragSource } from '../stores/dragStore';
import {
  repoVersion, selectedCommitSha, selectedFilePath,
} from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import {
  fetchWorkdirStatus, fetchWorkdirDiff, selectWorkdirFile, selectedFileSide, WIP_SHA,
} from '../stores/workdirStore';
import type { WorkdirEntry, WorkdirSnapshot } from '../stores/workdirStore';
import type { FileDiff } from '../utils/diffParser';
import { splitPath } from '../utils/diffParser';
import { discardPrompt, discardUndoNote, statusCode, statusClass, statusTitle } from '../utils/fileStatus';
import { discardCoverage, reportUndoCoverage, type UndoCoverage } from '../utils/discardUndo';
import { toastError, errorMessage } from '../utils/errorHandler';
import { useConfirm } from './ConfirmDialog';
import { Composer } from './Composer';
import { exclusive } from '../gitActions';
import { fitMenu } from '../utils/menuPlacement';
import { focusFirstMenuItem, handleMenuKey, isContextMenuKey, menuPointFor } from '../utils/a11y';
import { lfsTrackTargets, type LfsTrackTarget } from '../utils/lfs';
import { showToast } from './Toast';
import { AIWorkingBar } from './ai/AIWorkingBar';
import { openFileView } from '../stores/fileViewStore';
import { confirmDestructive } from '../utils/destructive';
import { toOpState } from './RepoStateBanner';
import { copyFilePath, folderOf, openDiffTool, openInEditor, openMergeTool, openTerminal, revealInFileManager } from '../externalTools';
import { stashPaths } from '../stashActions';
import { ActionMenu, FileListBar, FolderRow } from './FileListParts';
import {
  buildFileTree, filterFiles, flattenTree, folderActions, folderFiles, loadFileListPrefs, reuseRows, ROW_LIMIT, saveFileListPrefs, sortFiles, treeIndent,
  type FileListPrefs, type TreeFolder, type TreeRow,
} from '../utils/fileTree';
import {
  deletePath, disableFileMode, ignoreChoices, ignorePath, modeBadge, modeTitle, newFile, renamePath, stageModeChange,
} from '../workfileActions';

interface StagingProps { repoId: string | null }

const EMPTY: WorkdirSnapshot = { staged: [], unstaged: [], conflicted: [] };

interface MenuState { x: number; y: number; entry: WorkdirEntry; /** Opened from the keyboard: the first item takes focus. */ keyboard?: boolean }
interface FolderMenuState { x: number; y: number; side: WorkdirEntry['side']; folder: TreeFolder<WorkdirEntry> }

/** A context menu entry; `'-'` is a separator. */
export type MenuItem = '-' | { label: string; run: () => void; danger?: boolean; /** Full name for screen readers when the label leans on a group heading. */ aria?: string };
/** The file menu also carries short group headings. */
type FileMenuItem = MenuItem | { heading: string };

/** File actions beyond staging: mode change, ignore rules, rename, delete. */
function fileMenuItems(repoId: string, e: WorkdirEntry, extra: MenuItem[] = []): FileMenuItem[] {
  const items: FileMenuItem[] = [...extra];
  const onDisk = e.status !== 'Deleted';
  items.push('-');
  if (onDisk) items.push({ label: 'Open in external editor', run: () => void openInEditor(repoId, e.path) });
  if (e.side === 'conflicted') items.push({ label: 'Open in merge tool', run: () => void openMergeTool(repoId, e.path) });
  else if (e.status !== 'Untracked') {
    items.push({ label: 'Open in diff tool', run: () => void openDiffTool(repoId, { path: e.path, side: e.side === 'staged' ? 'staged' : 'unstaged' }) });
  }
  if (onDisk) items.push({ label: 'Reveal in file manager', run: () => void revealInFileManager(repoId, e.path) });
  items.push({ label: 'Open terminal here', run: () => void openTerminal(repoId, folderOf(e.path)) });
  if (e.mode && e.side !== 'conflicted') {
    const staged = e.side === 'staged';
    items.push('-', { label: staged ? 'Unstage mode change' : 'Stage mode change', run: () => void stageModeChange(repoId, e.path, staged) });
  }
  if (e.side === 'conflicted') return items;
  const tracked = e.status !== 'Untracked' && !(e.side === 'staged' && e.status === 'Added');
  items.push('-', { heading: 'Ignore' });
  for (const c of ignoreChoices(e.path)) {
    items.push({ label: c.label, aria: `Ignore ${c.label}`, run: () => void ignorePath(repoId, e.path, c.target) });
  }
  items.push({ label: 'On this machine only (.git/info/exclude)', run: () => void ignorePath(repoId, e.path, 'file', { localOnly: true }) });
  if (tracked) {
    items.push('-', { heading: 'Stop tracking and ignore' });
    for (const c of ignoreChoices(e.path)) {
      items.push({ label: `${c.label}…`, aria: `Stop tracking and ignore ${c.label}`, run: () => void ignorePath(repoId, e.path, c.target, { untrack: true }), danger: true });
    }
  }
  items.push('-', { label: 'Stash this file…', run: () => void stashPaths(repoId, [e.path]) });
  if (e.status !== 'Deleted') {
    items.push({ label: 'Rename / move…', run: () => void renamePath(repoId, e.path) });
    items.push({ label: 'Move to trash…', run: () => void deletePath(repoId, e.path), danger: true });
  }
  return items;
}

export function Staging(props: StagingProps) {
  const { confirm } = useConfirm();
  const [snap,    setSnap]    = createSignal<WorkdirSnapshot>(EMPTY);
  const [stats,   setStats]   = createSignal<Map<string, FileDiff>>(new Map());
  const [loadErr, setLoadErr] = createSignal<string | null>(null);
  const [busy,    setBusy]    = createSignal(false);
  const [menu,    setMenu]    = createSignal<MenuState | null>(null);
  const [folderMenu, setFolderMenu] = createSignal<FolderMenuState | null>(null);
  // File list views: persisted list / tree and sort; filter and folded folders for the session.
  const [listPrefs, setListPrefs] = createSignal<FileListPrefs>(loadFileListPrefs('staging'));
  const [filter, setFilter] = createSignal('');
  const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set());
  const updatePrefs = (p: FileListPrefs) => { setListPrefs(p); saveFileListPrefs('staging', p); };
  const shown = (list: WorkdirEntry[]) => sortFiles(filterFiles(list, filter()), listPrefs().sort);
  const toggleFolder = (side: string, path: string, collapse?: boolean) => {
    const key = `${side}:${path}`;
    const next = new Set(collapsed());
    const fold = collapse ?? !next.has(key);
    if (fold) next.add(key); else next.delete(key);
    setCollapsed(next);
  };
  let stagedEl!: HTMLDivElement;
  let unstagedEl!: HTMLDivElement;

  let shownRepo: string | null = null;
  createEffect(() => {
    const id = props.repoId;
    const version = repoVersion();
    // Clear on repo switch (but not on refreshes, to avoid flicker).
    if (id !== shownRepo) { shownRepo = id; setSnap(EMPTY); setStats(new Map()); setLoadErr(null); }
    if (!id) return;
    fetchWorkdirStatus(id, version).then(
      s => {
        if (props.repoId !== id || repoVersion() !== version) return;
        setSnap(s); setLoadErr(null);
      },
      e => {
        if (props.repoId !== id) return;
        setLoadErr(errorMessage(e, 'Failed to read status'));
      },
    );
    // Line counts are cosmetic: a failed workdir diff only hides them.
    fetchWorkdirDiff(id, version).then(
      m => { if (props.repoId === id && repoVersion() === version) setStats(m); },
      () => { if (props.repoId === id) setStats(new Map()); },
    );
  });

  // Conflicted files picked for a bulk action, and files whose resolution can be undone.
  const [conflictSel, setConflictSel] = createSignal<Set<string>>(new Set());
  const [resolved, setResolved] = createSignal<Set<string>>(new Set());
  createEffect(() => {
    const id = props.repoId;
    const version = repoVersion();
    const present = new Set(snap().conflicted.map(e => e.path));
    setConflictSel(sel => new Set([...sel].filter(p => present.has(p))));
    if (!id) { setResolved(new Set<string>()); return; }
    invoke<string[]>('cmd_resolved_conflict_paths', { repoId: id }).then(
      paths => { if (props.repoId === id && repoVersion() === version) setResolved(new Set(paths)); },
      () => { if (props.repoId === id) setResolved(new Set<string>()); },
    );
  });
  const toggleConflict = (path: string) => {
    const next = new Set(conflictSel());
    if (next.has(path)) next.delete(path); else next.add(path);
    setConflictSel(next);
  };
  // In a rebase "ours" is the upstream being rebased onto and "theirs" is the user's own commit.
  const [conflictOp] = createResource(
    () => (snap().conflicted.length > 0 && props.repoId ? props.repoId : null),
    async (repoId) => toOpState(await invoke<string>('cmd_get_operation_state', { repoId }).catch(() => 'clean')),
  );
  const sideVersion = (action: 'ours' | 'theirs') => conflictOp() === 'rebase'
    ? (action === 'ours' ? 'the upstream (the branch being rebased onto)' : 'your commit’s')
    : (action === 'ours' ? 'the current branch’s' : 'the incoming');
  async function bulkConflicts(action: 'ours' | 'theirs' | 'resolved') {
    const paths = [...conflictSel()];
    if (!paths.length) return;
    const n = `${paths.length} file${paths.length > 1 ? 's' : ''}`;
    if (action !== 'resolved') {
      const ok = await confirmDestructive({
        title: `Take the ${action === 'ours' ? 'current' : 'incoming'} version for ${n}?`,
        message: `Each file is replaced by ${sideVersion(action)} version and staged; edits made to the conflicted files are lost.`,
        detail: paths.slice(0, 20).join('\n'),
        confirmLabel: action === 'ours' ? 'Take current' : 'Take incoming',
      });
      if (!ok) return;
    }
    await run(async () => {
      if (action === 'resolved') await invoke('cmd_mark_conflicts_resolved', { repoId: props.repoId, paths });
      else await invoke('cmd_resolve_conflicts', { repoId: props.repoId, paths, strategy: action });
      setConflictSel(new Set<string>());
      showToast(action === 'resolved' ? `Marked ${n} as resolved` : `Took the ${action === 'ours' ? 'current' : 'incoming'} version for ${n}`, 'success');
    }, 'Conflict action failed');
  }
  const unresolve = (path: string) => run(async () => {
    await invoke('cmd_unresolve_conflicts', { repoId: props.repoId, paths: [path] });
    showToast(`${path} is conflicted again`, 'success', 'Its working file was kept.');
  }, 'Could not mark as conflicted');

  const changesCount = () => snap().unstaged.length;
  const stagedCount  = () => snap().staged.length;

  async function run(action: () => Promise<unknown>, errorTitle: string) {
    const id = props.repoId;
    if (!id || busy()) return;
    setBusy(true);
    try {
      await exclusive(id, 'staging', async () => {
        try { await action(); } catch (e) { toastError(e, errorTitle); }
      });
    } finally {
      setBusy(false);
    }
  }

  const stageFile   = (path: string) => run(() => invoke('cmd_stage_file',   { repoId: props.repoId, path }), `Failed to stage ${path}`);
  const unstageFile = (path: string) => run(() => invoke('cmd_unstage_file', { repoId: props.repoId, path }), `Failed to unstage ${path}`);
  const stageAll    = () => run(() => invoke('cmd_stage_all',   { repoId: props.repoId }), 'Failed to stage all');
  const unstageAll  = () => run(() => invoke('cmd_unstage_all', { repoId: props.repoId }), 'Failed to unstage all');
  const trackLfs    = (t: LfsTrackTarget) => run(async () => {
    await invoke('cmd_lfs_track', { repoId: props.repoId, pattern: t.pattern, literal: t.literal });
    showToast(`Tracking ${t.pattern} with Git LFS`, 'success', 'Staged from now on as LFS pointers.');
  }, 'Track with LFS failed');

  async function discardFile(entry: WorkdirEntry) {
    if (entry.side === 'conflicted') return;
    // Staged side: restore the file to HEAD in both the index and the working tree.
    const includeStaged = entry.side === 'staged';
    const ok = await confirm({
      ...discardPrompt(entry.path, entry.status, includeStaged, await discardCoverage(props.repoId, [entry.path])),
      dangerConfirm: true,
    });
    if (!ok) return;
    await run(
      async () => reportUndoCoverage(await invoke<UndoCoverage>('cmd_discard_changes', { repoId: props.repoId, path: entry.path, includeStaged })),
      `Failed to discard ${entry.path}`,
    );
  }

  async function discardAll() {
    const tracked = snap().unstaged.filter(e => e.status !== 'Untracked');
    if (!tracked.length) return;
    const trackedPaths = tracked.map(e => e.path);
    const uncovered = await discardCoverage(props.repoId, trackedPaths);
    const ok = await confirm({
      title: 'Discard all unstaged changes?',
      message: `Unstaged changes in ${tracked.length} tracked file${tracked.length > 1 ? 's' : ''} will be lost. Untracked files are kept. ${discardUndoNote(uncovered, tracked.length)}`,
      confirmLabel: 'Discard all',
      dangerConfirm: true,
    });
    if (!ok) return;
    await run(
      async () => reportUndoCoverage(await invoke<UndoCoverage>('cmd_discard_files', { repoId: props.repoId, paths: trackedPaths, includeStaged: false })),
      'Failed to discard changes',
    );
  }

  createEffect(() => {
    if (!stagedEl || !unstagedEl) return;
    const sideOf = (info: DropInfo) => (info.sourcePayload as WorkdirEntry | undefined)?.side;
    const fromSide = (side: string) => (src: DragSource) => (src.payload as WorkdirEntry | undefined)?.side === side;
    const cleanStaged = registerDropTarget(
      stagedEl, { kind: 'stage', id: 'staged-panel' }, ['file'],
      (info: DropInfo) => { if (sideOf(info) === 'unstaged') stageFile(info.sourceId); },
      fromSide('unstaged'),
    );
    const cleanUnstaged = registerDropTarget(
      unstagedEl, { kind: 'unstage', id: 'unstaged-panel' }, ['file'],
      (info: DropInfo) => { if (sideOf(info) === 'staged') unstageFile(info.sourceId); },
      fromSide('staged'),
    );
    onCleanup(() => { cleanStaged(); cleanUnstaged(); });
  });

  // Context menu dismissal: any outside click, Escape, or scroll closes it.
  createEffect(() => {
    if (!menu() && !folderMenu()) return;
    const close = () => { setMenu(null); setFolderMenu(null); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    onCleanup(() => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
    });
  });

  // Counts come from the combined HEAD→workdir diff: misleading when a file is split across both lists.
  const isPartial = (path: string) =>
    snap().staged.some(e => e.path === path) && snap().unstaged.some(e => e.path === path);

  const sameEntry = (a: WorkdirEntry, b: WorkdirEntry) =>
    a.path === b.path && a.side === b.side && a.status === b.status && a.lfs === b.lfs
    && a.mode?.old === b.mode?.old && a.mode?.new === b.mode?.new;

  const isAccepting = () => !!dragging() && dragSource()?.kind === 'file';
  const isSelected = (e: WorkdirEntry) =>
    selectedCommitSha() === WIP_SHA && selectedFilePath() === e.path && selectedFileSide() === e.side;

  // ── Folder actions (tree view) ──
  async function folderAction(action: string, side: WorkdirEntry['side'], folder: TreeFolder<WorkdirEntry>) {
    const id = props.repoId;
    if (!id) return;
    const files = folderFiles(folder);
    const paths = files.map(f => f.path);
    const n = `${paths.length} file${paths.length === 1 ? '' : 's'}`;
    if (action === 'stage') {
      await run(() => invoke('cmd_stage_files', { repoId: id, paths }), `Failed to stage ${folder.path}`);
    } else if (action === 'unstage') {
      await run(() => invoke('cmd_unstage_files', { repoId: id, paths }), `Failed to unstage ${folder.path}`);
    } else if (action === 'discard') {
      const includeStaged = side === 'staged';
      const untracked = files.filter(f => f.status === 'Untracked').length;
      const undo = discardUndoNote(await discardCoverage(id, paths), paths.length);
      const ok = await confirmDestructive({
        title: `Discard ${folder.path}/?`,
        message: includeStaged
          ? `The ${n} go back to their last committed state (staged and unstaged changes lost; new files deleted). ${undo}`
          : `Unstaged changes to ${n} are lost${untracked ? `, and ${untracked} untracked file${untracked === 1 ? ' is' : 's are'} deleted` : ''}. ${undo}`,
        confirmLabel: 'Discard',
      });
      if (!ok) return;
      await run(async () => reportUndoCoverage(await invoke<UndoCoverage>('cmd_discard_files', { repoId: id, paths, includeStaged })), `Failed to discard ${folder.path}`);
    } else if (action === 'stash') {
      await stashPaths(id, paths);
    } else if (action === 'ignore' || action === 'ignore-untrack') {
      await ignorePath(id, folder.path, 'dir', { untrack: action === 'ignore-untrack' });
    }
  }

  const FOLDER_LABELS: Record<string, string> = {
    stage: 'Stage folder', unstage: 'Unstage folder', discard: 'Discard folder…', stash: 'Stash folder…',
    ignore: 'Ignore folder', 'ignore-untrack': 'Ignore folder and stop tracking…',
  };

  /**
   * One section's entries as a path list or a folder tree, filtered and sorted. The tree is
   * rebuilt only when the files, filter or sort change (not on folding), unchanged rows keep
   * their DOM, and a long list shows its first ROW_LIMIT rows until "Show all".
   */
  const renderEntries = (
    list: () => WorkdirEntry[],
    side: WorkdirEntry['side'],
    extraFor: (e: WorkdirEntry) => Pick<FileRowProps, 'onToggle' | 'onDiscard' | 'pick'> & { onSelect?: () => void },
  ) => {
    const [showAll, setShowAll] = createSignal(false);
    let previous = new Map<string, TreeRow<WorkdirEntry>>();
    const tree = createMemo(() => (listPrefs().mode === 'tree' ? buildFileTree(filterFiles(list(), filter()), listPrefs().sort) : null));
    const rows = createMemo(() => {
      const t = tree();
      const prefix = `${side}:`;
      const fresh: TreeRow<WorkdirEntry>[] = t
        ? flattenTree(t, new Set([...collapsed()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length))))
        : shown(list()).map(item => ({ kind: 'file' as const, item, depth: -1 }));
      const r = reuseRows(previous, fresh, sameEntry);
      previous = r.byKey;
      return r.rows;
    });
    const visible = createMemo(() => (showAll() ? rows() : rows().slice(0, ROW_LIMIT)));
    return (
      <>
      <For each={visible()}>
        {(row) => row.kind === 'folder'
          ? (
            <FolderRow
              folder={row.folder}
              depth={row.depth}
              collapsed={row.collapsed}
              disabled={busy()}
              onToggle={(c) => toggleFolder(side, row.folder.path, c)}
              onMenu={(x, y) => { setMenu(null); setFolderMenu({ x, y, side, folder: row.folder }); }}
              action={side === 'unstaged'
                ? { label: '+', title: `Stage ${row.folder.path}/`, run: () => void folderAction('stage', side, row.folder) }
                : side === 'staged'
                  ? { label: '−', title: `Unstage ${row.folder.path}/`, run: () => void folderAction('unstage', side, row.folder) }
                  : undefined}
            />
          )
          : renderRow(row.item, extraFor(row.item), row.depth < 0 ? undefined : row.depth + 1)}
      </For>
      <Show when={!showAll() && rows().length > ROW_LIMIT}>
        <button class="staging-action-btn wt-show-all" onClick={() => setShowAll(true)}>
          Show all {rows().length} rows ({rows().length - ROW_LIMIT} more)
        </button>
      </Show>
      </>
    );
  };
  const countLabel = (list: WorkdirEntry[]) => (filter().trim() ? `${filterFiles(list, filter()).length}/${list.length}` : `${list.length}`);

  // Explicit attributes (not a spread) so Solid keeps selected/disabled/stat reactive.
  const renderRow = (e: WorkdirEntry, extra: Pick<FileRowProps, 'onToggle' | 'onDiscard' | 'pick'> & { onSelect?: () => void }, depth?: number) => (
    <FileRow
      entry={e}
      depth={depth}
      stat={isPartial(e.path) ? undefined : stats().get(e.path)}
      selected={isSelected(e)}
      disabled={busy()}
      onSelect={extra.onSelect ?? (() => selectWorkdirFile(e.path, e.side))}
      onContextMenu={(ev: MouseEvent) => { ev.preventDefault(); setMenu({ x: ev.clientX, y: ev.clientY, entry: e }); }}
      onMenuKey={(el: HTMLElement) => setMenu({ ...menuPointFor(el), entry: e, keyboard: true })}
      onToggle={extra.onToggle}
      onDiscard={extra.onDiscard}
      pick={extra.pick}
    />
  );

  return (
    <div class="staging-panel" classList={{ 'is-busy': busy() }}>
      <Show when={loadErr()}>
        <div class="wt-error" title={loadErr()!}>Could not read status: {loadErr()}</div>
      </Show>
      <AIWorkingBar staged={stagedCount()} changes={changesCount()} disabled={busy()} />

      <Show when={snap().filemodeWarning && props.repoId}>
        <div class="wt-filemode-banner" role="status">
          <span>Files show mode changes (+x / −x) because <code>core.fileMode</code> is on and Windows has no executable bit; they are usually not real changes.</span>
          <button class="staging-action-btn accent" disabled={busy()} onClick={() => void disableFileMode(props.repoId!)}>Set core.fileMode=false</button>
        </div>
      </Show>

      <Show when={props.repoId && (snap().staged.length + snap().unstaged.length + snap().conflicted.length > 0 || filter())}>
        <FileListBar prefs={listPrefs()} onPrefs={updatePrefs} filter={filter()} onFilter={setFilter} />
      </Show>

      <Show when={snap().conflicted.length > 0}>
        <div class="staging-section wt-conflicts">
          <div class="staging-section-header">
            <span class="staging-label wt-label-conflict">CONFLICTS</span>
            <span class="staging-count">{countLabel(snap().conflicted)}</span>
            <Show when={conflictSel().size === 0}>
              <button class="staging-action-btn" disabled={busy()} title="Select every conflicted file"
                onClick={() => setConflictSel(new Set(snap().conflicted.map(e => e.path)))}>Select all</button>
            </Show>
            <button class="staging-action-btn accent" onClick={() => openModal('conflicts')}>Resolve…</button>
          </div>
          <Show when={conflictSel().size > 0}>
            <div class="wt-bulk-row">
              <span class="wt-bulk-label">{conflictSel().size} selected</span>
              <button class="staging-action-btn wt-bulk-danger" disabled={busy()} onClick={() => void bulkConflicts('ours')} title={`Replace the selected files with ${sideVersion('ours')} version`}>Take current</button>
              <button class="staging-action-btn wt-bulk-danger" disabled={busy()} onClick={() => void bulkConflicts('theirs')} title={`Replace the selected files with ${sideVersion('theirs')} version`}>Take incoming</button>
              <button class="staging-action-btn" disabled={busy()} onClick={() => void bulkConflicts('resolved')} title="Stage the selected files as they are on disk">Mark resolved</button>
              <button class="staging-action-btn" onClick={() => setConflictSel(new Set<string>())}>Clear</button>
            </div>
          </Show>
          <div class="staging-body">
            {renderEntries(() => snap().conflicted, 'conflicted', (e) => ({
              onSelect: () => openModal('conflicts'),
              pick: { checked: conflictSel().has(e.path), toggle: () => toggleConflict(e.path) },
            }))}
          </div>
        </div>
      </Show>

      <div
        class="staging-section wt-staged"
        ref={el => stagedEl = el}
        classList={{ 'gitsu-drop-target-accept': isAccepting() }}
      >
        <div class="staging-section-header">
          <span class="staging-label">STAGED</span>
          <span class="staging-count">{countLabel(snap().staged)}</span>
          <Show when={stagedCount() > 0}>
            <button class="staging-action-btn" disabled={busy()} aria-label="Unstage all" onClick={unstageAll}><span class="lbl-full">Unstage all</span><span class="lbl-short" aria-hidden="true">Unstage</span></button>
          </Show>
        </div>
        <div class="staging-body" classList={{ empty: stagedCount() === 0 }}>
          <Show when={stagedCount() === 0}>
            <p class="staging-empty-hint">No staged files. Tick a file below or drag it here.</p>
          </Show>
          <Show when={filter() && snap().staged.length > 0 && filterFiles(snap().staged, filter()).length === 0}>
            <p class="staging-empty-hint">No files match “{filter()}”. <button class="staging-action-btn accent" onClick={() => setFilter('')}>Clear filter</button></p>
          </Show>
          {renderEntries(() => snap().staged, 'staged', (e) => ({ onToggle: () => unstageFile(e.path) }))}
        </div>
      </div>

      <div
        class="staging-section staging-changes"
        ref={el => unstagedEl = el}
        classList={{ 'gitsu-drop-target-accept': isAccepting() }}
      >
        <div class="staging-section-header">
          <span class="staging-label">UNSTAGED</span>
          <span class="staging-count">{countLabel(snap().unstaged)}</span>
          <Show when={snap().unstaged.some(e => e.status !== 'Untracked')}>
            <button class="staging-action-btn wt-danger" disabled={busy()} aria-label="Discard all" onClick={discardAll} title="Discard all unstaged changes to tracked files"><span class="lbl-full">Discard all</span><span class="lbl-short" aria-hidden="true">Discard</span></button>
          </Show>
          <button class="staging-action-btn" disabled={busy() || !props.repoId} title="Create a new file" aria-label="New file"
            onClick={() => { if (props.repoId) void newFile(props.repoId); }}>+ File</button>
          <Show when={changesCount() > 0}>
            <button class="staging-action-btn accent" disabled={busy()} aria-label="Stage all" onClick={stageAll}><span class="lbl-full">Stage all</span><span class="lbl-short" aria-hidden="true">Stage</span></button>
          </Show>
        </div>
        <div class="staging-body">
          <Show when={changesCount() === 0 && stagedCount() === 0 && !loadErr()}>
            <p class="staging-empty-hint">Working tree clean.</p>
          </Show>
          <Show when={filter() && snap().unstaged.length > 0 && filterFiles(snap().unstaged, filter()).length === 0}>
            <p class="staging-empty-hint">No files match “{filter()}”. <button class="staging-action-btn accent" onClick={() => setFilter('')}>Clear filter</button></p>
          </Show>
          {renderEntries(() => snap().unstaged, 'unstaged', (e) => ({
            onToggle: () => stageFile(e.path),
            onDiscard: () => discardFile(e),
          }))}
        </div>
      </div>

      <Composer repoId={props.repoId} stagedCount={stagedCount()} changesCount={changesCount()} conflictedCount={snap().conflicted.length} />

      <Show when={folderMenu()} keyed>
        {(fm) => (
          <ActionMenu
            x={fm.x}
            y={fm.y}
            onClose={() => setFolderMenu(null)}
            items={[
              ...folderActions(fm.side, folderFiles(fm.folder)).map((a): MenuItem => ({
                label: FOLDER_LABELS[a] ?? a,
                danger: a === 'discard' || a === 'ignore-untrack',
                run: () => void folderAction(a, fm.side, fm.folder),
              })),
              '-',
              { label: 'Open terminal here', run: () => { if (props.repoId) void openTerminal(props.repoId, fm.folder.path); } },
              { label: 'Reveal in file manager', run: () => { if (props.repoId) void revealInFileManager(props.repoId, fm.folder.path); } },
            ]}
          />
        )}
      </Show>

      {/* Keyed: the item handlers run after onClose() has cleared the menu. */}
      <Show when={menu()} keyed>
        {(m) => (
          <FileContextMenu
            state={m}
            onClose={() => setMenu(null)}
            onOpen={() => selectWorkdirFile(m.entry.path, m.entry.side)}
            onStage={() => stageFile(m.entry.path)}
            onUnstage={() => unstageFile(m.entry.path)}
            onDiscard={() => discardFile(m.entry)}
            onResolve={() => openModal('conflicts')}
            onTrackLfs={trackLfs}
            onHistory={() => { if (props.repoId) void openFileView(props.repoId, m.entry.path, 'history'); }}
            onBlame={() => { if (props.repoId) void openFileView(props.repoId, m.entry.path, 'blame'); }}
            onEdit={() => { if (props.repoId) void openFileView(props.repoId, m.entry.path, 'file', { edit: true }); }}
            onCopyAbsolute={() => { if (props.repoId) copyFilePath(props.repoId, m.entry.path, true); }}
            extra={props.repoId
              ? fileMenuItems(props.repoId, m.entry, m.entry.side === 'staged' && resolved().has(m.entry.path)
                ? ['-', { label: 'Mark as conflicted again', run: () => void unresolve(m.entry.path) }]
                : [])
              : []}
          />
        )}
      </Show>
    </div>
  );
}

// ── File row ─────────────────────────────────────────────────────────────────

interface FileRowProps {
  entry:          WorkdirEntry;
  stat?:          FileDiff;
  selected:       boolean;
  disabled:       boolean;
  onSelect:       () => void;
  onContextMenu:  (e: MouseEvent) => void;
  onMenuKey:      (row: HTMLElement) => void;
  onToggle?:      () => void;
  onDiscard?:     () => void;
  /** Selection checkbox (conflicted files) instead of the stage / unstage one. */
  pick?:          { checked: boolean; toggle: () => void };
  /** Tree view: indentation level; the folder is shown by the tree, so only the name is. */
  depth?:         number;
}

function FileRow(props: FileRowProps) {
  const dnd = useDraggable(() => ({ kind: 'file', id: props.entry.path, payload: props.entry, label: props.entry.path }));
  const parts = () => splitPath(props.entry.path);
  const isStaged = () => props.entry.side === 'staged';
  const name = () => props.entry.path;

  // Arrow keys move between rows of the same list, keeping focus on the same kind of control.
  const onKeyDown = (e: KeyboardEvent) => {
    const row = e.currentTarget as HTMLElement;
    if (isContextMenuKey(e)) { e.preventDefault(); props.onMenuKey(row); return; }
    if (e.key === 'Enter' && !(e.target as HTMLElement).closest('button')) { e.preventDefault(); props.onSelect(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const sibling = (e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling) as HTMLElement | null;
    if (!sibling?.classList.contains('wt-row')) return;
    e.preventDefault();
    const target = sibling.querySelector<HTMLElement>('.file-row-check') ?? sibling;
    target.focus();
  };

  return (
    <div
      class="file-row wt-row"
      classList={{ selected: props.selected }}
      tabIndex={props.onToggle || props.pick ? -1 : 0}
      aria-label={`${name()}, ${statusTitle(props.entry.status)}`}
      onMouseDown={dnd.onMouseDown}
      onClick={() => props.onSelect()}
      onKeyDown={onKeyDown}
      onContextMenu={props.onContextMenu}
      title={`${props.entry.path} — ${statusTitle(props.entry.status)}`}
      data-path={props.entry.path}
      data-side={props.entry.side}
      style={props.depth ? { 'padding-left': treeIndent(props.depth) } : undefined}
    >
      <Show when={props.pick}>
        {(pk) => (
          <input
            type="checkbox"
            class="file-row-check"
            checked={pk().checked}
            disabled={props.disabled}
            title="Select for Take current / Take incoming / Mark resolved"
            aria-label={`Select ${name()}`}
            onMouseDown={e => e.stopPropagation()}
            onClick={e => e.stopPropagation()}
            onChange={e => { e.currentTarget.checked = pk().checked; pk().toggle(); }}
          />
        )}
      </Show>
      <Show when={props.onToggle} fallback={<Show when={!props.pick}><span class="wt-check-spacer" /></Show>}>
        <input
          type="checkbox"
          class="file-row-check"
          checked={isStaged()}
          disabled={props.disabled}
          title={isStaged() ? 'Unstage file' : 'Stage file'}
          aria-label={`${isStaged() ? 'Unstage' : 'Stage'} ${name()}`}
          onMouseDown={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
          onChange={e => { e.currentTarget.checked = isStaged(); props.onToggle?.(); }}
        />
      </Show>
      <span class={`file-status-badge wt-stat-${statusClass(props.entry.status)}`}>{statusCode(props.entry.status)}</span>
      <span class="file-path">
        <span class="wt-name">{parts().name}</span>
        <Show when={parts().dir && !props.depth}><span class="wt-dir"> {parts().dir}</span></Show>
      </span>
      <Show when={props.entry.lfs}><span class="lfs-badge" title="Stored with Git LFS">LFS</span></Show>
      <Show when={props.entry.mode}>{(m) => <span class="mode-badge" title={modeTitle(m())}>{modeBadge(m())}</span>}</Show>
      <Show when={props.stat && (props.stat.additions > 0 || props.stat.deletions > 0)}>
        <span class="wt-lines">
          <Show when={props.stat!.additions > 0}><span class="add">+{props.stat!.additions}</span></Show>
          <Show when={props.stat!.deletions > 0}><span class="rem">−{props.stat!.deletions}</span></Show>
        </span>
      </Show>
      <span class="wt-row-actions" onMouseDown={e => e.stopPropagation()}>
        <Show when={props.onToggle}>
          <button
            class="wt-icon-btn"
            title={isStaged() ? 'Unstage file' : 'Stage file'}
            aria-hidden="true"
            tabIndex={-1}
            disabled={props.disabled}
            onClick={e => { e.stopPropagation(); props.onToggle?.(); }}
          >{isStaged() ? '−' : '+'}</button>
        </Show>
        <Show when={props.onDiscard}>
          <button
            class="wt-icon-btn wt-danger"
            title="Discard changes"
            aria-label={`Discard changes to ${name()}`}
            disabled={props.disabled}
            onClick={e => { e.stopPropagation(); props.onDiscard?.(); }}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M3 4.5h6M5 2.5h2M4 4.5l.4 5h3.2l.4-5" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
        </Show>
      </span>
    </div>
  );
}

// ── Context menu ─────────────────────────────────────────────────────────────

interface FileContextMenuProps {
  state:     MenuState;
  onClose:   () => void;
  onOpen:    () => void;
  onStage:   () => void;
  onUnstage: () => void;
  onDiscard: () => void;
  onResolve: () => void;
  onTrackLfs: (target: LfsTrackTarget) => void;
  onHistory: () => void;
  onBlame:   () => void;
  onEdit:    () => void;
  onCopyAbsolute: () => void;
  extra:     FileMenuItem[];
}

function FileContextMenu(props: FileContextMenuProps) {
  const e = () => props.state.entry;
  // Read the handler before closing: props are not safe to read once the menu is gone.
  const pick = (fn: () => void) => () => { props.onClose(); fn(); };
  const path = props.state.entry.path;
  const copyPath = () => navigator.clipboard.writeText(path).catch(err => toastError(err, 'Copy failed'));
  let menuEl!: HTMLDivElement;
  const opener = document.activeElement as HTMLElement | null;
  // A mouse-opened menu keeps focus on the container: a ring on the first item would look like a selection.
  onMount(() => { fitMenu(menuEl, props.state.x, props.state.y); if (props.state.keyboard) focusFirstMenuItem(menuEl); else menuEl.focus({ preventScroll: true }); });
  onCleanup(() => { if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body || menuEl.contains(document.activeElement))) opener.focus({ preventScroll: true }); });

  return (
    <div
      ref={menuEl}
      role="menu"
      class="wt-menu"
      tabindex="-1"
      onKeyDown={ev => { if (ev.key === 'Tab') { ev.preventDefault(); props.onClose(); } else handleMenuKey(ev, menuEl); }}
      style={{ left: `${props.state.x}px`, top: `${props.state.y}px` }}
      onMouseDown={ev => ev.stopPropagation()}
      onContextMenu={ev => ev.preventDefault()}
    >
      <Show when={e().side !== 'conflicted'}>
        <button role="menuitem" class="wt-menu-item" onClick={pick(props.onOpen)}>Show diff</button>
      </Show>
      <Show when={e().side === 'unstaged'}>
        <button role="menuitem" class="wt-menu-item" onClick={pick(props.onStage)}>Stage file</button>
      </Show>
      <Show when={e().side === 'staged'}>
        <button role="menuitem" class="wt-menu-item" onClick={pick(props.onUnstage)}>Unstage file</button>
        <button role="menuitem" class="wt-menu-item wt-danger" onClick={pick(props.onDiscard)}>Discard all changes…</button>
      </Show>
      <Show when={e().side === 'conflicted'}>
        <button role="menuitem" class="wt-menu-item" onClick={pick(props.onResolve)}>Resolve conflicts…</button>
      </Show>
      <Show when={e().side === 'unstaged'}>
        <button role="menuitem" class="wt-menu-item wt-danger" onClick={pick(props.onDiscard)}>
          {e().status === 'Untracked' ? 'Delete permanently…' : 'Discard changes…'}
        </button>
      </Show>
      <Show when={e().side !== 'conflicted' && !e().lfs}>
        <div class="wt-menu-sep" />
        <For each={lfsTrackTargets(path)}>
          {(t) => (
            <button role="menuitem" class="wt-menu-item" onClick={pick(() => props.onTrackLfs(t))}>
              Track with LFS: {t.label}
            </button>
          )}
        </For>
      </Show>
      <div class="wt-menu-sep" />
      <Show when={e().status !== 'Untracked' && e().status !== 'Added'}>
        <button role="menuitem" class="wt-menu-item" onClick={pick(props.onHistory)}>File history</button>
      </Show>
      <Show when={e().status !== 'Deleted'}>
        <button role="menuitem" class="wt-menu-item" onClick={pick(props.onBlame)}>Blame</button>
        <Show when={e().side !== 'conflicted'}>
          <button role="menuitem" class="wt-menu-item" onClick={pick(props.onEdit)}>Edit file</button>
        </Show>
      </Show>
      <For each={props.extra}>
        {(item) => item === '-'
          ? <div class="wt-menu-sep" />
          : 'heading' in item
          ? <div class="wt-menu-heading" role="presentation">{item.heading}</div>
          : <button role="menuitem" class="wt-menu-item" classList={{ 'wt-danger': !!item.danger }} aria-label={item.aria} onClick={pick(item.run)}>{item.label}</button>}
      </For>
      <div class="wt-menu-sep" />
      <button role="menuitem" class="wt-menu-item" onClick={pick(copyPath)}>Copy relative path</button>
      <button role="menuitem" class="wt-menu-item" onClick={pick(props.onCopyAbsolute)}>Copy absolute path</button>
    </div>
  );
}
