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
      <div class="rm-row" role="listitem">
        <button class="rm-fav" aria-pressed={isFavorite(rp.repo.path)} title={isFavorite(rp.repo.path) ? 'Remove from favorites' : 'Add to favorites'} onClick={() => toggleFavorite(rp.repo)}>
          {isFavorite(rp.repo.path) ? '★' : '☆'}
        </button>
        <button class="rm-main" onClick={() => openOne(rp.repo.path).catch(e => toastError(e, `Could not open ${rp.repo.name}`))} title={`Open ${rp.repo.path}`}>
          <span class="rm-name">{rp.repo.name}<Show when={isOpen()}><span class="recent-repo-open">open</span></Show></span>
          <span class="rm-path">{middleTruncatePath(rp.repo.path, 70)}</span>
        </button>
        <span class="rm-status">
          <Show when={s()} fallback={<span class="lc-dim">…</span>}>
            {(sum) => (
              <Show when={sum().available} fallback={<span class="rm-missing">Folder not found</span>}>
                <span class="mono rm-branch" title="Current branch">{sum().branch}</span>
                <Show when={sum().dirty}><span class="rm-dirty" title="Changed files">● {sum().changes}</span></Show>
                <Show when={sum().ahead || sum().behind}><span class="mono" title="Ahead / behind upstream">↑{sum().ahead} ↓{sum().behind}</span></Show>
                <span class="lc-dim" title="Last fetch">{formatRelativeSecs(sum().last_fetch)}</span>
              </Show>
            )}
          </Show>
        </span>
        <span class="rm-actions">
          <button class="btn-secondary rm-btn" disabled={!!busyOp() || bulk().running || gone()} title={gone() ? MISSING_FOLDER : undefined} onClick={() => void syncOne(rp.repo, 'fetch')}>{busyOp() === 'fetch' ? 'Fetching…' : 'Fetch'}</button>
          <button class="btn-secondary rm-btn" disabled={!!busyOp() || bulk().running || gone()} title={gone() ? MISSING_FOLDER : 'Fast-forward only'} onClick={() => void syncOne(rp.repo, 'pull')}>{busyOp() === 'pull' ? 'Pulling…' : 'Pull'}</button>
          <button class="btn-secondary rm-btn" title="Show in the file manager" onClick={() => invoke('cmd_reveal_path', { path: rp.repo.path }).catch(e => toastError(e, 'Could not open the folder'))}>Reveal</button>
          <Show when={rp.kind === 'recent'}>
            <button class="btn-secondary rm-btn" title="Remove from recents" onClick={() => { removeRecentRepo(rp.repo.path); setRecent(loadRecentRepos()); }}>×</button>
          </Show>
        </span>
      </div>
    );
  }

  function Section(sp: { title: string; kind: SectionKind; repos: LibraryRepo[]; empty: string; extra?: JSX.Element }) {
    const shown = () => view(sp.repos);
    return (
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
          <For each={shown()} fallback={<div class="repo-picker-empty">{query() ? 'No repository matches the search.' : sp.empty}</div>}>
            {(r) => <Row repo={r} kind={sp.kind} />}
          </For>
        </div>
      </section>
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
        <button class="btn-primary" onClick={close} title="Back to the repository (Esc)">Close</button>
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

      <div class="rm-body">
        <Section title="Favorites" kind="favorites" repos={favorites()} empty="Star a repository (☆) to keep it here." />
        <Section title="Open" kind="open" repos={openList()} empty="No repository is open." />
        <Section title="Recent" kind="recent" repos={recent()} empty="Repositories you open appear here." />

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

        <section class="rm-section" aria-label="Workspaces">
          <header class="rm-section-head">
            <h2 class="rm-section-title">Workspaces <span class="lc-dim">{workspaces().length}</span></h2>
            <span class="rm-section-bulk">
              <button class="btn-secondary rm-btn" onClick={() => setEditing({ ws: null })}>{Icon.plus(11)} New workspace</button>
            </span>
          </header>
          <div class="rm-ws-grid">
            <For each={workspaces()} fallback={<div class="repo-picker-empty">Group repositories you work on together, then open or follow them at once.</div>}>
              {(ws) => (
                <div class="rm-ws-card" classList={{ selected: selectedWs() === ws.id }} style={{ '--ws-color': ws.color ?? 'var(--accent)' }}>
                  <button class="rm-ws-main" onClick={() => setSelectedWs(selectedWs() === ws.id ? null : ws.id)} aria-expanded={selectedWs() === ws.id}>
                    <span class="rm-ws-icon" aria-hidden="true">{workspaceIcon(ws.icon, 16)}</span>
                    <span class="rm-ws-name">{ws.name}</span>
                    <span class="lc-dim">{ws.repos.length} repositor{ws.repos.length === 1 ? 'y' : 'ies'}</span>
                  </button>
                  <span class="lc-row">
                    <button class="btn-secondary rm-btn" disabled={bulk().running || !ws.repos.length} onClick={() => void runBulk('open', wsRepos(ws))}>Open all</button>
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
