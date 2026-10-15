import { createEffect, createMemo, createSignal, For, onMount, Show } from 'solid-js';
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
import { isRepoBusy, MISSING_FOLDER } from '../gitActions';
import { confirm } from './ConfirmDialog';
import { showToast } from './Toast';
import { errorMessage, toastError } from '../utils/errorHandler';
import { formatRelativeSecs, middleTruncatePath, pathKey } from '../utils/shellUtils';
import {
  IDLE_BULK, bulkCounts, bulkReducer, filterLibrary, nextBulkItem, sortLibrary, withoutHidden,
  type BulkAction, type BulkOp, type LibraryRepo, type SortKey,
} from '../utils/repoManagement';
import { WorkspaceEditor, workspaceIcon } from './modals/WorkspaceEditor';
import { workspaceColumns } from './workspaceColumns';
import { Icon } from '../icons';
import '../styles/lifecycle.css';

type SectionKind = 'favorites' | 'open' | 'recent' | 'project' | 'workspace';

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
  const [editing, setEditing] = createSignal<{ ws: Workspace | null } | null>(null);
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

  async function runBulk(op: BulkOp, repos: LibraryRepo[]) {
    if (bulk().running || repos.length === 0) return;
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
      title: `Delete workspace ${ws.name}?`,
      message: 'The workspace is removed from Gitsu. Its repositories and files are not touched.',
      confirmLabel: 'Delete workspace',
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
      <div class="rm-row" role="listitem">
        <button class="rm-fav" aria-pressed={isFavorite(rp.repo.path)} title={isFavorite(rp.repo.path) ? 'Remove from favorites' : 'Add to favorites'} onClick={() => toggleFavorite(rp.repo)}>
          {isFavorite(rp.repo.path) ? '★' : '☆'}
        </button>
        <button class="rm-main" onClick={() => openOne(rp.repo.path).catch(e => toastError(e, `Could not open ${rp.repo.name}`))} title={`Open ${rp.repo.path}`}>
          <span class="rm-name">{rp.repo.name}<Show when={isOpen() && rp.kind !== 'open'}><span class="rm-open-pill">open</span></Show></span>
          <span class="rm-path">{middleTruncatePath(rp.repo.path, 70)}</span>
        </button>
        <span class="rm-status">
          <Show when={s()} fallback={<span class="lc-dim rm-status-wide">…</span>}>
            {(sum) => (
              <Show when={sum().available} fallback={<span class="rm-missing rm-status-wide">Folder not found</span>}>
                <span class="mono rm-branch" title="Current branch">{sum().branch}</span>
                <span class="rm-col-changes">
                  <Show when={sum().dirty}><span class="rm-dirty" title={`${sum().changes} changed file${sum().changes === 1 ? '' : 's'} in the working tree`}>● {sum().changes}</span></Show>
                </span>
                <span class="mono rm-col-sync">
                  <Show when={sum().ahead || sum().behind}><span title="Commits ahead (↑) / behind (↓) the upstream">↑{sum().ahead} ↓{sum().behind}</span></Show>
                </span>
                <span class="lc-dim rm-col-fetch" title={sum().last_fetch ? 'Time since the last fetch' : 'This repository has not been fetched yet'}>
                  {sum().last_fetch ? formatRelativeSecs(sum().last_fetch) : 'not fetched'}
                </span>
              </Show>
            )}
          </Show>
        </span>
        <span class="rm-actions">
          <button class="btn-secondary rm-btn" disabled={!!busyOp() || bulk().running || gone()} title={gone() ? MISSING_FOLDER : undefined} onClick={() => void syncOne(rp.repo, 'fetch')}>{busyOp() === 'fetch' ? 'Fetching…' : 'Fetch'}</button>
          <button class="btn-secondary rm-btn" disabled={!!busyOp() || bulk().running || gone()} title={gone() ? MISSING_FOLDER : 'Fast-forward only'} onClick={() => void syncOne(rp.repo, 'pull')}>{busyOp() === 'pull' ? 'Pulling…' : 'Pull'}</button>
          <Show when={gone()} fallback={
            <button class="btn-secondary rm-btn" title="Show in the file manager" onClick={() => invoke('cmd_reveal_path', { path: rp.repo.path }).catch(e => toastError(e, 'Could not open the folder'))}>Reveal</button>
          }>
            <button class="btn-secondary rm-btn" title="Pick the folder this repository moved to" onClick={() => void locateGone(rp.repo)}>Locate…</button>
          </Show>
          <Show when={rp.kind === 'recent' || (rp.kind === 'favorites' && gone())}>
            <button class="btn-secondary rm-btn rm-btn-icon" title={rp.kind === 'recent' ? 'Remove from recents' : 'Remove from favorites'} aria-label="Remove from the list" onClick={() => forget(rp.repo)}>×</button>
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
          {sp.extra}
          <span class="rm-section-bulk">
            <button class="btn-secondary rm-btn" disabled={bulk().running || !shown().length} onClick={() => void runBulk('fetch', shown())}>Fetch all</button>
            <button class="btn-secondary rm-btn" disabled={bulk().running || !shown().length} title="Fast-forward only" onClick={() => void runBulk('pull', shown())}>Pull all</button>
            <button class="btn-secondary rm-btn" disabled={bulk().running || !shown().length} onClick={() => void runBulk('open', shown())}>Open all</button>
          </span>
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
    <div class="rm-view">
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
        <button class="btn-secondary" onClick={() => { close(); openModal('repo-picker'); }}>Open…</button>
        <button class="btn-secondary" onClick={() => { close(); openModal('repo-picker', 'clone'); }}>Clone…</button>
        <button class="btn-secondary" onClick={() => { close(); openModal('init-repo'); }}>New…</button>
        <button class="btn-secondary" onClick={close} title="Back to the repository (Esc)">Close</button>
      </header>

      <Show when={bulk().op}>
        {(op) => {
          const c = () => bulkCounts(bulk());
          return (
            <div class="rm-bulk" role="status">
              <div class="lc-row">
                <strong>{OP_LABEL[op()]} all</strong>
                <span class="lc-dim">{c().finished}/{c().total} · {c().done} done{c().failed ? ` · ${c().failed} failed` : ''}{c().skipped ? ` · ${c().skipped} skipped` : ''}</span>
                <span style="margin-left:auto" />
                <Show when={bulk().running} fallback={<button class="btn-secondary rm-btn" onClick={() => dispatch({ type: 'dismiss' })}>Dismiss</button>}>
                  <button class="btn-secondary rm-btn" disabled={bulk().cancelRequested} onClick={() => dispatch({ type: 'cancel' })}>
                    {bulk().cancelRequested ? 'Stopping after this one…' : 'Stop'}
                  </button>
                </Show>
              </div>
              <div class="lc-progress-bar"><div class="lc-progress-fill" style={{ width: `${c().total ? (c().finished / c().total) * 100 : 0}%` }} /></div>
              <ul class="rm-bulk-list">
                <For each={bulk().items.filter(i => i.status !== 'pending')}>
                  {(i) => <li classList={{ failed: i.status === 'failed' }}><span class={`rm-bulk-${i.status}`}>{i.status === 'running' ? '…' : i.status === 'done' ? '✓' : i.status === 'failed' ? '✕' : '–'}</span> {i.name}<Show when={i.message}> — <span class="lc-dim">{i.message}</span></Show></li>}
                </For>
              </ul>
            </div>
          );
        }}
      </Show>

      <div class="rm-colhead" aria-hidden="true">
        <span class="rm-colhead-main">Repository</span>
        <span class="rm-status">
          <span class="rm-branch" title="Current branch">Branch</span>
          <span class="rm-col-changes" title="● Uncommitted changes in the working tree">Changes</span>
          <span class="rm-col-sync" title="↑ commits to push, ↓ commits to pull">Ahead / behind</span>
          <span class="rm-col-fetch">Last fetch</span>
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
        <Section title="Favorites" kind="favorites" repos={favorites()} empty="Star a repository (☆) to keep it here." />
        <Section title="Open" kind="open" repos={openOnly()} empty={openList().length ? 'All open repositories are favorites.' : 'No repository is open.'} />
        <Section title="Recent" kind="recent" repos={recentOnly()} empty="Repositories you open appear here." />

        <Show when={!query().trim() || scannedAll().some(r => view([r]).length > 0)}>
        <section class="rm-section" aria-label="Project folders">
          <header class="rm-section-head">
            <h2 class="rm-section-title">Project folders <span class="lc-dim">{projectFolders().length}</span></h2>
            <span class="rm-section-bulk">
              <Show when={scanning()} fallback={
                <>
                  <button class="btn-secondary rm-btn" onClick={addFolder}>Add folder…</button>
                  <button class="btn-secondary rm-btn" disabled={!projectFolders().length} onClick={rescan}>Rescan</button>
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
              <button class="btn-secondary rm-btn" onClick={() => setEditing({ ws: null })}>{Icon.plus(11)} New workspace</button>
            </span>
          </header>
          <div class="rm-ws-grid">
            <For each={query().trim() ? workspaces().filter(matchesWs) : workspaces()} fallback={<div class="repo-picker-empty">Group repositories you work on together, then open or follow them at once.</div>}>
              {(ws) => (
                <div class="rm-ws-card" classList={{ selected: selectedWs() === ws.id }} style={{ '--ws-color': ws.color ?? 'var(--accent)' }}>
                  <button class="rm-ws-main" onClick={() => setSelectedWs(selectedWs() === ws.id ? null : ws.id)} aria-pressed={selectedWs() === ws.id} title="Show the repositories of this workspace">
                    <span class="rm-ws-icon" aria-hidden="true">{workspaceIcon(ws.icon, 16)}</span>
                    <span class="rm-ws-name">{ws.name}</span>
                    <span class="lc-dim">{ws.repos.length} repositor{ws.repos.length === 1 ? 'y' : 'ies'}</span>
                  </button>
                  <span class="lc-row">
                    <button class="btn-secondary rm-btn" disabled={bulk().running || !ws.repos.length} title={ws.repos.length ? undefined : 'This workspace has no repository yet'} onClick={() => void runBulk('open', wsRepos(ws))}>Open all</button>
                    <button class="btn-secondary rm-btn" onClick={() => setEditing({ ws })}>Edit</button>
                    <button class="btn-secondary rm-btn" onClick={() => void deleteWorkspace(ws)}>Delete</button>
                  </span>
                </div>
              )}
            </For>
          </div>
          <Show when={currentWs()}>
            {(ws) => {
              const cols = workspaceColumns();
              const template = cols.map(c => c.width).join(' ');
              return (
                <div class="rm-ws-overview">
                  <div class="lc-row">
                    <h3 class="rm-section-title">{ws().name}</h3>
                    <span class="rm-section-bulk">
                      <button class="btn-secondary rm-btn" disabled={bulk().running || !ws().repos.length} onClick={() => void runBulk('fetch', wsRepos(ws()))}>Fetch all</button>
                      <button class="btn-secondary rm-btn" disabled={bulk().running || !ws().repos.length} title="Fast-forward only" onClick={() => void runBulk('pull', wsRepos(ws()))}>Pull all</button>
                    </span>
                  </div>
                  <div class="rm-table" role="table" aria-label={`Repositories of ${ws().name}`}>
                    <div class="rm-tr rm-th" role="row" style={{ 'grid-template-columns': template }}>
                      <For each={cols}>{(c) => <span role="columnheader">{c.label}</span>}</For>
                    </div>
                    <For each={ws().repos} fallback={<div class="repo-picker-empty">No repository in this workspace. Use Edit to add some.</div>}>
                      {(r) => {
                        requestSummary(r.path);
                        return (
                          <button class="rm-tr" role="row" style={{ 'grid-template-columns': template }} onClick={() => openOne(r.path).catch(e => toastError(e, `Could not open ${r.name}`))} title={`Open ${r.path}`}>
                            <For each={cols}>{(c) => <span role="cell">{c.render({ repo: r, summary: summaryOf(r.path) })}</span>}</For>
                          </button>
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

      <Show when={editing()}>
        {(e) => (
          <WorkspaceEditor
            workspace={e().ws}
            candidates={candidates()}
            onClose={() => setEditing(null)}
            onSaved={() => { void loadWorkspaces(); }}
          />
        )}
      </Show>
    </div>
  );
}
