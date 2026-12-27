import { createSignal, createEffect, createMemo, onMount, onCleanup, Show, ErrorBoundary } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { listen } from '@tauri-apps/api/event';
import type { HookRun } from './types';
import { Titlebar } from './components/Titlebar';
import { CherryPickPanel } from './components/modals/CherryPickPanel';
import { ApplyPatchModal } from './components/modals/ApplyPatchModal';
import { ActivityPanel } from './components/ActivityPanel';
import { activityOpen, startActivityFeed } from './stores/activityStore';
import { ActionToolbar } from './components/ActionToolbar';
import { StatusBar } from './components/StatusBar';
import { Sidebar } from './components/Sidebar';
import { Graph } from './components/Graph';
import { Diff } from './components/Diff';
import { RangeDiff } from './components/RangeDiff';
import { multiSelected, selectedRange } from './components/graph/selection';
import { WorktreeWipPanel } from './components/graph/WorktreeWipPanel';
import { selectedWorktreeWip } from './components/graph/graphStore';
import { Staging } from './components/Staging';
import { ToastContainer } from './components/ToastContainer';
import { DropMenu } from './components/DropMenu';
import { CommitFilter } from './components/CommitFilter';
import { IntegratedTerminal } from './components/IntegratedTerminal';
import { activeSessionOf, insertPaths, isOverTerminal } from './stores/terminalStore';
import { ConfirmProvider, confirm } from './components/ConfirmDialog';
import { CredentialPromptHost } from './components/CredentialPrompt';
import { listenCredentialRequests } from './stores/credentialPrompts';
import { WelcomeScreen } from './components/WelcomeScreen';
import { BisectBanner } from './components/BisectBanner';
import { RepoManagement } from './components/RepoManagement';
import { managementOpen, setManagementOpen } from './stores/repoLibrary';

// Modals
import { RepoPicker } from './components/modals/RepoPicker';
import { InitRepoModal } from './components/modals/InitRepoModal';
import { CommitDetails } from './components/modals/CommitDetails';
import { NewBranch } from './components/modals/NewBranch';
import { Stash } from './components/modals/Stash';
import { SemanticSearch } from './components/modals/SemanticSearch';
import { BisectModal } from './components/modals/Bisect';
import { PRPanel } from './components/PRPanel';
import { AgentsPanel } from './components/AgentsPanel';
import { agentsPanelOpen, startAgentStatusFeed } from './stores/agentStore';
import { ConflictResolver } from './components/ConflictResolver';
import { SettingsPanel } from './components/SettingsPanel';
import { InteractiveRebaseModal } from './components/InteractiveRebaseModal';
import { WorktreeManager } from './components/WorktreeManager';
import { RepoToolsModals } from './components/repoTools/RepoToolsModals';
import { HostingModals } from './components/hosting/HostingModals';
import { MergeModal } from './components/modals/MergeModal';
import { CherryPickModal } from './components/modals/CherryPickModal';
import { NewTag } from './components/modals/NewTag';
import { StashActions } from './components/modals/StashActions';
import { FileViewPanel } from './components/fileview/FileViewPanel';
import { fileView } from './stores/fileViewStore';
import { CompareRefs, type CompareRefsProps } from './components/modals/CompareRefs';
import { RefDialogs } from './components/modals/RefDialogs';
import { RepoSettingsDialog } from './components/modals/RepoSettingsDialog';
import { LogsModal } from './components/modals/LogsModal';
import { CommitTemplateModal } from './components/modals/CommitTemplateModal';
import { SidebarSectionsModal } from './components/modals/SidebarSectionsModal';
import { WhatsNew, type WhatsNewProps } from './components/modals/WhatsNew';
import { UpdateBanner } from './components/UpdateBanner';
import { scheduleUpdateChecks } from './stores/updateStore';
import { loadRepoSettings } from './stores/repoSettings';
import { MissingRepoPanel } from './components/MissingRepo';
import { Splitter } from './components/Splitter';
import { panelSizes, setPanelSize, savePanelSizes, resetPanelSize, hiddenPanels } from './stores/layoutStore';
import { applyStoredZoom } from './stores/zoomStore';
import { CommandPalette } from './components/CommandPalette';
import { ShortcutOverlay } from './components/modals/ShortcutOverlay';
import { AIHost } from './components/ai/AIHost';
import './actions/appActions';
import { showUpgradeNotices } from './actions/notices';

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
  getActiveRepo,
  openRepo,
  initRepos,
  commitCount,
  openRepos,
  setOpenRepos,
  setRepoVersion,
  notifyRepoChanged,
  adoptRepo,
  guardWindowClose,
  type ManagedRepo,
} from './stores/repoStore';
import { registerGlobalShortcuts } from './shortcuts';
import { isRepoBusy } from './gitActions';
import { errorMessage, toastError } from './utils/errorHandler';
import { createInFlightGuard, repoStatusChanged } from './utils/shellUtils';
import { showToast } from './components/Toast';

export type ViewId = 'main' | 'details' | 'ai' | 'repo' | 'empty' | 'loading' | 'workspace';
export type DiffMode = 'inline' | 'split';

/** Repositories the file watcher cannot cover are polled this often while focused. */
const STATUS_POLL_MS = 5000;
/** Safety net behind the watcher (missed events, network drives). */
const SLOW_POLL_MS = 60000;
const FOCUS_DEBOUNCE_MS = 250;

interface WatchState { repo_id: string; watching: boolean; reason: string | null }
/** `own`: only a Gitsu operation changed it; its caller already reloaded the active tab. */
interface RepoChangedEvent { repo_id: string; repo: ManagedRepo; own?: boolean }
interface LaunchResult { path: string; repo: ManagedRepo | null; error: string | null; clone_url: string | null; open_path: string | null }

/** Repositories opened with `gitsu <path>` (at startup or from a second launch). */
async function takeLaunchRequests(): Promise<void> {
  let results: LaunchResult[];
  try {
    results = await invoke<LaunchResult[]>('cmd_take_launch_requests');
  } catch {
    return;
  }
  for (const r of results) {
    if (r.open_path) {
      // A link never opens a repository by itself: opening can run the repository's configuration.
      const name = r.open_path.split(/[\/]/).filter(Boolean).pop() ?? r.open_path;
      const ok = await confirm({
        title: `Open repository “${name}”?`,
        message: 'A gitsu:// link asks Gitsu to open this folder. Only continue if you trust where the link came from.',
        detail: r.open_path,
        confirmLabel: 'Open',
        warn: true,
      });
      if (ok) {
        try { await openRepo(r.open_path); } catch (e) { showToast('Could not open the repository', 'error', errorMessage(e)); }
      }
    } else if (r.clone_url) {
      // A link never clones by itself: the clone dialog shows the URL and asks for the destination.
      openModal('repo-picker', { tab: 'clone', cloneUrl: r.clone_url });
    } else if (r.repo) {
      adoptRepo(r.repo);
      notifyRepoChanged();
    } else {
      showToast('Could not open the requested repository or link', 'error', r.error ?? r.path);
    }
  }
}

// A status over a slow share (WSL's 9P) can take longer than the poll interval.
const statusPollGuard = createInFlightGuard();

/** Lightweight status poll: only bumps repoVersion (full reload of views) when something changed. */
async function pollActiveRepoStatus(): Promise<void> {
  const id = activeRepoId();
  if (!id) return;
  await statusPollGuard(id, async () => {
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
  });
}

export default function App() {
  const [dropActive, setDropActive] = createSignal(false);

  let unlistenDrop: (() => void) | undefined;
  let unlistenHooks: (() => void) | undefined;
  let unlistenCredentials: (() => void) | undefined;
  let unlistenRepoChanged: (() => void) | undefined;
  let unlistenLaunch: (() => void) | undefined;
  let unlistenClose: (() => void) | undefined;
  let disposed = false;
  let unlistenActivity: (() => void) | undefined;
  onCleanup(() => { disposed = true; unlistenDrop?.(); unlistenHooks?.(); unlistenCredentials?.(); unlistenRepoChanged?.(); unlistenLaunch?.(); unlistenClose?.(); unlistenActivity?.(); });
  onCleanup(registerGlobalShortcuts());
  onCleanup(scheduleUpdateChecks());

  // ── File watchers (one per open tab), refresh on focus, fallback polling ───
  const [watchStates, setWatchStates] = createSignal<Record<string, WatchState>>({});
  const reportedWatchFailures = new Set<string>();
  let watchSeq = 0;
  const watchedIds = createMemo(() => openRepos().filter(r => !r.missing).map(r => r.id).sort().join('|'));
  createEffect(() => {
    const ids = watchedIds() ? watchedIds().split('|') : [];
    const seq = ++watchSeq;
    invoke<WatchState[]>('cmd_set_watched_repos', { repoIds: ids })
      .then((states) => {
        if (seq !== watchSeq) return;
        setWatchStates(Object.fromEntries(states.map(s => [s.repo_id, s])));
        for (const s of states) {
          if (s.watching || reportedWatchFailures.has(s.repo_id)) continue;
          reportedWatchFailures.add(s.repo_id);
          const name = openRepos().find(r => r.id === s.repo_id)?.name ?? 'repository';
          showToast('Live refresh unavailable', 'warn', `${name} · checked every 5 s while it is the active tab`, s.reason ?? undefined);
        }
      })
      .catch(() => { if (seq === watchSeq) setWatchStates({}); });
  });
  const watched = (id: string) => !!watchStates()[id]?.watching;

  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  const onFocus = () => {
    clearTimeout(focusTimer);
    focusTimer = setTimeout(() => { if (activeRepoId()) notifyRepoChanged(); }, FOCUS_DEBOUNCE_MS);
  };
  window.addEventListener('focus', onFocus);
  const visible = () => document.visibilityState === 'visible';
  const pollTimer = setInterval(() => {
    const id = activeRepoId();
    if (id && !watched(id) && document.hasFocus() && visible()) void pollActiveRepoStatus();
  }, STATUS_POLL_MS);
  const slowPollTimer = setInterval(() => { if (visible()) void pollActiveRepoStatus(); }, SLOW_POLL_MS);
  onCleanup(() => {
    window.removeEventListener('focus', onFocus);
    clearTimeout(focusTimer);
    clearInterval(pollTimer);
    clearInterval(slowPollTimer);
  });

  // Repository settings of the active tab (skip hooks, pull mode, signing overrides).
  createEffect(() => {
    const id = activeRepoId();
    if (id) void loadRepoSettings(id).catch(() => {});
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
      if (!document.querySelector('.modal-backdrop:not(.motion-ghost)')) closeModal();
      return;
    }
    if (managementOpen()) { setManagementOpen(false); return; }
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
    applyStoredZoom();
    await loadAppSettings();
    await initRepos();
    showUpgradeNotices(appSettings().key_bindings ?? {});

    // Release notes once after an update (the backend remembers the last version shown).
    invoke<string | null>('cmd_take_whats_new')
      .then((since) => { if (since && !activeModal()) openModal('whats-new', { since } satisfies WhatsNewProps); })
      .catch(() => {});

    try {
      const unlisten = await getCurrentWebviewWindow().onDragDropEvent((event) => {
        const p = event.payload;
        if (p.type === 'enter' || p.type === 'over') setDropActive(!isOverTerminal(p.position));
        else if (p.type === 'leave') setDropActive(false);
        else if (p.type === 'drop') {
          setDropActive(false);
          if (!p.paths?.length) return;
          // Over the terminal a drop types the quoted paths instead of opening repositories.
          const session = isOverTerminal(p.position) ? activeSessionOf(activeRepoId()) : null;
          if (session) insertPaths(session.id, p.paths);
          else void openDropped(p.paths);
        }
      });
      if (disposed) unlisten(); else unlistenDrop = unlisten;
    } catch {
      // Not running inside Tauri (tests / plain browser) — drag & drop simply unavailable.
    }

    void startAgentStatusFeed();
    void startActivityFeed().then(stop => { if (disposed) stop(); else unlistenActivity = stop; });

    try {
      const unlisten = await guardWindowClose(getCurrentWebviewWindow());
      if (disposed) unlisten(); else unlistenClose = unlisten;
    } catch {
      // Not running inside Tauri: there is no window close to guard.
    }

    try {
      // A failed pre-hook already fails its operation (with the output); a failed post-hook
      // (post-commit, post-checkout…) does not, so it is reported here.
      const unlisten = await listen<HookRun>('hook-run', (event) => {
        const run = event.payload;
        if (run.success || run.blocking) return;
        const repoName = run.repo_path.split(/[\\/]/).filter(Boolean).pop() ?? run.repo_path;
        const reason = run.exit_code === null ? 'could not run' : `exit code ${run.exit_code}`;
        showToast(`The ${run.hook} hook failed`, 'warn', `${repoName} · ${reason}`, run.output || undefined);
      });
      if (disposed) unlisten(); else unlistenHooks = unlisten;
    } catch {
      // Not running inside Tauri.
    }

    try {
      // The watcher only emits when the status or the refs really changed.
      const unlisten = await listen<RepoChangedEvent>('repo-changed', (event) => {
        const { repo_id, repo, own } = event.payload;
        if (!openRepos().some(r => r.id === repo_id)) return;
        setOpenRepos(prev => prev.map(r => (r.id === repo_id ? repo : r)));
        if (activeRepoId() === repo_id && !own) setRepoVersion(v => v + 1);
      });
      if (disposed) unlisten(); else unlistenRepoChanged = unlisten;
    } catch {
      // Not running inside Tauri.
    }

    try {
      const unlisten = await listen('launch-request', () => { void takeLaunchRequests(); });
      if (disposed) unlisten(); else unlistenLaunch = unlisten;
    } catch {
      // Not running inside Tauri.
    }
    // A path given at startup was opened before the listener existed.
    void takeLaunchRequests();

    try {
      // Credentials / trust questions from a running fetch, pull, push or clone.
      const unlisten = await listenCredentialRequests();
      if (disposed) unlisten(); else unlistenCredentials = unlisten;
    } catch {
      // Not running inside Tauri.
    }
  });

  const activeRepo = () => openRepos().find(r => r.id === activeRepoId()) ?? null;

  // ── Resizable panels (sizes persisted by layoutStore) ─────────────────────
  let mainEl!: HTMLDivElement;
  let centerBodyEl: HTMLDivElement | undefined;
  const px = (v: number | null) => (v == null ? undefined : `${v}px`);
  const rectOf = (sel: string, root: ParentNode | undefined = mainEl) => root?.querySelector(sel)?.getBoundingClientRect();
  // With several commits selected the details panel would describe only one of them.
  const multiOnly = () => multiSelected().length > 1 && !fileView() && !selectedFilePath() && !selectedWorktreeWip() && !selectedRange();
  const showDiff = () => !multiOnly() && !!(selectedCommitSha() || selectedFilePath() || fileView());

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
          // The welcome screen and a missing folder have nothing to show in the sidebar: its column and splitter collapse too.
          classList={{ 'sidebar-hidden': hiddenPanels().sidebar || !getActiveRepo() || !!getActiveRepo()?.missing, 'right-hidden': hiddenPanels().right }}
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
            <main class="app-center" aria-label="Repository">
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
                    max={() => (centerBodyEl?.clientHeight ?? 600) - 204}
                    onResize={(v) => setPanelSize('graphSplit', v / Math.max(1, centerBodyEl?.clientHeight ?? 1))}
                    onCommit={savePanelSizes}
                    onReset={() => resetPanelSize('graphSplit')}
                  />
                  <Show when={fileView()} fallback={
                    <Show when={selectedWorktreeWip()} fallback={
                      <Show when={selectedRange()} fallback={
                        <Diff
                          repoId={activeRepoId()}
                          selectedSha={selectedCommitSha()}
                        />
                      }>
                        {(range) => <RangeDiff repoId={activeRepoId()} range={range()} />}
                      </Show>
                    }>
                      {(w) => <WorktreeWipPanel wip={w()} />}
                    </Show>
                  }>
                    {(view) => <FileViewPanel view={view()} />}
                  </Show>
                </Show>
              </div>
            </main>
            <aside class="app-right" aria-label="Changes">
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
            </aside>
            </Show>
          </Show>
          <Show when={prPanelOpen()}>
            <PRPanel repoId={activeRepoId()} />
          </Show>
          <Show when={agentsPanelOpen()}>
            <AgentsPanel repoId={activeRepoId()} />
          </Show>
          <Show when={managementOpen()}>
            <RepoManagement />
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
          {/* Sessions live in terminalStore: switching tabs switches to that repository's sessions. */}
          <IntegratedTerminal repoId={activeRepoId()} />
        </Show>
        <Show when={activityOpen()}>
          <ActivityPanel />
        </Show>
        <UpdateBanner />
        <StatusBar />
        <Show when={dropActive()}>
          <div class="app-drop-overlay">
            <div class="app-drop-card">Drop a folder to open it as a repository</div>
          </div>
        </Show>
        {/* Modals, overlays, toasts */}
        <ToastContainer />
        <DropMenu />
        <CredentialPromptHost />
        <Show when={activeModal()?.name === 'repo-picker'}>
          <RepoPicker
            onClose={() => closeModal()}
            initialTab={activeModal()?.props === 'clone' || (activeModal()?.props as { tab?: string } | undefined)?.tab === 'clone' ? 'clone' : 'open'}
            initialFilter={(activeModal()?.props as { filter?: string } | undefined)?.filter}
            initialCloneUrl={(activeModal()?.props as { cloneUrl?: string } | undefined)?.cloneUrl}
          />
        </Show>
        {/* Keyed on the modal state: reopening the palette in another mode starts fresh. */}
        <Show when={activeModal()?.name === 'palette' && activeModal()} keyed>
          {(_state) => <CommandPalette />}
        </Show>
        <Show when={activeModal()?.name === 'shortcuts'}>
          <ShortcutOverlay />
        </Show>
        <Show when={activeModal()?.name === 'init-repo'}>
          <InitRepoModal />
        </Show>
        {/* Repo-bound modals mount only with an open repository (keyed: one instance per repo). */}
        <Show when={activeModal()?.name === 'commit-details' && activeRepoId()} keyed>
          {(id) => <CommitDetails sha={activeModal()?.props as string} repoId={id} onClose={() => closeModal()} />}
        </Show>
        <Show when={activeModal()?.name === 'compare' && activeRepoId()} keyed>
          {(id) => <CompareRefs repoId={id} refs={activeModal()?.props as CompareRefsProps} />}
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
        <Show when={activeModal()?.name === 'apply-patch' && activeRepoId()} keyed>
          <ApplyPatchModal />
        </Show>
        <Show when={activeModal()?.name === 'cherry-pick-sequence' && activeRepoId()} keyed>
          <CherryPickPanel />
        </Show>
        <Show when={activeModal()?.name === 'cherry-pick'}>
          <CherryPickModal />
        </Show>
        <Show when={activeModal()?.name === 'new-tag'}>
          <NewTag />
        </Show>
        <AIHost />
        <Show when={activeModal()?.name === 'add-worktree' && activeRepoId()} keyed>
          {(id) => <WorktreeManager repoId={id} onClose={() => closeModal()} />}
        </Show>
        <Show when={activeModal()?.name === 'logs'}>
          <LogsModal />
        </Show>
        <Show when={activeModal()?.name === 'commit-template' && (activeModal()?.props as string | undefined)} keyed>
          {(id) => <CommitTemplateModal repoId={id} />}
        </Show>
        <Show when={activeModal()?.name === 'sidebar-sections'}>
          <SidebarSectionsModal />
        </Show>
        <Show when={activeModal()?.name === 'whats-new'}>
          <WhatsNew {...((activeModal()?.props ?? {}) as WhatsNewProps)} />
        </Show>
        <Show when={activeModal()?.name === 'repo-settings' && (activeModal()?.props as string | undefined)} keyed>
          {(id) => <RepoSettingsDialog repoId={id} />}
        </Show>
        <RefDialogs />
        <RepoToolsModals />
        <HostingModals />
      </div>
    </ConfirmProvider>
    </ErrorBoundary>
  );
}

/** Last-resort fallback when a render error escapes every component. */
function CrashScreen(props: { error: unknown; reset: () => void }) {
  const [copied, setCopied] = createSignal(false);
  const details = () => (props.error instanceof Error && props.error.stack ? props.error.stack : errorMessage(props.error, 'Unknown error'));
  const copyDetails = async () => {
    try {
      await navigator.clipboard.writeText(details());
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard unavailable: the text stays selectable */ }
  };
  return (
    <div class="app-crash" role="alert">
      <div class="app-crash-card">
        <h2 class="app-crash-title">Something went wrong</h2>
        <p class="app-crash-sub">Gitsu hit an unexpected error. Your repositories are not affected.</p>
        <pre class="app-crash-detail">{errorMessage(props.error, 'Unknown error')}</pre>
        <div class="app-crash-actions">
          <button class="btn-secondary" style="margin-right:auto" onClick={() => void copyDetails()}>{copied() ? 'Copied' : 'Copy details'}</button>
          <button class="btn-secondary" onClick={() => props.reset()}>Try again</button>
          <button class="btn-primary" onClick={() => window.location.reload()}>Reload Gitsu</button>
        </div>
      </div>
    </div>
  );
}
