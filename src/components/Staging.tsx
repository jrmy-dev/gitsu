import { createSignal, createEffect, createMemo, createResource, For, Show, onCleanup, type JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { registerDropTarget, useDraggable } from '../dnd';
import type { DropInfo } from '../dnd';
import type { DragSource } from '../stores/dragStore';
import { dragging, dragSource } from '../stores/dragStore';
import {
  notifyRepoChanged, openRepos, repoVersion, selectedCommitSha, selectedFilePath,
} from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import {
  fetchWorkdirStatus, fetchWorkdirDiff, selectWorkdirFile, selectedFileSide, WIP_SHA,
} from '../stores/workdirStore';
import type { WorkdirEntry, WorkdirSnapshot } from '../stores/workdirStore';
import type { FileDiff } from '../utils/diffParser';
import { splitPath } from '../utils/diffParser';
import { discardPrompt, discardUndoParts, statusCode, statusClass, statusTitle } from '../utils/fileStatus';
import { discardCoverage, reportUndoCoverage, type UndoCoverage } from '../utils/discardUndo';
import { toastError, errorMessage } from '../utils/errorHandler';
import { useConfirm } from './ConfirmDialog';
import { Composer } from './Composer';
import { exclusive } from '../gitActions';
import { isContextMenuKey, menuPointFor } from '../utils/a11y';
import { MenuItem as MenuRow, MenuSection, MenuSep, MenuShell, SubmenuItem } from './graph/GraphMenu';
import { lfsTrackTargets, type LfsTrackTarget } from '../utils/lfs';
import { showToast } from './Toast';
import { LoadError } from './LoadError';
import { Icon } from '../icons';
import { AIWorkingBar } from './ai/AIWorkingBar';
import { openFileView } from '../stores/fileViewStore';
import { confirmDestructive } from '../utils/destructive';
import { toOpState } from './RepoStateBanner';
import { copyFilePath, folderOf, openDiffTool, openInEditor, openMergeTool, openTerminal, revealInFileManager } from '../externalTools';
import { stashPaths } from '../stashActions';
import { activeOperationLabel, stashBlockedReason } from '../stores/operationState';
import { FileListBar, FolderRow } from './FileListParts';
import {
  buildFileTree, filterFiles, flattenTree, folderActions, folderFiles, loadFileListPrefs, reuseRows, ROW_LIMIT, saveFileListPrefs, sortFiles, treeIndent,
  type FileListPrefs, type TreeFolder, type TreeRow,
} from '../utils/fileTree';
import {
  deletePath, disableFileMode, ignoreChoices, ignorePath, modeBadge, modeTitle, newFile, renamePath, stageModeChange,
} from '../workfileActions';

interface StagingProps { repoId: string | null }

const EMPTY: WorkdirSnapshot = { staged: [], unstaged: [], conflicted: [] };

interface MenuState { x: number; y: number; entry: WorkdirEntry }
interface FolderMenuState { x: number; y: number; side: WorkdirEntry['side']; folder: TreeFolder<WorkdirEntry> }

/** A context menu entry; `'-'` is a separator. */
export type MenuItem = '-' | { label: string; run: () => void; danger?: boolean; /** Full name for screen readers when the label leans on a group heading. */ aria?: string; /** Why the row is unavailable; the row stays listed, disabled. */ reason?: string | null };
/** The file menu also carries short group headings, and submenus (LFS, Ignore) that keep it short enough for 1024x640. */
type FileMenuItem = MenuItem | { heading: string } | { submenu: string; items: (MenuItem | { heading: string })[] };

/** Why a filtered bulk action is unavailable: the filter hides every file it would act on. */
export const NO_FILE_SHOWN = 'No file shown by the filter';

/** Label of a header bulk action: on the whole list, or on the `shown` files a filter leaves. */
export function bulkLabel(verb: 'Stage' | 'Unstage' | 'Discard', shown: number | null): string {
  if (shown === null) return verb === 'Discard' ? 'Discard all' : `${verb} all`;
  // "Stage 0 shown" read as a count to act on; the unavailable button names the act and its title says why.
  if (shown === 0) return verb === 'Discard' ? 'Discard shown…' : `${verb} shown`;
  return `${verb} ${shown} shown${verb === 'Discard' ? '…' : ''}`;
}

/**
 * The selection checkbox of a conflicted row. `checked` is a getter: the row is rendered once, so a
 * plain value would freeze the box at the selection it was created with.
 */
export function conflictPick(selected: () => ReadonlySet<string>, path: string, toggle: () => void): { checked: boolean; toggle: () => void } {
  return { get checked() { return selected().has(path); }, toggle };
}

/** File actions beyond staging: tools, mode change, stash, rename, LFS and ignore rules (the danger group is added last by the menu). */
function fileMenuItems(repoId: string, e: WorkdirEntry, extra: MenuItem[] = [], onTrackLfs?: (t: LfsTrackTarget) => void): FileMenuItem[] {
  const items: FileMenuItem[] = [...extra];
  const onDisk = e.status !== 'Deleted';
  items.push('-');
  if (onDisk) items.push({ label: 'Open in external editor', run: () => void openInEditor(repoId, e.path) });
  if (e.side === 'conflicted') items.push({ label: 'External merge tool…', run: () => void openMergeTool(repoId, e.path) });
  else if (e.status !== 'Untracked') {
    items.push({ label: 'Open in external diff tool', run: () => void openDiffTool(repoId, { path: e.path, side: e.side === 'staged' ? 'staged' : 'unstaged' }) });
  }
  if (onDisk) items.push({ label: 'Reveal in file manager', run: () => void revealInFileManager(repoId, e.path) });
  items.push({ label: 'Open terminal here', run: () => void openTerminal(repoId, folderOf(e.path)) });
  if (e.mode && e.side !== 'conflicted') {
    const staged = e.side === 'staged';
    items.push('-', { label: staged ? 'Unstage mode change' : 'Stage mode change', run: () => void stageModeChange(repoId, e.path, staged) });
  }
  if (e.side === 'conflicted') return items;
  const tracked = e.status !== 'Untracked' && !(e.side === 'staged' && e.status === 'Added');
  items.push('-', { label: 'Stash this file…', run: () => void stashPaths(repoId, [e.path]), reason: stashBlockedReason() });
  if (e.status !== 'Deleted') items.push({ label: 'Rename or move…', run: () => void renamePath(repoId, e.path) });
  items.push('-');
  // The submenu names the product once; its rows are the targets.
  if (onTrackLfs && !e.lfs) {
    items.push({ submenu: 'Track with Git LFS', items: lfsTrackTargets(e.path).map(t => ({ label: t.label, aria: `Track with Git LFS: ${t.label}`, run: () => onTrackLfs(t) })) });
  }
  const ignore: (MenuItem | { heading: string })[] = ignoreChoices(e.path).map(c => ({ label: c.label, aria: `Ignore ${c.label}`, run: () => void ignorePath(repoId, e.path, c.target) }));
  // Before the heading below, which would otherwise claim it.
  ignore.push({ label: 'On this machine only (.git/info/exclude)', run: () => void ignorePath(repoId, e.path, 'file', { localOnly: true }) });
  if (tracked) {
    ignore.push({ heading: 'Ignore and stop tracking' });
    for (const c of ignoreChoices(e.path)) {
      // Not red: the file stays on disk, and the confirm says so.
      ignore.push({ label: `${c.label}…`, aria: `Ignore and stop tracking ${c.label}`, run: () => void ignorePath(repoId, e.path, c.target, { untrack: true }) });
    }
  }
  items.push({ submenu: 'Ignore', items: ignore });
  return items;
}

export function Staging(props: StagingProps) {
  const { confirm } = useConfirm();
  const [snap,    setSnap]    = createSignal<WorkdirSnapshot>(EMPTY);
  const [stats,   setStats]   = createSignal<Map<string, FileDiff>>(new Map());
  const [loadErr, setLoadErr] = createSignal<string | null>(null);
  // False until the first status of this repository arrives: an empty snapshot then means "not read yet", not "clean".
  const [loaded,  setLoaded]  = createSignal(false);
  const [busy,    setBusy]    = createSignal(false);
  const [menu,    setMenu]    = createSignal<MenuState | null>(null);
  const [folderMenu, setFolderMenu] = createSignal<FolderMenuState | null>(null);
  // File list views: persisted list / tree and sort; filter and folded folders for the session.
  const [listPrefs, setListPrefs] = createSignal<FileListPrefs>(loadFileListPrefs('staging'));
  const [filter, setFilter] = createSignal('');
  const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set());
  const updatePrefs = (p: FileListPrefs) => { setListPrefs(p); saveFileListPrefs('staging', p); };
  const shown = (list: WorkdirEntry[]) => sortFiles(filterFiles(list, filter()), listPrefs().sort);
  // With a filter, bulk actions act on the files the lists show, never on hidden ones.
  const filtering = () => !!filter().trim();
  const visibleStaged = () => filterFiles(snap().staged, filter());
  const visibleUnstaged = () => filterFiles(snap().unstaged, filter());
  const toggleFolder = (side: string, path: string, collapse?: boolean) => {
    const key = `${side}:${path}`;
    const next = new Set(collapsed());
    const fold = collapse ?? !next.has(key);
    if (fold) next.add(key); else next.delete(key);
    setCollapsed(next);
  };
  // Signals: during conflicts the sections mount and unmount, and their drop targets follow.
  const [stagedEl, setStagedEl] = createSignal<HTMLDivElement>();
  const [unstagedEl, setUnstagedEl] = createSignal<HTMLDivElement>();

  let shownRepo: string | null = null;
  createEffect(() => {
    const id = props.repoId;
    const version = repoVersion();
    // Clear on repo switch (but not on refreshes, to avoid flicker).
    if (id !== shownRepo) { shownRepo = id; setSnap(EMPTY); setStats(new Map()); setLoadErr(null); setLoaded(false); }
    if (!id) return;
    fetchWorkdirStatus(id, version).then(
      s => {
        if (props.repoId !== id || repoVersion() !== version) return;
        setSnap(s); setLoadErr(null); setLoaded(true);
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
    ? (action === 'ours' ? 'the upstream (the branch being rebased onto)' : "your commit's")
    : (action === 'ours' ? "the current branch's" : 'the incoming');
  async function bulkConflicts(action: 'ours' | 'theirs' | 'resolved') {
    const paths = [...conflictSel()];
    if (!paths.length) return;
    const n = `${paths.length} file${paths.length > 1 ? 's' : ''}`;
    if (action !== 'resolved') {
      const ok = await confirmDestructive({
        title: `Take the ${action === 'ours' ? 'current' : 'incoming'} version for ${n}?`,
        message: paths.length === 1
          ? `The file is replaced by ${sideVersion(action)} version and staged; edits made to it are lost.`
          : `Each file is replaced by ${sideVersion(action)} version and staged; edits made to the conflicted files are lost.`,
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
  const aheadCount   = () => openRepos().find(r => r.id === props.repoId)?.ahead ?? 0;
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
  const stageAll    = () => (filtering()
    ? run(() => invoke('cmd_stage_files', { repoId: props.repoId, paths: visibleUnstaged().map(e => e.path) }), 'Failed to stage the shown files')
    : run(() => invoke('cmd_stage_all',   { repoId: props.repoId }), 'Failed to stage all'));
  const unstageAll  = () => (filtering()
    ? run(() => invoke('cmd_unstage_files', { repoId: props.repoId, paths: visibleStaged().map(e => e.path) }), 'Failed to unstage the shown files')
    : run(() => invoke('cmd_unstage_all', { repoId: props.repoId }), 'Failed to unstage all'));
  const trackLfs    = (t: LfsTrackTarget) => run(async () => {
    await invoke('cmd_lfs_track', { repoId: props.repoId, pattern: t.pattern, literal: t.literal });
    showToast(`Tracking ${t.pattern} with Git LFS`, 'success', 'Staged from now on as LFS pointers.');
  }, 'Track with Git LFS failed');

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

  const discardable = () => (filtering() ? visibleUnstaged() : snap().unstaged).filter(e => e.status !== 'Untracked');
  async function discardAll() {
    const tracked = discardable();
    if (!tracked.length) return;
    const trackedPaths = tracked.map(e => e.path);
    const uncovered = await discardCoverage(props.repoId, trackedPaths);
    // The paths Undo cannot restore go in the mono detail; the Undo note is a paragraph of its own.
    const undo = discardUndoParts(uncovered, tracked.length, true, false);
    const ok = await confirm({
      title: filtering() ? 'Discard the unstaged changes of the shown files?' : 'Discard all unstaged changes?',
      message: [`Unstaged changes to ${tracked.length} tracked file${tracked.length > 1 ? 's' : ''} are lost. Untracked files are kept.`, undo.lead].filter(Boolean).join('\n'),
      detail: undo.detail,
      note: undo.note,
      confirmLabel: filtering() ? `Discard ${tracked.length} shown` : 'Discard all',
      dangerConfirm: true,
    });
    if (!ok) return;
    await run(
      async () => reportUndoCoverage(await invoke<UndoCoverage>('cmd_discard_files', { repoId: props.repoId, paths: trackedPaths, includeStaged: false })),
      'Failed to discard changes',
    );
  }

  createEffect(() => {
    const staged = stagedEl();
    const unstaged = unstagedEl();
    const sideOf = (info: DropInfo) => (info.sourcePayload as WorkdirEntry | undefined)?.side;
    const fromSide = (side: string) => (src: DragSource) => (src.payload as WorkdirEntry | undefined)?.side === side;
    const cleanStaged = staged && registerDropTarget(
      staged, { kind: 'stage', id: 'staged-panel' }, ['file'],
      (info: DropInfo) => { if (sideOf(info) === 'unstaged') stageFile(info.sourceId); },
      fromSide('unstaged'),
    );
    const cleanUnstaged = unstaged && registerDropTarget(
      unstaged, { kind: 'unstage', id: 'unstaged-panel' }, ['file'],
      (info: DropInfo) => { if (sideOf(info) === 'staged') unstageFile(info.sourceId); },
      fromSide('staged'),
    );
    onCleanup(() => { cleanStaged?.(); cleanUnstaged?.(); });
  });

  // Escape and outside clicks are handled by MenuShell; a window switch closes the menus too, as before.
  createEffect(() => {
    if (!menu() && !folderMenu()) return;
    const close = () => { setMenu(null); setFolderMenu(null); };
    window.addEventListener('blur', close);
    onCleanup(() => window.removeEventListener('blur', close));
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
      const undo = discardUndoParts(await discardCoverage(id, paths), paths.length, true);
      const ok = await confirmDestructive({
        title: `Discard ${folder.path}/?`,
        message: [includeStaged
          ? `The ${n} go back to their last committed state (staged and unstaged changes lost; new files deleted).`
          : `Unstaged changes to ${n} are lost${untracked ? `, and ${untracked} untracked file${untracked === 1 ? ' is' : 's are'} deleted` : ''}.`, undo.lead].filter(Boolean).join('\n'),
        detail: undo.detail,
        note: undo.note,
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

  const SIDE_LABELS: Record<WorkdirEntry['side'], string> = { staged: 'Staged files', unstaged: 'Unstaged files', conflicted: 'Conflicted files' };

  const FOLDER_LABELS: Record<string, string> = {
    stage: 'Stage folder', unstage: 'Unstage folder', discard: 'Discard folder…', stash: 'Stash folder…',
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
      {/* List semantics, not listbox/option: rows hold their own checkbox and buttons. */}
      <div class="staging-rows" role={tree() ? 'tree' : 'list'} aria-label={SIDE_LABELS[side]}>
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
      </div>
      <Show when={!showAll() && rows().length > ROW_LIMIT}>
        <button class="staging-action-btn wt-show-all" onClick={() => setShowAll(true)}>
          Show all {rows().length} rows ({rows().length - ROW_LIMIT} more)
        </button>
      </Show>
      </>
    );
  };
  const countLabel = (list: WorkdirEntry[]) => (filter().trim() ? `${filterFiles(list, filter()).length}/${list.length}` : `${list.length}`);
  // A clean tree gets one centred line instead of two boxed zeros.
  const clean = () => loaded() && !loadErr() && changesCount() === 0 && stagedCount() === 0 && snap().conflicted.length === 0;
  // Until the first status arrives (or when it failed) the sections would only show empty headers.
  const loading = () => !loaded() && !loadErr() && !!props.repoId;
  const failed = () => !!loadErr() && !loaded();
  const conflicts = () => snap().conflicted.length > 0;
  // During conflicts an empty Staged / Unstaged section has nothing to offer: it is left out.
  const showStaged = () => !loading() && !failed() && (!conflicts() || stagedCount() > 0);
  // A merge (or cherry-pick, revert) waiting for its commit with everything staged: an empty Unstaged header is noise too.
  const concludingAllStaged = () => ['merging', 'cherry-picking', 'reverting'].includes(activeOperationLabel() ?? '')
    && changesCount() === 0 && stagedCount() > 0 && !filter().trim();
  const showUnstaged = () => !loading() && !failed() && (!conflicts() || changesCount() > 0) && !concludingAllStaged();
  // One "no match" line for the whole list, not one per section.
  const noMatch = () => {
    if (!filter().trim()) return false;
    const all = [snap().conflicted, snap().staged, snap().unstaged];
    return all.some(l => l.length > 0) && all.every(l => filterFiles(l, filter()).length === 0);
  };

  /** A header bulk action; with a filter it names and acts on the shown files, and explains itself when none is shown. */
  const bulkButton = (verb: 'Stage' | 'Unstage' | 'Discard', shownCount: () => number, action: () => void, cls: string, title?: string): JSX.Element => {
    const label = () => bulkLabel(verb, filtering() ? shownCount() : null);
    const none = () => filtering() && shownCount() === 0;
    return (
      <button class={`staging-action-btn ${cls}`} disabled={busy()} aria-disabled={none() ? 'true' : undefined} aria-label={label()}
        title={none() ? NO_FILE_SHOWN : filtering() ? undefined : title} onClick={() => { if (!none()) action(); }}>
        <span class="lbl-full">{label()}</span><span class="lbl-short" aria-hidden="true">{verb}</span>
      </button>
    );
  };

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
      onMenuKey={(el: HTMLElement) => setMenu({ ...menuPointFor(el), entry: e })}
      onToggle={extra.onToggle}
      onDiscard={extra.onDiscard}
      pick={extra.pick}
    />
  );

  return (
    <div class="staging-panel" classList={{ 'is-busy': busy(), 'status-failed': !!loadErr() && !loaded(), 'is-clean': clean() }}>
      {/* A first read that failed has nothing else to show: the error takes the centre; a failed refresh sits above the lists. */}
      <Show when={loadErr()}>
        <div classList={{ 'wt-clean': failed(), 'is-error': failed() }}>
          <LoadError title="Could not read the status" error={loadErr()} fallback="Could not read the status" onRetry={notifyRepoChanged} />
        </div>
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
      <Show when={noMatch()}>
        <p class="staging-empty-hint wt-no-match">No files match “{filter()}” <button class="staging-action-btn accent" onClick={() => setFilter('')}>Clear filter</button></p>
      </Show>

      <Show when={snap().conflicted.length > 0}>
        <div class="staging-section wt-conflicts">
          <div class="staging-section-header">
            <span class="staging-label wt-label-conflict">Conflicts</span>
            <span class="staging-count">{countLabel(snap().conflicted)}</span>
            {/* With a selection the header carries its count and the way out; Select all returns once it is cleared. "Resolve
                conflicts…" is not repeated here: the operation banner, shown whenever files conflict, carries it, and a row opens it. */}
            <Show when={conflictSel().size === 0} fallback={
              <>
                <span class="wt-sel-count">{conflictSel().size} selected</span>
                <button class="staging-action-btn wt-sel-clear" aria-label="Clear" title="Clear the selection" onClick={() => setConflictSel(new Set<string>())}>{Icon.cross(10)}</button>
              </>
            }>
              <button class="staging-action-btn" disabled={busy()} title="Select every conflicted file"
                onClick={() => setConflictSel(new Set(snap().conflicted.map(e => e.path)))}>Select all</button>
            </Show>
          </div>
          <Show when={conflictSel().size > 0}>
            <div class="wt-bulk-row">
              <span class="wt-take" role="group" aria-label="Take a version for the selected files">
                <span class="wt-take-label" aria-hidden="true">Take</span>
                <button class="staging-action-btn wt-bulk-danger" disabled={busy()} aria-label="Take current" onClick={() => void bulkConflicts('ours')} title={`Replace the selected files with ${sideVersion('ours')} version`}>Current</button>
                <button class="staging-action-btn wt-bulk-danger" disabled={busy()} aria-label="Take incoming" onClick={() => void bulkConflicts('theirs')} title={`Replace the selected files with ${sideVersion('theirs')} version`}>Incoming</button>
              </span>
              <button class="staging-action-btn" disabled={busy()} onClick={() => void bulkConflicts('resolved')} title="Stage the selected files as they are on disk">Mark resolved</button>
            </div>
          </Show>
          <div class="staging-body">
            {renderEntries(() => snap().conflicted, 'conflicted', (e) => ({
              onSelect: () => openModal('conflicts'),
              pick: conflictPick(conflictSel, e.path, () => toggleConflict(e.path)),
            }))}
          </div>
        </div>
      </Show>

      <Show when={loading()}>
        <div class="wt-clean is-loading" role="status">{Icon.spinner(14)}<span>Reading the working tree…</span></div>
      </Show>
      <Show when={conflicts() && !showStaged() && !showUnstaged() && !loading() && !failed()}>
        <p class="staging-empty-hint">Nothing else changed. Resolve the conflicts to continue.</p>
      </Show>

      <Show when={showStaged()}>
      <div
        class="staging-section wt-staged"
        ref={setStagedEl}
        classList={{ 'gitsu-drop-target-accept': isAccepting() }}
      >
        <div class="staging-section-header">
          <span class="staging-label">Staged</span>
          <Show when={loaded() && snap().staged.length > 0}><span class="staging-count">{countLabel(snap().staged)}</span></Show>
          <Show when={stagedCount() > 0}>
            {bulkButton('Unstage', () => visibleStaged().length, unstageAll, 'accent')}
          </Show>
        </div>
        <div class="staging-body" classList={{ empty: stagedCount() === 0 }}>
          {/* Only point at the list below when it has files; a clean tree gets the single line under Unstaged. */}
          <Show when={loaded() && !loadErr() && stagedCount() === 0 && changesCount() > 0}>
            <p class="staging-empty-hint">No staged files. Tick a file below or drag it here.</p>
          </Show>
          {renderEntries(() => snap().staged, 'staged', (e) => ({ onToggle: () => unstageFile(e.path) }))}
        </div>
      </div>
      </Show>

      <Show when={showUnstaged()}>
      <div
        class="staging-section staging-changes"
        ref={setUnstagedEl}
        classList={{ 'gitsu-drop-target-accept': isAccepting() }}
      >
        <div class="staging-section-header">
          <span class="staging-label">Unstaged</span>
          <Show when={loaded() && snap().unstaged.length > 0}><span class="staging-count">{countLabel(snap().unstaged)}</span></Show>
          <Show when={snap().unstaged.some(e => e.status !== 'Untracked')}>
            {bulkButton('Discard', () => discardable().length, discardAll, 'wt-danger', 'Discard all unstaged changes to tracked files')}
          </Show>
          <button class="staging-action-btn" disabled={busy() || !props.repoId} title="Create a new file" aria-label="New file"
            onClick={() => { if (props.repoId) void newFile(props.repoId); }}>{Icon.plus(10)}File</button>
          <Show when={changesCount() > 0}>
            {bulkButton('Stage', () => visibleUnstaged().length, stageAll, 'accent')}
          </Show>
        </div>
        <div class="staging-body">
          <Show when={clean()}>
            <div class="wt-clean" role="status">
              <span>Working tree clean</span>
              <Show when={aheadCount() > 0}><span class="wt-clean-sub">{aheadCount()} commit{aheadCount() === 1 ? '' : 's'} to push</span></Show>
              {/* The header and its "+ File" are hidden on a clean tree: the action stays reachable here. */}
              <button class="staging-action-btn wt-clean-new" disabled={busy() || !props.repoId}
                onClick={() => { if (props.repoId) void newFile(props.repoId); }}>{Icon.plus(10)}New file…</button>
            </div>
          </Show>
          {renderEntries(() => snap().unstaged, 'unstaged', (e) => ({
            onToggle: () => stageFile(e.path),
            onDiscard: () => discardFile(e),
          }))}
        </div>
      </div>
      </Show>

      <Composer repoId={props.repoId} stagedCount={stagedCount()} changesCount={changesCount()} conflictedCount={snap().conflicted.length}
        status={loadErr() ? 'error' : loaded() ? 'ready' : 'loading'} />

      <Show when={folderMenu()} keyed>
        {(fm) => {
          const actions = folderActions(fm.side, folderFiles(fm.folder));
          const close = () => setFolderMenu(null);
          const act = (a: string) => () => { close(); void folderAction(a, fm.side, fm.folder); };
          const local = (fn: (repoId: string) => void) => () => { close(); if (props.repoId) fn(props.repoId); };
          return (
            <MenuShell x={fm.x} y={fm.y} onClose={close} label={`Folder ${fm.folder.path}`}>
              <For each={actions.filter(a => a !== 'discard' && !a.startsWith('ignore'))}>
                {(a) => {
                  const reason = a === 'stash' ? stashBlockedReason() : null;
                  return <MenuRow label={FOLDER_LABELS[a] ?? a} disabled={!!reason} title={reason ?? undefined} onClick={act(a)} />;
                }}
              </For>
              <Show when={actions.includes('ignore')}>
                <SubmenuItem label="Ignore">
                  <MenuRow label="This folder" ariaLabel="Ignore this folder" onClick={act('ignore')} />
                  <Show when={actions.includes('ignore-untrack')}>
                    <MenuSection label="Ignore and stop tracking" />
                    <MenuRow label="This folder…" ariaLabel="Ignore and stop tracking this folder" onClick={act('ignore-untrack')} />
                  </Show>
                </SubmenuItem>
              </Show>
              <MenuSep />
              <MenuRow label="Open terminal here" onClick={local(id => void openTerminal(id, fm.folder.path))} />
              <MenuRow label="Reveal in file manager" onClick={local(id => void revealInFileManager(id, fm.folder.path))} />
              {/* Untracking keeps the files on disk: only discarding is red, alone in the last group. */}
              <Show when={actions.includes('discard')}>
                <MenuSep />
                <MenuRow label={FOLDER_LABELS.discard} danger onClick={act('discard')} />
              </Show>
            </MenuShell>
          );
        }}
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
            onTrash={() => { if (props.repoId) void deletePath(props.repoId, m.entry.path); }}
            onHistory={() => { if (props.repoId) void openFileView(props.repoId, m.entry.path, 'history'); }}
            onBlame={() => { if (props.repoId) void openFileView(props.repoId, m.entry.path, 'blame'); }}
            onEdit={() => { if (props.repoId) void openFileView(props.repoId, m.entry.path, 'file', { edit: true }); }}
            onCopyAbsolute={() => { if (props.repoId) copyFilePath(props.repoId, m.entry.path, true); }}
            extra={props.repoId
              ? fileMenuItems(props.repoId, m.entry, m.entry.side === 'staged' && resolved().has(m.entry.path)
                ? ['-', { label: 'Mark as conflicted again', run: () => void unresolve(m.entry.path) }]
                : [], trackLfs)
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

export function FileRow(props: FileRowProps) {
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
      role={props.depth ? 'treeitem' : 'listitem'}
      aria-level={props.depth || undefined}
      aria-current={props.selected ? 'true' : undefined}
      tabIndex={props.onToggle || props.pick ? -1 : 0}
      aria-label={`${name()}, ${statusTitle(props.entry.status)}`}
      onMouseDown={dnd.onMouseDown}
      onClick={() => props.onSelect()}
      onKeyDown={onKeyDown}
      onContextMenu={props.onContextMenu}
      title={`${props.entry.path} · ${statusTitle(props.entry.status)}`}
      data-path={props.entry.path}
      data-side={props.entry.side}
      style={props.depth ? { 'padding-left': treeIndent(props.depth) } : undefined}
    >
      <Show when={props.pick}>
        {(pk) => (
          <label class="file-row-check-hit" onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
            <input
              type="checkbox"
              class="file-row-check"
              checked={pk().checked}
              disabled={props.disabled}
              data-tip="Select for Current / Incoming / Mark resolved"
              aria-label={`Select ${name()}`}
              onMouseDown={e => e.stopPropagation()}
              onClick={e => e.stopPropagation()}
              onChange={e => { e.currentTarget.checked = pk().checked; pk().toggle(); }}
            />
          </label>
        )}
      </Show>
      <Show when={props.onToggle} fallback={<Show when={!props.pick}><span class="wt-check-spacer" /></Show>}>
        {/* The label widens the 14px box to a 24px target; the checkbox is the row's only stage control. */}
        <label class="file-row-check-hit" onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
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
        </label>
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
  onTrash:   () => void;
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
  const renderItem = (item: FileMenuItem): JSX.Element => (item === '-'
    ? <MenuSep />
    : 'heading' in item
      ? <MenuSection label={item.heading} />
      : 'submenu' in item
        ? <SubmenuItem label={item.submenu}><For each={item.items}>{renderItem}</For></SubmenuItem>
        : <MenuRow label={item.label} ariaLabel={item.aria} danger={item.danger} disabled={!!item.reason} title={item.reason ?? undefined} onClick={pick(item.run)} />);

  return (
    <MenuShell x={props.state.x} y={props.state.y} onClose={props.onClose} label={path}>
      <Show when={e().side !== 'conflicted'}>
        <MenuRow label="Show diff" onClick={pick(props.onOpen)} />
      </Show>
      <Show when={e().side === 'unstaged'}>
        <MenuRow label="Stage file" onClick={pick(props.onStage)} />
      </Show>
      <Show when={e().side === 'staged'}>
        <MenuRow label="Unstage file" onClick={pick(props.onUnstage)} />
      </Show>
      <Show when={e().side === 'conflicted'}>
        <MenuRow label="Resolve conflicts…" onClick={pick(props.onResolve)} />
      </Show>
      <Show when={e().status !== 'Untracked' && e().status !== 'Added'}>
        <MenuRow label="File history" onClick={pick(props.onHistory)} />
      </Show>
      <Show when={e().status !== 'Deleted'}>
        {/* A file not in HEAD has no committed line to blame, as it has no history. */}
        <Show when={e().status !== 'Untracked' && e().status !== 'Added'}>
          <MenuRow label="Blame" onClick={pick(props.onBlame)} />
        </Show>
        <Show when={e().side !== 'conflicted'}>
          <MenuRow label="Edit file" onClick={pick(props.onEdit)} />
        </Show>
      </Show>
      <For each={props.extra}>{renderItem}</For>
      <MenuSep />
      <MenuRow label="Copy relative path" onClick={pick(copyPath)} />
      <MenuRow label="Copy absolute path" onClick={pick(props.onCopyAbsolute)} />
      {/* One danger group, last: the recoverable trash first in plain ink, the unrecoverable action last in red. */}
      <Show when={e().side !== 'conflicted'}>
        <MenuSep />
        <Show when={e().status !== 'Deleted'}>
          <MenuRow label="Move to trash…" onClick={pick(props.onTrash)} />
        </Show>
        <MenuRow label={e().side === 'staged' ? 'Discard all changes…' : e().status === 'Untracked' ? 'Delete from disk…' : 'Discard changes…'}
          danger onClick={pick(props.onDiscard)} />
      </Show>
    </MenuShell>
  );
}
