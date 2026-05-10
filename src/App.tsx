import { createSignal, Show } from 'solid-js';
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
import type { RepoInfo } from './types';

// Modal imports (created in Task 9)
import { RepoPicker } from './components/modals/RepoPicker';
import { CommitDetails } from './components/modals/CommitDetails';
import { AISettings } from './components/modals/AISettings';

export type ViewId = 'main' | 'details' | 'ai' | 'repo' | 'empty' | 'loading';
export type DiffMode = 'inline' | 'split';

export default function App() {
  const [repoPath, setRepoPath] = createSignal<string | null>(null);
  const [repoInfo, setRepoInfo] = createSignal<RepoInfo | null>(null);
  const [selectedSha, setSelectedSha] = createSignal<string | null>(null);
  const [refreshKey, setRefreshKey] = createSignal(0);
  const [view, setView] = createSignal<ViewId>('empty');
  const [diffMode, setDiffMode] = createSignal<DiffMode>('inline');
  const [filter, setFilter] = createSignal('');
  const [commitCount, setCommitCount] = createSignal(0);

  const bump = () => setRefreshKey(k => k + 1);

  const reloadInfo = async (path: string) => {
    const info = await invoke<RepoInfo>('cmd_open_repo', { path });
    setRepoInfo(info);
  };

  const openRepo = async (path?: string) => {
    try {
      const selected = path ?? await open({ directory: true, multiple: false, title: 'Open Git Repository' });
      if (!selected || typeof selected !== 'string') return;
      setView('loading');
      const info = await invoke<RepoInfo>('cmd_open_repo', { path: selected });
      setRepoPath(selected);
      setRepoInfo(info);
      setSelectedSha(null);
      setView('main');
    } catch (e) {
      showToast(String(e), 'error');
      setView('empty');
    }
  };

  const handleFetch = async () => {
    const path = repoPath(); if (!path) return;
    try {
      await invoke('cmd_fetch', { repoPath: path, remote: null });
      showToast('Fetch complete', 'success');
      bump();
    } catch (e) { showToast(String(e), 'error'); }
  };

  const handlePull = async () => {
    const path = repoPath(); if (!path) return;
    try {
      await invoke('cmd_pull', { repoPath: path, remote: null, rebase: false });
      showToast('Pull complete', 'success');
      bump(); await reloadInfo(path);
    } catch (e) { showToast(String(e), 'error'); }
  };

  const handlePush = async () => {
    const path = repoPath(); if (!path) return;
    try {
      await invoke('cmd_push', { repoPath: path, remote: null, branch: null, force: false });
      showToast('Push complete', 'success');
      bump();
    } catch (e) { showToast(String(e), 'error'); }
  };

  return (
    <div class="app">
      <Titlebar/>

      <ActionToolbar
        repoInfo={repoInfo()}
        onFetch={handleFetch}
        onPull={handlePull}
        onPush={handlePush}
        onOpenRepo={() => setView('repo')}
        onConflict={() => {/* future */}}
        onShowPR={() => {/* future */}}
      />

      {/* Main workspace */}
      <Show when={view() === 'empty'}>
        <EmptyState onOpenRepo={() => openRepo()}/>
      </Show>
      <Show when={view() === 'loading'}>
        <LoadingState/>
      </Show>
      <Show when={view() === 'main'}>
        <div class="workspace">
          <Sidebar
            repoPath={repoPath()}
            repoInfo={repoInfo()}
            onOpenRepo={() => openRepo()}
            onOpenSettings={() => setView('ai')}
          />
          <div class="center">
            <div class="graph-wrap">
              <GraphToolbar
                filter={filter()}
                onFilter={setFilter}
                commitCount={commitCount()}
              />
              <Graph
                repoPath={repoPath()}
                onCommitSelect={sha => setSelectedSha(sha)}
                refreshKey={refreshKey()}
                onLoad={setCommitCount}
              />
            </div>
            <div class="splitter"/>
            <Diff
              repoPath={repoPath() ?? ''}
              selectedCommit={selectedSha()}
              mode={diffMode()}
              onMode={setDiffMode}
            />
          </div>
          <Staging
            repoPath={repoPath() ?? ''}
            onCommit={bump}
          />
        </div>
      </Show>

      <StatusBar repoInfo={repoInfo()}/>

      {/* Modals */}
      <Show when={view() === 'repo'}><RepoPicker onClose={() => setView('main')} onOpen={openRepo}/></Show>
      <Show when={view() === 'ai'}><AISettings onClose={() => setView('main')}/></Show>
      <Show when={view() === 'details'}><CommitDetails sha={selectedSha()} repoPath={repoPath()!} onClose={() => setView('main')}/></Show>

      <ToastContainer/>
    </div>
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
