import { createSignal, onMount, onCleanup, Show } from 'solid-js';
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

import {
  terminalOpen,
  prPanelOpen,
  activeModal,
  loadAppSettings,
  closeModal,
  openModal,
} from './stores/appStore';
import {
  bisect,
  selectedCommitSha,
  setSelectedCommitSha,
  selectedFilePath,
  activeRepoId,
  openRepo,
  initRepos,
  getActiveRepo,
  commitCount,
} from './stores/repoStore';
import { initOnboarding } from './stores/onboardingStore';

export type ViewId = 'main' | 'details' | 'ai' | 'repo' | 'empty' | 'loading' | 'workspace';
export type DiffMode = 'inline' | 'split';

export default function App() {
  const [diffMode, setDiffMode] = createSignal<DiffMode>('inline');

  let unlistenDrop: (() => void) | undefined;
  onCleanup(() => unlistenDrop?.());

  onMount(async () => {
    await loadAppSettings();
    initOnboarding();
    initRepos();

    const win = getCurrentWebviewWindow();
    unlistenDrop = await win.onDragDropEvent(async (event) => {
      const { type } = event.payload;
      if (type === 'drop') {
        const paths = (event.payload as any).paths as string[];
        if (paths?.length) await openRepo(paths[0]);
      }
    });
  });

  return (
    <ConfirmProvider>
      <div class="app-shell">
        <Titlebar />
        <ActionToolbar />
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
          <Show when={prPanelOpen()}>
            <PRPanel repoId={activeRepoId()} />
          </Show>
        </div>
        <Show when={terminalOpen()}>
          <IntegratedTerminal />
        </Show>
        <StatusBar />
        {/* Modals, overlays, toasts */}
        <ToastContainer />
        <RadialMenu />
        <OnboardingModal />
        <Show when={activeModal()?.name === 'repo-picker'}>
          <RepoPicker onClose={() => closeModal()} onOpen={openRepo} />
        </Show>
        <Show when={activeModal()?.name === 'commit-details'}>
          <CommitDetails sha={activeModal()?.props as string} repoId={activeRepoId() ?? ''} onClose={() => closeModal()} />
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
        <Show when={activeModal()?.name === 'rebase'}>
          <InteractiveRebaseModal repoId={activeRepoId() ?? ''} onClose={() => closeModal()} />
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
        <Show when={activeModal()?.name === 'add-worktree'}>
          <WorktreeManager repoId={activeRepoId() ?? ''} onClose={() => closeModal()} />
        </Show>
      </div>
    </ConfirmProvider>
  );
}
