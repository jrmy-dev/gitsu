import { createSignal, createEffect, createMemo, onMount, onCleanup, Show, ErrorBoundary } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { Titlebar } from './components/Titlebar';
import { ActionToolbar } from './components/ActionToolbar';
import { StatusBar } from './components/StatusBar';
import { Sidebar } from './components/Sidebar';
import { Graph } from './components/Graph';
import { Diff } from './components/Diff';
import { Staging } from './components/Staging';
import { ToastContainer } from './components/ToastContainer';
import { RadialMenu } from './components/RadialMenu';
import { CommitFilter } from './components/CommitFilter';
import { IntegratedTerminal } from './components/IntegratedTerminal';
import { ConfirmProvider } from './components/ConfirmDialog';
import { WelcomeScreen } from './components/WelcomeScreen';
import { BisectBanner } from './components/BisectBanner';

// Modals
import { RepoPicker } from './components/modals/RepoPicker';
import { CommitDetails } from './components/modals/CommitDetails';
import { AISettings } from './components/modals/AISettings';
import { NewBranch } from './components/modals/NewBranch';
import { Stash } from './components/modals/Stash';
import { SemanticSearch } from './components/modals/SemanticSearch';
import { BisectModal } from './components/modals/Bisect';
import { PRPanel } from './components/PRPanel';
import { ConflictResolver } from './components/ConflictResolver';
import { SettingsPanel } from './components/SettingsPanel';
import { InteractiveRebaseModal } from './components/InteractiveRebaseModal';
import { WorktreeManager } from './components/WorktreeManager';
import { MergeModal } from './components/modals/MergeModal';
import { CherryPickModal } from './components/modals/CherryPickModal';
import { NewTag } from './components/modals/NewTag';
import { StashActions } from './components/modals/StashActions';
import { FileAtCommit, type FileAtCommitProps } from './components/modals/FileAtCommit';
import { CompareRefs, type CompareRefsProps } from './components/modals/CompareRefs';
import { MissingRepoPanel } from './components/MissingRepo';
import { Splitter } from './components/Splitter';
import { panelSizes, setPanelSize, savePanelSizes, resetPanelSize } from './stores/layoutStore';

import {
  terminalOpen,
  prPanelOpen,
  setPrPanelOpen,
  activeModal,
  loadAppSettings,
  closeModal,
  openModal,
  appSettings,
} from './stores/appStore';
import {
  selectedCommitSha,
  selectedFilePath,
  activeRepoId,
  openRepo,
  initRepos,
  commitCount,
  openRepos,
  setOpenRepos,
  setRepoVersion,
  notifyRepoChanged,
  type ManagedRepo,
} from './stores/repoStore';
import { registerGlobalShortcuts } from './shortcuts';
import { isRepoBusy } from './gitActions';
import { errorMessage, toastError } from './utils/errorHandler';
import { repoStatusChanged } from './utils/shellUtils';
import { showToast } from './components/Toast';

export type ViewId = 'main' | 'details' | 'ai' | 'repo' | 'empty' | 'loading' | 'workspace';
export type DiffMode = 'inline' | 'split';

const STATUS_POLL_MS = 5000;
const FOCUS_DEBOUNCE_MS = 250;

/** Lightweight status poll: only bumps repoVersion (full reload of views) when something changed. */
async function pollActiveRepoStatus(): Promise<void> {
  const id = activeRepoId();
  if (!id) return;
  let updated: ManagedRepo;
  try {
    updated = await invoke<ManagedRepo>('cmd_refresh_repo_status', { repoId: id });
  } catch {
    return;
  }
  const before = openRepos().find(r => r.id === id);
  if (!before) return;
  setOpenRepos(prev => prev.map(r => (r.id === id ? updated : r)));
  if (activeRepoId() === id && repoStatusChanged(before, updated)) setRepoVersion(v => v + 1);
}

export default function App() {
  const [dropActive, setDropActive] = createSignal(false);

  let unlistenDrop: (() => void) | undefined;
  let disposed = false;
  onCleanup(() => { disposed = true; unlistenDrop?.(); });
  onCleanup(registerGlobalShortcuts());

  // ── Refresh on focus + light periodic polling while focused ───────────────
  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  const onFocus = () => {
    clearTimeout(focusTimer);
    focusTimer = setTimeout(() => { if (activeRepoId()) notifyRepoChanged(); }, FOCUS_DEBOUNCE_MS);
  };
  window.addEventListener('focus', onFocus);
  const pollTimer = setInterval(() => {
    if (document.hasFocus() && document.visibilityState === 'visible') void pollActiveRepoStatus();
  }, STATUS_POLL_MS);
  onCleanup(() => {
    window.removeEventListener('focus', onFocus);
    clearTimeout(focusTimer);
    clearInterval(pollTimer);
  });

  // ── Auto-fetch (Settings > General); 0 disables it ────────────────────────
  const fetchFailedFor = new Set<string>();
  // Memo: saving any other setting must not restart the timer.
  const fetchSecs = createMemo(() => appSettings().auto_fetch_interval_secs);
  createEffect(() => {
    const secs = fetchSecs();
    const id = activeRepoId();
    if (!id || !secs || secs <= 0) return;
    const timer = setInterval(() => {
      if (activeRepoId() !== id) return;
      // Skipped while the user runs an operation, but deliberately not under the UI lock:
      // a background fetch must never make the user's own commit or checkout refuse to
      // start. The backend's per-repository lock already serializes the two.
      if (isRepoBusy(id)) return;
      invoke('cmd_fetch', { repoId: id, remote: null })
        .then(() => {
          fetchFailedFor.delete(id);
          notifyRepoChanged();
        })
        .catch((e) => {
          // Report once per repo so an offline laptop doesn't get a toast every interval.
          if (!fetchFailedFor.has(id)) {
            fetchFailedFor.add(id);
            toastError(e, 'Auto-fetch failed');
          }
        });
    }, Math.max(30, secs) * 1000);
    onCleanup(() => clearInterval(timer));
  });

  // ── Escape closes the topmost overlay ─────────────────────────────────────
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    // Escape belongs to the shell (vim, less...) while the terminal has focus.
    if ((e.target as HTMLElement | null)?.closest?.('.terminal-panel')) return;
    if (activeModal()) {
      // ModalFrame closes itself; only close modals that don't use it.
      if (!document.querySelector('.modal-backdrop')) closeModal();
      return;
    }
    if (prPanelOpen()) setPrPanelOpen(false);
  };
  window.addEventListener('keydown', onKeyDown);
  onCleanup(() => window.removeEventListener('keydown', onKeyDown));

  async function openDropped(paths: string[]) {
    for (const path of paths) {
      try {
        const repo = await openRepo(path);
        if (activeModal()?.name === 'repo-picker') closeModal();
        showToast(`Opened ${repo.name}`, 'success');
      } catch (e) {
        toastError(e, `Could not open ${path}`);
      }
    }
  }

  onMount(async () => {
    await loadAppSettings();
    await initRepos();

    try {
      const unlisten = await getCurrentWebviewWindow().onDragDropEvent((event) => {
        const p = event.payload;
        if (p.type === 'enter' || p.type === 'over') setDropActive(true);
        else if (p.type === 'leave') setDropActive(false);
        else if (p.type === 'drop') {
          setDropActive(false);
          if (p.paths?.length) void openDropped(p.paths);
        }
      });
      if (disposed) unlisten(); else unlistenDrop = unlisten;
    } catch {
      // Not running inside Tauri (tests / plain browser) — drag & drop simply unavailable.
    }
  });

  const activeRepo = () => openRepos().find(r => r.id === activeRepoId()) ?? null;

  // ── Resizable panels (sizes persisted by layoutStore) ─────────────────────
  let mainEl!: HTMLDivElement;
  let centerBodyEl: HTMLDivElement | undefined;
  const px = (v: number | null) => (v == null ? undefined : `${v}px`);
  const rectOf = (sel: string, root: ParentNode | undefined = mainEl) => root?.querySelector(sel)?.getBoundingClientRect();
  const showDiff = () => !!(selectedCommitSha() || selectedFilePath());

  return (
    <ErrorBoundary fallback={(err, reset) => <CrashScreen error={err} reset={reset} />}>
    <ConfirmProvider>
      <div class="app-shell" style={{ '--terminal-h': px(panelSizes().terminal) }}>
        <Titlebar />
        <ActionToolbar />
        {/* Operation banners (bisect / merge / rebase in progress) mount here, above the main area. */}
        <BisectBanner />
        <div
          class="app-main"
          ref={mainEl}
          style={{ position: 'relative', overflow: 'hidden', '--sidebar-w': px(panelSizes().sidebar), '--right-w': px(panelSizes().right) }}
        >
          <Sidebar />
          <Splitter
            axis="x"
            class="split-sidebar"
            label="Resize sidebar"
            measure={() => rectOf(':scope > .sidebar')?.width ?? 252}
            min={180}
            max={() => Math.min(480, window.innerWidth * 0.28)}
            onResize={(v) => setPanelSize('sidebar', v)}
            onCommit={savePanelSizes}
            onReset={() => resetPanelSize('sidebar')}
          />
          <Show
            when={activeRepoId()}
            fallback={<WelcomeScreen />}
          >
            <Show when={!activeRepo()?.missing} fallback={<MissingRepoPanel repo={activeRepo()!} />}>
            <div class="app-center">
              <CommitFilter count={commitCount()} />
              <div
                class="app-center-body"
                classList={{ 'has-diff': showDiff() }}
                ref={centerBodyEl}
                style={{ '--graph-split': panelSizes().graphSplit == null ? undefined : String(panelSizes().graphSplit) }}
              >
                <Graph repoId={activeRepoId()} />
                <Show when={showDiff()}>
                  <Splitter
                    axis="y"
                    class="split-graph"
                    label="Resize graph and diff"
                    measure={() => rectOf(':scope > .gr', centerBodyEl)?.height ?? 300}
                    min={120}
                    max={() => (centerBodyEl?.clientHeight ?? 600) - 140}
                    onResize={(v) => setPanelSize('graphSplit', v / Math.max(1, centerBodyEl?.clientHeight ?? 1))}
                    onCommit={savePanelSizes}
                    onReset={() => resetPanelSize('graphSplit')}
                  />
                  <Diff
                    repoId={activeRepoId()}
                    selectedSha={selectedCommitSha()}
                  />
                </Show>
              </div>
            </div>
            <div class="app-right">
              <Splitter
                axis="x"
                invert
                class="split-right"
                label="Resize changes panel"
                measure={() => rectOf(':scope > .app-right')?.width ?? 340}
                min={260}
                max={() => Math.min(640, window.innerWidth * 0.34)}
                onResize={(v) => setPanelSize('right', v)}
                onCommit={savePanelSizes}
                onReset={() => resetPanelSize('right')}
              />
              <Staging repoId={activeRepoId() ?? ''} />
            </div>
            </Show>
          </Show>
          <Show when={prPanelOpen()}>
            <PRPanel repoId={activeRepoId()} />
          </Show>
        </div>
        <Show when={terminalOpen()}>
          <Splitter
            axis="y"
            invert
            class="split-terminal"
            label="Resize terminal"
            measure={() => document.querySelector('.terminal-panel')?.getBoundingClientRect().height ?? 280}
            min={120}
            max={() => window.innerHeight * 0.7}
            onResize={(v) => setPanelSize('terminal', v)}
            onCommit={savePanelSizes}
            onReset={() => resetPanelSize('terminal')}
          />
          {/* Keyed on the repo so the shell always starts in the active repository. */}
          <Show when={activeRepoId() ?? 'none'} keyed>
            {(id) => <IntegratedTerminal repoId={id === 'none' ? null : id} />}
          </Show>
        </Show>
        <StatusBar />
        <Show when={dropActive()}>
          <div class="app-drop-overlay">
            <div class="app-drop-card">Drop a folder to open it as a repository</div>
          </div>
        </Show>
        {/* Modals, overlays, toasts */}
        <ToastContainer />
        <RadialMenu />
        <Show when={activeModal()?.name === 'repo-picker'}>
          <RepoPicker onClose={() => closeModal()} initialTab={activeModal()?.props === 'clone' ? 'clone' : 'open'} />
        </Show>
        {/* Repo-bound modals mount only with an open repository (keyed: one instance per repo). */}
        <Show when={activeModal()?.name === 'commit-details' && activeRepoId()} keyed>
          {(id) => <CommitDetails sha={activeModal()?.props as string} repoId={id} onClose={() => closeModal()} />}
        </Show>
        <Show when={activeModal()?.name === 'file-at-commit' && activeRepoId()} keyed>
          {(id) => <FileAtCommit repoId={id} target={activeModal()?.props as FileAtCommitProps} />}
        </Show>
        <Show when={activeModal()?.name === 'compare' && activeRepoId()} keyed>
          {(id) => <CompareRefs repoId={id} refs={activeModal()?.props as CompareRefsProps} />}
        </Show>
        <Show when={activeModal()?.name === 'ai-settings'}>
          <AISettings onClose={() => closeModal()} />
        </Show>
        <Show when={activeModal()?.name === 'new-branch'}>
          <NewBranch />
        </Show>
        <Show when={activeModal()?.name === 'stash'}>
          <Stash />
        </Show>
        <Show when={activeModal()?.name === 'stash-actions'}>
          <StashActions />
        </Show>
        <Show when={activeModal()?.name === 'search'}>
          <SemanticSearch />
        </Show>
        <Show when={activeModal()?.name === 'bisect'}>
          <BisectModal />
        </Show>
        <Show when={activeModal()?.name === 'conflicts'}>
          <ConflictResolver />
        </Show>
        <Show when={activeModal()?.name === 'settings'}>
          <SettingsPanel />
        </Show>
        <Show when={activeModal()?.name === 'rebase' && activeRepoId()} keyed>
          {(id) => <InteractiveRebaseModal repoId={id} onClose={() => closeModal()} />}
        </Show>
        <Show when={activeModal()?.name === 'merge'}>
          <MergeModal />
        </Show>
        <Show when={activeModal()?.name === 'cherry-pick'}>
          <CherryPickModal />
        </Show>
        <Show when={activeModal()?.name === 'new-tag'}>
          <NewTag />
        </Show>
        <Show when={activeModal()?.name === 'add-worktree' && activeRepoId()} keyed>
          {(id) => <WorktreeManager repoId={id} onClose={() => closeModal()} />}
        </Show>
      </div>
    </ConfirmProvider>
    </ErrorBoundary>
  );
}

/** Last-resort fallback when a render error escapes every component. */
function CrashScreen(props: { error: unknown; reset: () => void }) {
  return (
    <div class="app-crash" role="alert">
      <div class="app-crash-card">
        <h2 class="app-crash-title">Something went wrong</h2>
        <p class="app-crash-sub">Gitsu hit an unexpected error. Your repositories are not affected.</p>
        <pre class="app-crash-detail">{errorMessage(props.error, 'Unknown error')}</pre>
        <div class="app-crash-actions">
          <button class="btn-secondary" onClick={() => props.reset()}>Try again</button>
          <button class="btn-primary" onClick={() => window.location.reload()}>Reload Gitsu</button>
        </div>
      </div>
    </div>
  );
}
