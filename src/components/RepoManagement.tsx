import { createEffect, createMemo, createResource, createSignal, For, onMount, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import {
  activeRepoId, loadRecentRepos, notifyRepoChanged, openRepo, openRepos, removeRecentRepo, switchRepo,
} from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import {
  addProjectFolder, cancelScan, favorites, folderScans, isFavorite, loadWorkspaces, projectFolders, removeProjectFolder,
  requestSummary, scanProjectFolders, scanning, setManagementOpen, setWorkspaceEditorRequested, summaryOf, toggleFavorite,
  workspaceEditorRequested, workspaces, type Workspace,
} from '../stores/repoLibrary';
import { endTask, upsertTask } from '../stores/taskStore';
import { isRepoBusy } from '../gitActions';
import { confirm } from './ConfirmDialog';
import { showToast } from './Toast';
import { errorMessage, toastError } from '../utils/errorHandler';
import { formatRelativeSecs, middleTruncatePath, pathKey } from '../utils/shellUtils';
import {
  IDLE_BULK, bulkCounts, bulkReducer, filterLibrary, hasNoRemote, nextBulkItem, sortLibrary, withRemotes, withoutHidden,
  type BulkAction, type BulkOp, type LibraryRepo, type SortKey,
} from '../utils/repoManagement';
import { WorkspaceEditor, workspaceIcon, type WorkspaceDraft } from './modals/WorkspaceEditor';
import { Markdown } from './Markdown';
import {
  COLUMN_IDS, MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH, parseColumnWidths, resizeColumn, statusBlockWidth, workspaceColorOf, type ColumnId, type ColumnWidths,
} from '../utils/columnWidths';
import { columnsFor, workspaceColumns } from './workspaceColumns';
import { Icon } from '../icons';
import { OverflowMenu } from './OverflowMenu';
import '../styles/lifecycle.css';

type SectionKind = 'favorites' | 'open' | 'recent' | 'project' | 'workspace';

const COLUMNS_KEY = 'gitsu_repo_columns';
const COLUMN_LABEL: Record<ColumnId, string> = { branch: 'Branch', changes: 'Changes', sync: 'Ahead / behind', fetch: 'Last fetch' };

interface Readme { file_name: string; content: string; truncated: boolean; markdown: boolean }
interface CodeWorkspaceFile { name: string; repos: { name: string; path: string }[]; skipped: string[] }

const OP_LABEL: Record<BulkOp, string> = { fetch: 'Fetch', pull: 'Pull (fast-forward)', open: 'Open' };

function openTabFor(path: string) {
  return openRepos().find(r => pathKey(r.path) === pathKey(path));
}

/** Full-screen repository management: favorites, open, recent, project folders, workspaces. */
export function RepoManagement(): JSX.Element {
  const [query, setQuery] = createSignal('');
  const [sort, setSort] = createSignal<SortKey>('name');
  const [recent, setRecent] = createSignal(loadRecentRepos());
  const [bulk, setBulk] = createSignal(IDLE_BULK);
  const dispatch = (a: BulkAction) => setBulk(s => bulkReducer(s, a));
  const [rowBusy, setRowBusy] = createSignal<Record<string, string>>({});
  const [selectedWs, setSelectedWs] = createSignal<string | null>(null);
  const [editing, setEditing] = createSignal<{ ws: Workspace | null; draft?: WorkspaceDraft } | null>(null);
  const [readmeFor, setReadmeFor] = createSignal<LibraryRepo | null>(null);
  const [widths, setWidths] = createSignal<ColumnWidths>((() => {
    try { return parseColumnWidths(JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? 'null')); } catch { return parseColumnWidths(null); }
  })());
  // A result belongs to the repository it was asked for: createResource drops the older ones.
  const [readme] = createResource(() => readmeFor()?.path, (path) => invoke<Readme | null>('cmd_read_readme', { path }));
  const wsColor = (path: string) => workspaceColorOf(workspaces(), path, pathKey);

  function setWidth(id: ColumnId, width: number) {
    const next = resizeColumn(widths(), id, width);
    setWidths(next);
    try { localStorage.setItem(COLUMNS_KEY, JSON.stringify(next)); } catch {}
  }

  function startResize(id: ColumnId, e: PointerEvent) {
    e.preventDefault();
    const startX = e.clientX;
    const start = widths()[id];
    const move = (ev: PointerEvent) => setWidth(id, start + ev.clientX - startX);
    const stop = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  }

  function resizeKey(id: ColumnId, e: KeyboardEvent) {
    const step = e.shiftKey ? 24 : 8;
    if (e.key === 'ArrowLeft') { e.preventDefault(); setWidth(id, widths()[id] - step); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); setWidth(id, widths()[id] + step); }
  }

  async function importCodeWorkspace() {
    try {
      const file = await dialogOpen({ multiple: false, title: 'Import a VS Code workspace', filters: [{ name: 'VS Code workspace', extensions: ['code-workspace'] }] });
      if (typeof file !== 'string') return;
      const parsed = await invoke<CodeWorkspaceFile>('cmd_parse_code_workspace', { file });
      if (!parsed.repos.length) {
        showToast(`No Git repository in ${parsed.name}`, 'warn', parsed.skipped.length ? `${parsed.skipped.length} folder${parsed.skipped.length === 1 ? ' is' : 's are'} missing or not repositories.` : undefined);
        return;
      }
      if (parsed.skipped.length) showToast(`${parsed.skipped.length} folder${parsed.skipped.length === 1 ? '' : 's'} skipped`, 'warn', parsed.skipped.slice(0, 3).join('\n'));
      setEditing({ ws: null, draft: { name: parsed.name, repos: parsed.repos } });
    } catch (e) {
      toastError(e, 'Could not import the workspace file');
    }
  }
  const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
  const [showHidden, setShowHidden] = createSignal(false);

  onMount(() => {
    invoke<string[]>('cmd_list_hidden_repos').then(paths => setHidden(new Set(paths.map(pathKey)))).catch(() => {});
    loadWorkspaces().catch(e => toastError(e, 'Could not load workspaces'));
    if (projectFolders().length) void scanProjectFolders(false).catch(e => toastError(e, 'Could not scan project folders'));
  });

  createEffect(() => {
    if (!workspaceEditorRequested()) return;
    setWorkspaceEditorRequested(false);
    setEditing({ ws: null });
  });

  const close = () => setManagementOpen(false);
  const view = (list: LibraryRepo[]) => {
    const shown = showHidden() ? list : withoutHidden(list, hidden());
    return sortLibrary(filterLibrary(shown, query()), sort(), Object.fromEntries(shown.map(r => [pathKey(r.path), summaryOf(r.path)])));
  };

  const openList = createMemo(() => openRepos().map(r => ({ path: r.path, name: r.name })));
  const scannedAll = createMemo(() => folderScans().flatMap(s => s.repos));
  const favKeys = createMemo(() => new Set(favorites().map(r => pathKey(r.path))));
  const openKeys = createMemo(() => new Set(openList().map(r => pathKey(r.path))));
  // A repository appears once: favorites first, then open tabs, then recents.
  const openOnly = createMemo(() => openList().filter(r => !favKeys().has(pathKey(r.path))));
  const recentOnly = createMemo(() => recent().filter(r => !favKeys().has(pathKey(r.path)) && !openKeys().has(pathKey(r.path))));
  const matchesWs = (w: Workspace) => w.name.toLowerCase().includes(query().trim().toLowerCase());
  const nothingMatches = createMemo(() =>
    query().trim() !== '' && [favorites(), openOnly(), recentOnly(), scannedAll()].every(l => view(l).length === 0)
    && !workspaces().some(matchesWs));
  const candidates = createMemo(() => [...favorites(), ...openList(), ...recent(), ...scannedAll()]);
  const currentWs = () => workspaces().find(w => w.id === selectedWs()) ?? null;

  // ── Single-repository actions ─────────────────────────────────────────────

  async function openOne(path: string, closeView = true) {
    const tab = openTabFor(path);
    if (tab) switchRepo(tab.id);
    else await openRepo(path);
    if (closeView) close();
  }

  function setBusyFor(path: string, op: string | null) {
    setRowBusy(prev => {
      const next = { ...prev };
      if (op) next[pathKey(path)] = op; else delete next[pathKey(path)];
      return next;
    });
  }

  /** Fetch or fast-forward pull by path; refused while the repository's tab runs an operation. */
  async function sync(path: string, op: 'fetch' | 'pull', interactive: boolean): Promise<string> {
    const tab = openTabFor(path);
    if (tab && isRepoBusy(tab.id)) throw new Error('Another operation is in progress in its tab');
    setBusyFor(path, op);
    try {
      if (op === 'fetch') {
        await invoke('cmd_fetch_path', { path, interactive });
        return 'Fetched';
      }
      const moved = await invoke<boolean>('cmd_pull_ff_path', { path, interactive });
      return moved ? 'Fast-forwarded' : 'Already up to date';
    } finally {
      setBusyFor(path, null);
      requestSummary(path, true);
      if (tab && tab.id === activeRepoId()) notifyRepoChanged();
    }
  }

  async function syncOne(repo: LibraryRepo, op: 'fetch' | 'pull') {
    try {
      showToast(`${repo.name}: ${(await sync(repo.path, op, true)).toLowerCase()}`, 'success');
    } catch (e) {
      toastError(e, `${op === 'fetch' ? 'Fetch' : 'Pull'} failed for ${repo.name}`);
    }
  }

  /** A listed repository whose folder moved: re-register it from its new place and drop the stale entry. */
  async function locateGone(repo: LibraryRepo) {
    try {
      const path = await dialogOpen({ directory: true, multiple: false, title: `Locate ${repo.name}` });
      if (typeof path !== 'string') return;
      await openRepo(path);
      forget(repo);
      close();
    } catch (e) {
      toastError(e, 'Could not open that folder');
    }
  }

  function forget(repo: LibraryRepo) {
    removeRecentRepo(repo.path);
    setRecent(loadRecentRepos());
    if (isFavorite(repo.path)) toggleFavorite(repo);
  }

  // ── Bulk ──────────────────────────────────────────────────────────────────

  // A repository with no remote has nothing to fetch or pull: left out rather than listed as a failure.
  const syncable = (all: LibraryRepo[]) => withRemotes(all, Object.fromEntries(all.map(r => [pathKey(r.path), summaryOf(r.path)])));
  /** Bulk buttons show only when they would act on something: a remote to sync with, a repository not open yet. */
  const anySyncable = (all: LibraryRepo[]) => syncable(all).length > 0;
  const anyClosed = (all: LibraryRepo[]) => all.some(r => !openTabFor(r.path));

  async function runBulk(op: BulkOp, all: LibraryRepo[]) {
    const repos = op === 'open' ? all : syncable(all);
    if (bulk().running || all.length === 0) return;
    if (repos.length === 0) { showToast(`${OP_LABEL[op]} all: none of these repositories has a remote`, 'info'); return; }
    dispatch({ type: 'start', op, repos });
    const taskId = `bulk-${op}`;
    for (let item = nextBulkItem(bulk()); item; item = nextBulkItem(bulk())) {
      const counts = bulkCounts(bulk());
      upsertTask({ id: taskId, label: `${OP_LABEL[op]} all`, detail: item.name, percent: Math.round((counts.finished / counts.total) * 100) });
      dispatch({ type: 'item-start', path: item.path });
      try {
        if (op === 'open') {
          await openOne(item.path, false);
          dispatch({ type: 'item-done', path: item.path, message: 'Opened' });
        } else {
          // Bulk runs never prompt: a repository needing credentials fails and is listed.
          dispatch({ type: 'item-done', path: item.path, message: await sync(item.path, op, false) });
        }
      } catch (e) {
        dispatch({ type: 'item-failed', path: item.path, error: errorMessage(e) });
      }
    }
    dispatch({ type: 'finish' });
    endTask(taskId);
    const c = bulkCounts(bulk());
    showToast(`${OP_LABEL[op]} all: ${c.done} of ${c.total} done`, c.failed ? 'warn' : 'success', c.failed ? `${c.failed} failed` : undefined);
  }

  // ── Project folders and workspaces ────────────────────────────────────────

  async function addFolder() {
    try {
      const path = await dialogOpen({ directory: true, multiple: false, title: 'Add a project folder' });
      if (typeof path !== 'string') return;
      addProjectFolder(path);
      await scanProjectFolders(false);
    } catch (e) {
      toastError(e, 'Could not scan the folder');
    }
  }

  async function rescan() {
    try { await scanProjectFolders(true); } catch (e) { toastError(e, 'Could not scan project folders'); }
  }

  async function deleteWorkspace(ws: Workspace) {
    const ok = await confirm({
      title: `Delete workspace “${ws.name}”?`,
      message: 'The workspace is removed from Gitsu. Its repositories and files are not touched. This cannot be undone.',
      confirmLabel: 'Delete workspace',
      dangerConfirm: true,
    });
    if (!ok) return;
    try {
      await invoke('cmd_delete_workspace', { id: ws.id });
      if (selectedWs() === ws.id) setSelectedWs(null);
      await loadWorkspaces();
    } catch (e) {
      toastError(e, 'Could not delete the workspace');
    }
  }

  // ── Rendering ─────────────────────────────────────────────────────────────

  function Row(rp: { repo: LibraryRepo; kind: SectionKind }) {
    requestSummary(rp.repo.path);
    const s = () => summaryOf(rp.repo.path);
    const busyOp = () => rowBusy()[pathKey(rp.repo.path)];
    const isOpen = () => !!openTabFor(rp.repo.path);
    const gone = () => s()?.available === false;
    return (
      <div class="rm-row" role="listitem" classList={{ selected: readmeFor()?.path === rp.repo.path, missing: gone() }}>
        <button class="rm-fav" aria-label="Favorite" aria-pressed={isFavorite(rp.repo.path)} title={isFavorite(rp.repo.path) ? 'Remove from favorites' : 'Add to favorites'} onClick={() => toggleFavorite(rp.repo)}>
          {Icon.star(14, isFavorite(rp.repo.path))}
        </button>
        <button class="rm-main" onClick={() => openOne(rp.repo.path).catch(e => toastError(e, `Could not open ${rp.repo.name}`))} data-tip={`Open ${middleTruncatePath(rp.repo.path, Infinity)}`}>
          <span class="rm-name">
            <Show when={wsColor(rp.repo.path)}>
              {(c) => <span class="rm-ws-dot" style={{ background: c().color }} title={`Workspace ${c().name}`} role="img" aria-label={`Workspace ${c().name}`} />}
            </Show>
            {rp.repo.name}<Show when={isOpen() && rp.kind !== 'open'}><span class="rm-open-pill">open</span></Show></span>
          <span class="rm-path">{middleTruncatePath(rp.repo.path, 70)}</span>
        </button>
        <span class="rm-status">
          <Show when={s()} fallback={<span class="lc-dim rm-status-wide">…</span>}>
            {(sum) => (
              <Show when={sum().available} fallback={<span class="rm-missing rm-status-wide">Folder not found</span>}>
                <span class="mono rm-branch" title="Current branch">{sum().branch}</span>
                <span class="rm-col-changes">
                  <Show when={sum().dirty}><span class="rm-dirty" title={`${sum().changes} changed file${sum().changes === 1 ? '' : 's'} in the working tree`}>{sum().changes} changed</span></Show>
                </span>
                <span class="mono rm-col-sync">
                  {/* A zero side says nothing (the status bar drops it too). */}
                  <Show when={sum().ahead || sum().behind}><span data-tip={`${sum().ahead} to push · ${sum().behind} to pull`}>{[sum().ahead ? `↑${sum().ahead}` : '', sum().behind ? `↓${sum().behind}` : ''].filter(Boolean).join(' ')}</span></Show>
                </span>
                <span class="lc-dim rm-col-fetch" title={hasNoRemote(sum()) ? 'This repository has no remote to fetch from' : sum().last_fetch ? 'Time since the last fetch' : 'This repository has not been fetched yet'}>
                  {hasNoRemote(sum()) ? 'No remote' : sum().last_fetch ? formatRelativeSecs(sum().last_fetch) : 'Never fetched'}
                </span>
              </Show>
            )}
          </Show>
        </span>
        <span class="rm-actions">
          {/* A folder that is gone has two real next steps; Fetch, Pull and README could only ever be disabled. */}
          <Show when={!gone()} fallback={
            <>
              <button class="btn-secondary rm-btn" title="Pick the folder this repository moved to" onClick={() => void locateGone(rp.repo)}>Locate…</button>
              <Show when={rp.kind !== 'open'}>
                <button class="btn-secondary rm-btn" title={rp.kind === 'recent' ? 'Remove from recents' : 'Remove from favorites'} onClick={() => forget(rp.repo)}>Remove from list</button>
              </Show>
            </>
          }>
            {/* No remote: nothing to fetch or pull, so no buttons that could only fail. */}
            <Show when={!hasNoRemote(s())}>
              <button class="btn-secondary rm-btn" disabled={!!busyOp() || bulk().running} onClick={() => void syncOne(rp.repo, 'fetch')}>{busyOp() === 'fetch' ? 'Fetching…' : 'Fetch'}</button>
              <button class="btn-secondary rm-btn" disabled={!!busyOp() || bulk().running} title="Fast-forward only" onClick={() => void syncOne(rp.repo, 'pull')}>{busyOp() === 'pull' ? 'Pulling…' : 'Pull'}</button>
            </Show>
            <button
              class="btn-secondary rm-btn"
              aria-pressed={readmeFor()?.path === rp.repo.path}
              title="Preview the README of this repository"
              onClick={() => setReadmeFor(readmeFor()?.path === rp.repo.path ? null : rp.repo)}
            >README</button>
            <button class="btn-secondary rm-btn" title="Show in the file manager" onClick={() => invoke('cmd_reveal_path', { path: rp.repo.path }).catch(e => toastError(e, 'Could not open the folder'))}>Reveal</button>
            <Show when={rp.kind === 'recent'}>
              <button class="btn-secondary rm-btn rm-btn-icon" title="Remove from recents" aria-label="Remove from the list" onClick={() => forget(rp.repo)}>{Icon.cross(12)}</button>
            </Show>
          </Show>
        </span>
      </div>
    );
  }

  function Section(sp: { title: string; kind: SectionKind; repos: LibraryRepo[]; empty: string; extra?: JSX.Element }) {
    const shown = () => view(sp.repos);
    return (
      <Show when={!query().trim() || shown().length > 0}>
      <section class="rm-section" aria-label={sp.title}>
        <header class="rm-section-head">
          <h2 class="rm-section-title">{sp.title} <span class="lc-dim">{shown().length}</span></h2>
          {/* Bulk actions on an empty section would only ever be disabled. The section's own control (a project folder's
              Remove) ends the same right-aligned group, so the header has one cluster of buttons, not two. */}
          <Show when={shown().length > 0 || sp.extra}>
            <span class="rm-section-bulk">
              <Show when={shown().length > 0 && anySyncable(shown())}>
                <button class="btn-secondary rm-btn" disabled={bulk().running} onClick={() => void runBulk('fetch', shown())}>Fetch all</button>
                <button class="btn-secondary rm-btn" disabled={bulk().running} data-tip="Fast-forward only" onClick={() => void runBulk('pull', shown())}>Pull all</button>
              </Show>
              <Show when={shown().length > 0 && anyClosed(shown())}>
                {/* "all" only when there is more than one to open. */}
                <button class="btn-secondary rm-btn" disabled={bulk().running} onClick={() => void runBulk('open', shown())}>{shown().filter(r => !openTabFor(r.path)).length === 1 ? 'Open' : 'Open all'}</button>
              </Show>
              {sp.extra}
            </span>
          </Show>
        </header>
        <div role="list">
          <For each={shown()} fallback={<div class="repo-picker-empty">{sp.empty}</div>}>
            {(r) => <Row repo={r} kind={sp.kind} />}
          </For>
        </div>
      </section>
      </Show>
    );
  }

  const wsRepos = (ws: Workspace): LibraryRepo[] => ws.repos.map(r => ({ path: r.path, name: r.name }));

  return (
    <div class="rm-view" style={{
      '--rm-w-branch': `${widths().branch}px`, '--rm-w-changes': `${widths().changes}px`,
      '--rm-w-sync': `${widths().sync}px`, '--rm-w-fetch': `${widths().fetch}px`, '--rm-w-status': `${statusBlockWidth(widths())}px`,
    }}>
      <header class="rm-head">
        <h1 class="rm-title">Repositories</h1>
        <input class="form-input rm-search" placeholder="Search repositories" value={query()} onInput={e => setQuery(e.currentTarget.value)} aria-label="Search repositories" />
        <label class="lc-dim" for="rm-sort">Sort</label>
        <select id="rm-sort" class="form-input rm-sort" value={sort()} onChange={e => setSort(e.currentTarget.value as SortKey)}>
          <option value="name">Name</option>
          <option value="path">Path</option>
          <option value="status">Needs attention</option>
        </select>
        <Show when={hidden().size}>
          <label class="form-checkbox lc-dim" title="Repositories hidden in their Repository settings">
            <input type="checkbox" checked={showHidden()} onChange={e => setShowHidden(e.currentTarget.checked)} />
            Show hidden ({hidden().size})
          </label>
        </Show>
        {/* Quiet text buttons: the view's subject is the list below, these lead elsewhere. */}
        <button class="btn-secondary btn-ghost" onClick={() => { close(); openModal('repo-picker'); }}>Open…</button>
        <button class="btn-secondary btn-ghost" onClick={() => { close(); openModal('repo-picker', 'clone'); }}>Clone…</button>
        <button class="btn-secondary btn-ghost" onClick={() => { close(); openModal('init-repo'); }}>New…</button>
        <button class="modal-close-btn" onClick={close} aria-label="Close repository management" title="Back to the repository (Esc)">{Icon.cross(14)}</button>
      </header>

      <Show when={bulk().op}>
        {(op) => {
          const c = () => bulkCounts(bulk());
          return (
            <div class="rm-bulk" role="status">
              <div class="lc-row">
                <strong>{OP_LABEL[op()]} all</strong>
                {/* One count at a time: progress while running, the outcome once finished. */}
                <span class="lc-dim">{bulk().running ? `${c().finished}/${c().total}` : `${c().done} done${c().failed ? ` · ${c().failed} failed` : ''}${c().skipped ? ` · ${c().skipped} skipped` : ''}`}</span>
                <span style="margin-left:auto" />
                <Show when={bulk().running} fallback={<button class="btn-secondary rm-btn" onClick={() => dispatch({ type: 'dismiss' })}>Dismiss</button>}>
                  <button class="btn-secondary rm-btn" disabled={bulk().cancelRequested} onClick={() => dispatch({ type: 'cancel' })}>
                    {bulk().cancelRequested ? 'Stopping after this one…' : 'Stop'}
                  </button>
                </Show>
              </div>
              {/* Once finished, the count line is the outcome: no full bar, and only the rows that did not succeed (each table row already says "just now"). */}
              <Show when={bulk().running}>
                <div class="lc-progress-bar"><div class="lc-progress-fill" style={{ width: `${c().total ? (c().finished / c().total) * 100 : 0}%` }} /></div>
              </Show>
              <Show when={bulk().items.some(i => (bulk().running ? i.status !== 'pending' : i.status === 'failed' || i.status === 'skipped'))}>
                <ul class="rm-bulk-list">
                  <For each={bulk().items.filter(i => (bulk().running ? i.status !== 'pending' : i.status === 'failed' || i.status === 'skipped'))}>
                    {(i) => <li classList={{ failed: i.status === 'failed' }}><span class={`rm-bulk-${i.status}`}>{i.status === 'running' ? Icon.spinner(11) : i.status === 'done' ? Icon.check(11) : i.status === 'failed' ? Icon.cross(11) : null}</span> {i.name}<Show when={i.message}> · <span class="lc-dim">{i.message}</span></Show></li>}
                  </For>
                </ul>
              </Show>
            </div>
          );
        }}
      </Show>

      <div class="rm-colhead">
        <span class="rm-colhead-main">Repository</span>
        <span class="rm-status">
          <For each={COLUMN_IDS}>
            {(id) => (
              <span class={id === 'branch' ? 'rm-branch rm-colcell' : `rm-col-${id} rm-colcell`} data-tip={id === 'changes' ? 'Uncommitted changes in the working tree' : id === 'sync' ? 'Commits to push and to pull' : undefined}>
                {COLUMN_LABEL[id]}
                <span
                  class="rm-resizer"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={`Resize the ${COLUMN_LABEL[id]} column`}
                  aria-valuemin={MIN_COLUMN_WIDTH}
                  aria-valuemax={MAX_COLUMN_WIDTH}
                  aria-valuenow={widths()[id]}
                  tabIndex={0}
                  onPointerDown={(e) => startResize(id, e)}
                  onKeyDown={(e) => resizeKey(id, e)}
                />
              </span>
            )}
          </For>
        </span>
        <span class="rm-actions-spacer" />
      </div>

      <div class="rm-body">
        <Show when={nothingMatches()}>
          <div class="rm-no-match" role="status">
            <strong>No repository matches “{query().trim()}”</strong>
            <button class="btn-secondary rm-btn" onClick={() => setQuery('')}>Clear search</button>
          </div>
        </Show>
        <Show when={!nothingMatches()}>
        <Section title="Favorites" kind="favorites" repos={favorites()} empty="Star a repository to keep it here." />
        <Section title="Open" kind="open" repos={openOnly()} empty={openList().length ? 'All open repositories are favorites.' : 'No repository is open.'} />
        <Section title="Recent" kind="recent" repos={recentOnly()} empty="Repositories you closed recently appear here." />

        <Show when={!query().trim() || scannedAll().some(r => view([r]).length > 0)}>
        <section class="rm-section" aria-label="Project folders">
          <header class="rm-section-head">
            <h2 class="rm-section-title">Project folders <span class="lc-dim">{projectFolders().length}</span></h2>
            <span class="rm-section-bulk">
              <Show when={scanning()} fallback={
                <>
                  <button class="btn-secondary rm-btn" onClick={addFolder}>Add folder…</button>
                  {/* Nothing to rescan before a folder is added: no dead button. */}
                  <Show when={projectFolders().length > 0}>
                    <button class="btn-secondary rm-btn" onClick={rescan}>Rescan</button>
                  </Show>
                </>
              }>
                <span class="lc-dim"><span class="spinner sb-task-spinner" /> Scanning…</span>
                <button class="btn-secondary rm-btn" onClick={cancelScan}>Cancel</button>
              </Show>
            </span>
          </header>
          <Show when={projectFolders().length} fallback={<div class="repo-picker-empty">Add a folder (e.g. your code folder): the repositories inside it, up to 4 levels deep, are listed here. node_modules, build output and hidden folders are skipped.</div>}>
            <For each={projectFolders()}>
              {(folder) => {
                const scan = () => folderScans().find(s => pathKey(s.folder) === pathKey(folder));
                return (
                  <Section
                    title={middleTruncatePath(folder, 60)}
                    kind="project"
                    repos={scan()?.repos ?? []}
                    empty={scan()?.error ?? (scan() ? 'No repository found.' : 'Not scanned yet.')}
                    extra={
                      <span class="lc-row">
                        <Show when={scan()?.truncated}><span class="lc-dim" title="The scan stopped early (cancelled or too many folders)">partial</span></Show>
                        <button class="btn-secondary rm-btn" title="Remove this project folder" onClick={() => removeProjectFolder(folder)}>Remove</button>
                      </span>
                    }
                  />
                );
              }}
            </For>
          </Show>
        </section>

        </Show>

        <Show when={!query().trim() || workspaces().some(matchesWs)}>
        <section class="rm-section" aria-label="Workspaces">
          <header class="rm-section-head">
            <h2 class="rm-section-title">Workspaces <span class="lc-dim">{workspaces().length}</span></h2>
            <span class="rm-section-bulk">
              <button class="btn-secondary rm-btn" title="Create a workspace from the folders of a VS Code .code-workspace file" onClick={() => void importCodeWorkspace()}>Import .code-workspace…</button>
              <button class="btn-secondary rm-btn" onClick={() => setEditing({ ws: null })}>{Icon.plus(11)} New workspace…</button>
            </span>
          </header>
          <div class="rm-ws-grid">
            <For each={query().trim() ? workspaces().filter(matchesWs) : workspaces()} fallback={<div class="repo-picker-empty">Group repositories you work on together, then open them at once and see their status, pull requests and issues in one table.</div>}>
              {(ws) => (
                <div class="rm-ws-card" classList={{ selected: selectedWs() === ws.id }} style={{ '--ws-color': ws.color ?? 'var(--fg-3)' }}>
                  <button class="rm-ws-main" onClick={() => setSelectedWs(selectedWs() === ws.id ? null : ws.id)} aria-pressed={selectedWs() === ws.id} title="Show the repositories of this workspace">
                    <span class="rm-ws-icon" aria-hidden="true">{workspaceIcon(ws.icon, 16)}</span>
                    <span class="rm-ws-name">{ws.name}</span>
                    <span class="lc-dim">{ws.repos.length} repositor{ws.repos.length === 1 ? 'y' : 'ies'}</span>
                  </button>
                  {/* One visible action, as text; editing and deleting a workspace are rarer and wait in its menu. */}
                  <span class="lc-row rm-ws-actions">
                    <Show when={anyClosed(wsRepos(ws))}>
                      <button class="btn-secondary btn-ghost rm-btn" disabled={bulk().running} onClick={() => void runBulk('open', wsRepos(ws))}>Open all</button>
                    </Show>
                    <OverflowMenu label={`More actions for ${ws.name}`} buttonClass="rm-ws-more" items={[
                      { label: 'Edit…', onClick: () => setEditing({ ws }) },
                      { label: 'Delete…', onClick: () => void deleteWorkspace(ws) },
                    ]} />
                  </span>
                </div>
              )}
            </For>
          </div>
          <Show when={currentWs()}>
            {(ws) => {
              // Columns that depend on the workspace (hosted counts) stay hidden until their check answers: nothing flashes in and out.
              const [cols, setCols] = createSignal(workspaceColumns().filter(c => !c.shownFor));
              let shownId: string | null = null;
              let check = 0;
              createEffect(() => {
                const id = ws().id;
                const paths = ws().repos.map(r => r.path);
                // Another workspace starts from the plain columns; an edit of this one keeps its columns while rechecking.
                if (id !== shownId) { shownId = id; setCols(workspaceColumns().filter(c => !c.shownFor)); }
                const mine = ++check;
                void columnsFor(paths).then(next => { if (mine === check) setCols(next); });
              });
              const template = () => cols().map(c => c.width).join(' ');
              return (
                <div class="rm-ws-overview" style={{ '--ws-color': ws().color ?? 'var(--fg-3)' }}>
                  <div class="lc-row">
                    <h3 class="rm-section-title"><Show when={ws().color}><span class="rm-ws-dot" style={{ background: 'var(--ws-color)' }} aria-hidden="true" /></Show>{ws().name}</h3>
                    <Show when={anySyncable(wsRepos(ws()))}>
                      <span class="rm-section-bulk">
                        <button class="btn-secondary rm-btn" disabled={bulk().running} onClick={() => void runBulk('fetch', wsRepos(ws()))}>Fetch all</button>
                        <button class="btn-secondary rm-btn" disabled={bulk().running} title="Fast-forward only" onClick={() => void runBulk('pull', wsRepos(ws()))}>Pull all</button>
                      </span>
                    </Show>
                  </div>
                  <div class="rm-table" role="table" aria-label={`Repositories of ${ws().name}`}>
                    <div class="rm-tr rm-th" role="row" style={{ 'grid-template-columns': template() }}>
                      <For each={cols()}>{(c) => <span role="columnheader">{c.label}</span>}</For>
                    </div>
                    <For each={ws().repos} fallback={<div class="repo-picker-empty">No repository in this workspace. Use Edit to add some.</div>}>
                      {(r) => {
                        requestSummary(r.path);
                        return (
                          // A row keeps its row role for the table; the button in its first cell is what a keyboard or screen reader reaches.
                          <div class="rm-tr" role="row" style={{ 'grid-template-columns': template() }} onClick={() => openOne(r.path).catch(e => toastError(e, `Could not open ${r.name}`))} data-tip={`Open ${middleTruncatePath(r.path, Infinity)}`}>
                            <For each={cols()}>{(c, i) => (
                              <span role="cell">
                                <Show when={i() === 0} fallback={c.render({ repo: r, summary: summaryOf(r.path) })}>
                                  <button class="rm-row-open" aria-label={`Open ${r.name}`}>{c.render({ repo: r, summary: summaryOf(r.path) })}</button>
                                </Show>
                              </span>
                            )}</For>
                          </div>
                        );
                      }}
                    </For>
                  </div>
                </div>
              );
            }}
          </Show>
        </section>
        </Show>
        </Show>
      </div>

      <Show when={readmeFor()}>
        {(repo) => (
          <aside class="rm-readme" aria-label={`README of ${repo().name}`}>
            <header class="rm-readme-head">
              <strong class="rm-readme-title">{readme()?.file_name ?? 'README'}</strong>
              <span class="lc-dim rm-readme-path" title={repo().path}>{repo().name}</span>
              <button class="btn-secondary rm-btn" style="margin-left:auto" onClick={() => setReadmeFor(null)}>Close</button>
            </header>
            <div class="rm-readme-body" tabIndex={0}>
              <Show when={!readme.loading} fallback={<div class="lc-dim">Loading…</div>}>
                <Show when={!readme.error} fallback={<div class="repo-picker-error" role="alert"><span>{errorMessage(readme.error, 'Could not read the README')}</span></div>}>
                  <Show when={readme()} fallback={<div class="repo-picker-empty">This repository has no README.</div>}>
                    {(doc) => (
                      <>
                        <Show when={doc().markdown} fallback={<pre class="rm-readme-text">{doc().content}</pre>}>
                          <Markdown source={doc().content} />
                        </Show>
                        <Show when={doc().truncated}><p class="lc-dim">The README is longer than 256 KB: the end is not shown.</p></Show>
                      </>
                    )}
                  </Show>
                </Show>
              </Show>
            </div>
          </aside>
        )}
      </Show>

      <Show when={editing()}>
        {(e) => (
          <WorkspaceEditor
            workspace={e().ws}
            draft={e().draft}
            candidates={candidates()}
            onClose={() => setEditing(null)}
            onSaved={() => { void loadWorkspaces(); }}
          />
        )}
      </Show>
    </div>
  );
}
