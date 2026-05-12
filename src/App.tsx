import { createSignal, createResource, createEffect, onMount, onCleanup, Show } from 'solid-js';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { open } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { Titlebar } from './components/Titlebar';
import { ActionToolbar } from './components/ActionToolbar';
import { StatusBar } from './components/StatusBar';
import { Sidebar } from './components/Sidebar';
import { Graph } from './components/Graph';
import { GraphToolbar } from './components/GraphToolbar';
import { Diff } from './components/Diff';
import { Staging } from './components/Staging';
import { ToastContainer, showToast } from './components/Toast';
import type { ConflictFile, RepoInfo } from './types';
import { ConflictResolver } from './components/ConflictResolver';
import { ProviderSettings } from './components/ProviderSettings';
import { GitProfileManager } from './components/GitProfileManager';
import { WorkspaceManager } from './components/WorkspaceManager';
import { AggregatedGraph } from './components/AggregatedGraph';
import { InteractiveRebaseModal } from './components/InteractiveRebaseModal';
import { PullRequestPanel } from './components/PullRequestPanel';
import { BisectUI } from './components/BisectUI';
import { initWorkspaces } from './stores/workspaceStore';
import { openRepo as storeOpenRepo, initRepos, getActiveRepo } from './stores/repoStore';
import { loadSettings } from './stores/settingsStore';
import { initOnboarding } from './stores/onboardingStore';
import { useActiveRepo } from './hooks/useActiveRepo';
import { SettingsPanel } from './components/SettingsPanel';
import { ConfirmProvider } from './components/ConfirmDialog';
import { OnboardingModal } from './components/OnboardingModal';
import { parseProviderInfo } from './utils/gitUtils';

import { IntegratedTerminal } from './components/IntegratedTerminal';
import { WorktreeManager } from './components/WorktreeManager';
import { SubmoduleManager } from './components/SubmoduleManager';

// Modal imports
import { RepoPicker } from './components/modals/RepoPicker';
import { CommitDetails } from './components/modals/CommitDetails';
import { AISettings } from './components/modals/AISettings';

export type ViewId = 'main' | 'details' | 'ai' | 'repo' | 'empty' | 'loading' | 'workspace';
export type DiffMode = 'inline' | 'split';

export default function App() {
  const { state, bump, refreshKey } = useActiveRepo();

  const [selectedSha, setSelectedSha] = createSignal<string | null>(null);
  const [view, setView] = createSignal<ViewId>('empty');
  const [diffMode, setDiffMode] = createSignal<DiffMode>('inline');
  const [filter, setFilter] = createSignal('');
  const [commitCount, setCommitCount] = createSignal(0);
  const [showPR, setShowPR] = createSignal(false);
  const [gitHubInfo, setGitHubInfo] = createSignal<{ owner: string; name: string } | null>(null);

  // Sync view avec l'état des repos
  createEffect(() => {
    const hasActive = !!getActiveRepo();
    if (hasActive && view() === 'empty') setView('main');
    else if (!hasActive && view() === 'main') setView('empty');
  });

  // Derive repoInfo from active repo data (branches give us current branch)
  const repoInfo = (): RepoInfo | null => {
    const repo = getActiveRepo();
    if (!repo) return null;
    return { path: repo.path, name: repo.name, branch: repo.branch };
  };

  const activeRepoId = () => getActiveRepo()?.id ?? null;

  createEffect(() => { activeRepoId(); setSelectedSha(null); });

  // Detect GitHub repo info from remotes
  createEffect(() => {
    const id = activeRepoId();
    if (!id) {
      setGitHubInfo(null);
      return;
    }
    invoke<Array<[string, string]>>('cmd_list_remotes', { repoId: id })
      .then((remotes) => {
        for (const [_name, url] of remotes) {
          const info = parseProviderInfo(url);
          if (info?.provider === 'github') {
            setGitHubInfo({ owner: info.owner, name: info.name });
            return;
          }
        }
        setGitHubInfo(null);
      })
      .catch(() => setGitHubInfo(null));
  });

  const [conflicts, { refetch: refetchConflicts }] = createResource<ConflictFile[], string | null>(
    activeRepoId,
    (id: string | null) =>
      id
        ? invoke<boolean>('cmd_is_in_merge_state', { repoId: id })
            .then((inMerge) =>
              inMerge
                ? invoke<ConflictFile[]>('cmd_get_conflicts', { repoId: id })
                : []
            )
            .catch((): ConflictFile[] => [])
        : Promise.resolve([])
  );

  const [showSettings, setShowSettings] = createSignal(false);
  const [showWorkspaceManager, setShowWorkspaceManager] = createSignal(false);
  const [showRebaseModal, setShowRebaseModal] = createSignal(false);
  const [showBisectModal, setShowBisectModal] = createSignal(false);
  const [showWorktreeManager, setShowWorktreeManager] = createSignal(false);
  const [showSubmoduleManager, setShowSubmoduleManager] = createSignal(false);
  const [showTerminal, setShowTerminal] = createSignal(false);
  const [dragOver, setDragOver] = createSignal(false);

  let unlistenDrop: (() => void) | undefined;
  onCleanup(() => unlistenDrop?.());

  // Keyboard shortcut: Ctrl+` to toggle terminal
  onMount(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === '`') {
        e.preventDefault();
        setShowTerminal(v => !v);
      }
    };
    window.addEventListener('keydown', handler);
    onCleanup(() => window.removeEventListener('keydown', handler));
  });

  onMount(async () => {
    await loadSettings();
    initOnboarding();
    initWorkspaces();
    initRepos().then(() => {
      if (getActiveRepo()) setView('main');
    });

    const win = getCurrentWebviewWindow();
    unlistenDrop = await win.onDragDropEvent(async (event) => {
      const { type } = event.payload;
      if (type === 'enter' || type === 'over') { setDragOver(true); return; }
      setDragOver(false);
      if (type === 'drop') {
        const paths = (event.payload as any).paths as string[];
        if (paths?.length) await openRepo(paths[0]);
      }
    });
  });

  // When activeRepoId changes, update view accordingly
  const openRepo = async (path?: string) => {
    try {
      const selected = path ?? await open({ directory: true, multiple: false, title: 'Open Git Repository' });
      if (!selected || typeof selected !== 'string') return;
      setView('loading');
      await storeOpenRepo(selected);
      setSelectedSha(null);
      setView('main');
    } catch (e) {
      showToast(String(e), 'error');
      setView(getActiveRepo() ? 'main' : 'empty');
    }
  };

  const handleFetch = async () => {
    const id = activeRepoId(); if (!id) return;
    try {
      await invoke('cmd_fetch', { repoId: id, remote: null });
      showToast('Fetch complete', 'success');
      bump();
    } catch (e) { showToast(String(e), 'error'); }
  };

  const handlePull = async () => {
    const id = activeRepoId(); if (!id) return;
    try {
      await invoke('cmd_pull', { repoId: id, remote: null, rebase: false });
      showToast('Pull complete', 'success');
      bump();
    } catch (e) { showToast(String(e), 'error'); }
  };

  const handlePush = async () => {
    const id = activeRepoId(); if (!id) return;
    try {
      await invoke('cmd_push', { repoId: id, remote: null, branch: null, force: false });
      showToast('Push complete', 'success');
      bump();
    } catch (e) { showToast(String(e), 'error'); }
  };

  return (
    <ConfirmProvider>
    <div class="app">
      <Show when={dragOver()}>
        <div style={{ position: 'fixed', inset: 0, "z-index": 200, background: 'oklch(0.15 0.03 260 / 0.85)', display: 'flex', "align-items": 'center', "justify-content": 'center', "pointer-events": 'none', border: '2px solid var(--accent)', "border-radius": '8px' }}>
          <span style={{ color: 'var(--accent)', "font-size": '16px', "font-weight": 600 }}>Drop folder to open repository</span>
        </div>
      </Show>
      <Titlebar onSettings={() => setShowSettings(v => !v)}/>

      <ActionToolbar
        repoInfo={repoInfo()}
        onFetch={handleFetch}
        onPull={handlePull}
        onPush={handlePush}
        onOpenRepo={() => setView('repo')}
        onConflict={() => {/* future */}}
        onShowPR={() => setShowPR(v => !v)}
        onInteractiveRebase={() => setShowRebaseModal(true)}
        onBisect={() => setShowBisectModal(true)}
        onWorktrees={() => setShowWorktreeManager(true)}
        onSubmodules={() => setShowSubmoduleManager(true)}
        onTerminal={() => setShowTerminal(v => !v)}
        terminalActive={showTerminal()}
      />

      {/* Main workspace */}
      <Show when={view() === 'empty'}>
        <EmptyState onOpenRepo={() => openRepo()}/>
      </Show>
      <Show when={view() === 'loading' || (view() === 'main' && state().loading && !state().commitGraph)}>
        <LoadingState/>
      </Show>
      <Show when={view() === 'main' && !!activeRepoId() && (!state().loading || !!state().commitGraph)}>
        <div class="workspace" style={{ position: 'relative' }}>
          {/* Merge conflict overlay */}
          <Show when={conflicts() && conflicts()!.length > 0}>
            <div class="absolute inset-0 z-50 bg-gray-900 flex flex-col" style={{ position: 'absolute', inset: 0, "z-index": 50, background: 'var(--bg-1)', display: 'flex', "flex-direction": 'column' }}>
              <div style={{ display: 'flex', "align-items": 'center', "justify-content": 'space-between', padding: '12px', background: '#78350f', "border-bottom": '1px solid #ca8a04' }}>
                <span style={{ color: '#fde68a', "font-weight": 600, "font-size": '13px' }}>
                  Merge conflict — {conflicts()!.length} file(s) need resolution
                </span>
                <button
                  onClick={() =>
                    invoke('cmd_abort_merge', { repoId: activeRepoId()! }).then(() => refetchConflicts())
                  }
                  style={{ "font-size": '12px', padding: '3px 12px', background: '#991b1b', color: 'white', border: 'none', "border-radius": '4px', cursor: 'pointer' }}
                >
                  Abort Merge
                </button>
              </div>
              <div style={{ flex: 1, "min-height": 0 }}>
                <ConflictResolver
                  repoId={activeRepoId()!}
                  conflicts={conflicts()!}
                  onAllResolved={() => {
                    invoke('cmd_complete_merge', { repoId: activeRepoId()!, message: null })
                      .catch(() => {})
                      .finally(() => refetchConflicts());
                  }}
                />
              </div>
            </div>
          </Show>

          <Sidebar
            repoId={activeRepoId()}
            repoInfo={repoInfo()}
            onOpenRepo={() => openRepo()}
            onOpenSettings={() => setView('ai')}
            onOpenWorkspace={() => setView('workspace')}
            onManageWorkspaces={() => setShowWorkspaceManager(true)}
          />
          <div class="center">
            <div class="graph-wrap">
              <GraphToolbar
                filter={filter()}
                onFilter={setFilter}
                commitCount={commitCount()}
              />
              <Graph
                repoId={activeRepoId()}
                onCommitSelect={sha => setSelectedSha(sha)}
                refreshKey={refreshKey()}
                onLoad={setCommitCount}
                onRefresh={bump}
                isDirty={!!(state().status && (
                  state().status!.staged.length > 0 ||
                  state().status!.unstaged.length > 0 ||
                  state().status!.untracked.length > 0
                ))}
                dirtyFileCount={(state().status?.staged.length ?? 0) + (state().status?.unstaged.length ?? 0) + (state().status?.untracked.length ?? 0)}
                branches={state().branches}
              />
            </div>
            <div class="splitter"/>
            <Diff
              repoId={activeRepoId() ?? ''}
              selectedCommit={selectedSha()}
              mode={diffMode()}
              onMode={setDiffMode}
            />
          </div>
          <Staging
            repoId={activeRepoId() ?? ''}
            onCommit={bump}
          />

          {/* Integrated terminal — bottom panel */}
          <Show when={showTerminal() && !!activeRepoId()}>
            <div style={{
              position: 'absolute', bottom: 0, left: 0, right: 0,
              height: '280px', 'z-index': 30,
              background: '#0a0a0f', 'border-top': '1px solid #1f2937',
              display: 'flex', 'flex-direction': 'column',
            }}>
              <div style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', padding: '2px 8px', background: '#111827', 'border-bottom': '1px solid #1f2937', 'flex-shrink': 0 }}>
                <span style={{ 'font-size': '10px', color: '#4b5563', 'font-family': 'var(--font-mono)', 'text-transform': 'uppercase', 'letter-spacing': '0.05em' }}>Terminal</span>
                <button
                  onClick={() => setShowTerminal(false)}
                  style={{ background: 'none', border: 'none', color: '#4b5563', cursor: 'pointer', 'font-size': '14px', padding: '0 4px', 'line-height': 1 }}
                  title="Close terminal (Ctrl+`)"
                >✕</button>
              </div>
              <div style={{ flex: 1, 'min-height': 0 }}>
                <IntegratedTerminal repoId={activeRepoId()!} isVisible={showTerminal()} />
              </div>
            </div>
          </Show>
        </div>
      </Show>

      <Show when={view() === 'workspace'}>
        <div class="workspace" style={{ "grid-template-columns": '1fr' }}>
          <AggregatedGraph onRepoSelect={(path) => { openRepo(path); }} />
        </div>
      </Show>

      <StatusBar repoInfo={repoInfo()}/>

      {/* Settings overlay — available regardless of view */}
      <Show when={showSettings()}>
        <div style={{ position: 'fixed', inset: 0, "z-index": 100, background: 'oklch(0 0 0 / 0.5)', display: 'flex', "align-items": 'flex-start', "justify-content": 'flex-end' }} onClick={() => setShowSettings(false)}>
          <div
            style={{ width: '480px', height: '100%', background: 'var(--bg-1)', "border-left": '1px solid var(--line)', display: 'flex', "flex-direction": 'column', "box-shadow": 'var(--shadow-pop)', animation: 'slide-in 0.2s ease-out' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', "align-items": 'center', "justify-content": 'space-between', padding: '14px 18px', "border-bottom": '1px solid var(--line)', "flex-shrink": 0 }}>
              <span style={{ "font-size": '14px', "font-weight": 600, "letter-spacing": '-0.01em', color: 'var(--fg-0)' }}>Settings</span>
              <button
                onClick={() => setShowSettings(false)}
                class="icon-btn-sm"
                title="Close"
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                  <path d="M2 2l12 12M14 2L2 14"/>
                </svg>
              </button>
            </div>
            <div style={{ flex: 1, "overflow-y": 'auto' }}>
              <SettingsPanel />
            </div>
          </div>
        </div>
      </Show>

      {/* Pull Requests panel — right sidebar */}
      <Show when={showPR() && gitHubInfo() && !!activeRepoId()}>
        <div style={{ position: 'fixed', inset: 0, "z-index": 100, background: 'oklch(0 0 0 / 0.5)', display: 'flex', "align-items": 'flex-start', "justify-content": 'flex-end' }} onClick={() => setShowPR(false)}>
          <div
            style={{ width: '480px', height: '100%', background: 'var(--bg-1)', "border-left": '1px solid var(--line)', display: 'flex', "flex-direction": 'column', "box-shadow": 'var(--shadow-pop)', animation: 'slide-in 0.2s ease-out' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', "align-items": 'center', "justify-content": 'space-between', padding: '14px 18px', "border-bottom": '1px solid var(--line)', "flex-shrink": 0 }}>
              <span style={{ "font-size": '14px', "font-weight": 600, "letter-spacing": '-0.01em', color: 'var(--fg-0)' }}>Pull Requests</span>
              <button
                onClick={() => setShowPR(false)}
                class="icon-btn-sm"
                title="Close"
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                  <path d="M2 2l12 12M14 2L2 14"/>
                </svg>
              </button>
            </div>
            <div style={{ flex: 1, "overflow-y": 'auto' }}>
              <Show when={gitHubInfo() && activeRepoId()}>
                <PullRequestPanel
                  repoId={activeRepoId()!}
                  repoOwner={gitHubInfo()!.owner}
                  repoName={gitHubInfo()!.name}
                />
              </Show>
            </div>
          </div>
        </div>
      </Show>

      {/* Modals */}
      <Show when={showWorkspaceManager()}><WorkspaceManager onClose={() => setShowWorkspaceManager(false)}/></Show>
      <Show when={showWorktreeManager() && !!activeRepoId()}>
        <WorktreeManager repoId={activeRepoId()!} onClose={() => setShowWorktreeManager(false)} />
      </Show>
      <Show when={showSubmoduleManager() && !!activeRepoId()}>
        <SubmoduleManager repoId={activeRepoId()!} onClose={() => setShowSubmoduleManager(false)} />
      </Show>
      <Show when={showRebaseModal() && !!activeRepoId()}>
        <InteractiveRebaseModal repoId={activeRepoId()!} onClose={() => { setShowRebaseModal(false); bump(); }}/>
      </Show>
      <Show when={showBisectModal() && !!activeRepoId()}>
        <BisectUI repoId={activeRepoId()!} onComplete={() => { setShowBisectModal(false); bump(); }}/>
      </Show>
      <Show when={view() === 'repo'}><RepoPicker onClose={() => setView(getActiveRepo() ? 'main' : 'empty')} onOpen={openRepo}/></Show>
      <Show when={view() === 'ai'}><AISettings onClose={() => setView('main')}/></Show>
      <Show when={view() === 'details'}><CommitDetails sha={selectedSha()} repoId={activeRepoId() ?? ''} onClose={() => setView('main')}/></Show>

      <ToastContainer/>
      <OnboardingModal />
    </div>
    </ConfirmProvider>
  );
}

function EmptyState(props: { onOpenRepo: () => void }) {
  return (
    <div class="workspace" style={{ "grid-template-columns": "1fr" }}>
      <div class="empty-state">
        <div class="glyph">
          <svg width="24" height="24" viewBox="0 0 32 32" fill="none">
            <path d="M16 3c5 0 9 3.6 9 8.5v6c0 1.4-.9 2.5-2.2 2.5H9.2C7.9 20 7 18.9 7 17.5v-6C7 6.6 11 3 16 3z" fill="var(--accent)"/>
            <circle cx="16" cy="11" r="2.4" fill="oklch(0.18 0.04 30)"/>
          </svg>
        </div>
        <h3>No repository open</h3>
        <p>Drop a folder onto this window, paste a clone URL, or pick from your recents.</p>
        <div style={{ display: "flex", gap: "8px", "margin-top": "6px" }}>
          <button class="btn primary" onClick={props.onOpenRepo}>Open repository</button>
        </div>
      </div>
    </div>
  );
}

function LoadingState() {
  return (
    <div class="workspace">
      <aside class="sidebar">
        <div style={{ padding: "12px", display: "flex", "flex-direction": "column", gap: "8px" }}>
          {[1,2,3,4,5].map(() => <div class="sk" style={{ height: "14px", width: "70%" }}/>)}
        </div>
      </aside>
      <div class="center" style={{ position: "relative" }}>
        <div class="loading-bar"/>
        <div style={{ padding: "18px", color: "var(--fg-3)", "font-family": "var(--font-mono)", "font-size": "11px" }}>
          Walking commits · building DAG…
        </div>
      </div>
      <aside class="right"/>
    </div>
  );
}
