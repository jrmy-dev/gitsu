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
import { OnboardingModal } from './components/OnboardingModal';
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
import { initOnboarding } from './stores/onboardingStore';
import { registerGlobalShortcuts } from './shortcuts';
import { exclusive } from './gitActions';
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
      // Under the repository lock, quietly skipped while any other operation runs.
      void exclusive(id, 'auto-fetch', async () => {
        try {
          await invoke('cmd_fetch', { repoId: id, remote: null });
          fetchFailedFor.delete(id);
        } catch (e) {
          // Report once per repo so an offline laptop doesn't get a toast every interval.
          if (!fetchFailedFor.has(id)) {
            fetchFailedFor.add(id);
            toastError(e, 'Auto-fetch failed');
          }
        }
      }, { quiet: true });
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
    // First-run tour only makes sense before the user has any repository open.
    if (openRepos().length === 0) initOnboarding();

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

  return (
    <ErrorBoundary fallback={(err, reset) => <CrashScreen error={err} reset={reset} />}>
    <ConfirmProvider>
      <div class="app-shell">
        <Titlebar />
        <ActionToolbar />
        {/* Operation banners (bisect / merge / rebase in progress) mount here, above the main area. */}
        <BisectBanner />
        <div class="app-main" style="position:relative;overflow:hidden">
          <Sidebar />
          <Show
            when={activeRepoId()}
            fallback={
              <div class="app-empty-state">
                <svg width="48" height="48" viewBox="0 0 32 32" fill="none" style="opacity:0.35">
                  <path d="M16 3c5 0 9 3.6 9 8.5v6c0 1.4-.9 2.5-2.2 2.5H9.2C7.9 20 7 18.9 7 17.5v-6C7 6.6 11 3 16 3z" fill="var(--fg-3)"/>
                  <circle cx="16" cy="11" r="2.4" fill="var(--bg)"/>
                  <path d="M9.5 20v6.5c0 .8.4 1.5 1.2 1.5s1.3-.7 1.3-1.5V20M14 20v8c0 .8.4 1.5 1 1.5s1-.7 1-1.5v-8M18 20v8c0 .8.5 1.5 1 1.5s1-.7 1-1.5v-8M22.5 20v6.5c0 .8.5 1.5 1.3 1.5s1.2-.7 1.2-1.5V20" stroke="var(--fg-3)" stroke-width="1.6" stroke-linecap="round"/>
                </svg>
                <span class="app-empty-title">No repository open</span>
                <span class="app-empty-sub">Open a folder or drop a Git repo here to get started</span>
                <button class="app-empty-btn" onClick={() => openModal('repo-picker')}>Open Repository…</button>
              </div>
            }
          >
            <Show when={!activeRepo()?.missing} fallback={<MissingRepoPanel repo={activeRepo()!} />}>
            <div class="app-center">
              <CommitFilter count={commitCount()} />
              <div class="app-center-body">
                <Graph repoId={activeRepoId()} />
                <Show when={selectedCommitSha() || selectedFilePath()}>
                  <Diff
                    repoId={activeRepoId()}
                    selectedSha={selectedCommitSha()}
                  />
                </Show>
              </div>
            </div>
            <div class="app-right">
              <Staging repoId={activeRepoId() ?? ''} />
            </div>
            </Show>
          </Show>
          <Show when={prPanelOpen()}>
            <PRPanel repoId={activeRepoId()} />
          </Show>
        </div>
        <Show when={terminalOpen()}>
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
        <OnboardingModal />
        <Show when={activeModal()?.name === 'repo-picker'}>
          <RepoPicker onClose={() => closeModal()} />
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
