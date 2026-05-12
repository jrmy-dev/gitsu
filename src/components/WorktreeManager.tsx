import { createSignal, For, Show, onMount } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';

interface WorktreeInfo {
  path: string;
  branch: string;
  head_sha: string;
  is_main: boolean;
  is_prunable: boolean;
  is_detached: boolean;
  is_locked: boolean;
}

interface WorktreeManagerProps {
  repoId: string;
  onClose: () => void;
}

export function WorktreeManager(props: WorktreeManagerProps) {
  const [worktrees, setWorktrees] = createSignal<WorktreeInfo[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [showCreate, setShowCreate] = createSignal(false);
  const [newPath, setNewPath] = createSignal('');
  const [newBranch, setNewBranch] = createSignal('');
  const [newBranchMode, setNewBranchMode] = createSignal<'existing' | 'new'>('existing');
  const [error, setError] = createSignal<string | null>(null);
  const [opLoading, setOpLoading] = createSignal(false);

  const loadWorktrees = async () => {
    setLoading(true);
    try {
      const wts = await invoke<WorktreeInfo[]>('cmd_list_worktrees', { repoId: props.repoId });
      setWorktrees(wts);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  onMount(loadWorktrees);

  const handleCreate = async () => {
    if (!newPath().trim() || !newBranch().trim()) return;
    setOpLoading(true);
    setError(null);
    try {
      await invoke('cmd_add_worktree', {
        repoId: props.repoId,
        path: newPath().trim(),
        branch: newBranch().trim(),
        newBranch: newBranchMode() === 'new',
      });
      setNewPath('');
      setNewBranch('');
      setShowCreate(false);
      await loadWorktrees();
    } catch (e) {
      setError(String(e));
    } finally {
      setOpLoading(false);
    }
  };

  const handleRemove = async (path: string) => {
    if (!confirm(`Remove worktree at:\n${path}\n\nThis will NOT delete the directory.`)) return;
    setOpLoading(true);
    setError(null);
    try {
      await invoke('cmd_remove_worktree', { repoId: props.repoId, path, force: false });
      await loadWorktrees();
    } catch (e) {
      setError(String(e));
    } finally {
      setOpLoading(false);
    }
  };

  const handlePrune = async () => {
    setOpLoading(true);
    try {
      await invoke('cmd_prune_worktrees', { repoId: props.repoId });
      await loadWorktrees();
    } catch (e) {
      setError(String(e));
    } finally {
      setOpLoading(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed', inset: '0', 'z-index': '50',
        background: 'rgba(0,0,0,0.6)', display: 'flex', 'align-items': 'center', 'justify-content': 'center',
      }}
      onClick={(e) => { if (e.target === e.currentTarget) props.onClose(); }}
    >
      <div style={{
        background: '#111827', border: '1px solid #1f2937',
        'border-radius': '8px', width: '560px', 'max-width': '90vw',
        'max-height': '80vh', display: 'flex', 'flex-direction': 'column',
      }}>
        {/* Header */}
        <div style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', padding: '12px 16px', 'border-bottom': '1px solid #1f2937' }}>
          <h2 style={{ color: '#f1f5f9', 'font-size': '14px', 'font-weight': '600', margin: '0' }}>Worktrees</h2>
          <div style={{ display: 'flex', gap: '8px', 'align-items': 'center' }}>
            <button
              onClick={handlePrune}
              disabled={opLoading()}
              style={{ 'font-size': '11px', color: '#6b7280', background: 'none', border: '1px solid #374151', 'border-radius': '4px', padding: '3px 8px', cursor: 'pointer' }}
            >
              Prune
            </button>
            <button
              onClick={() => setShowCreate(!showCreate())}
              style={{ 'font-size': '11px', color: 'white', background: '#1d4ed8', border: 'none', 'border-radius': '4px', padding: '3px 8px', cursor: 'pointer' }}
            >
              + New
            </button>
            <button onClick={props.onClose} style={{ color: '#6b7280', background: 'none', border: 'none', cursor: 'pointer', 'font-size': '16px', padding: '0 4px' }}>✕</button>
          </div>
        </div>

        {/* Create form */}
        <Show when={showCreate()}>
          <div style={{ padding: '12px 16px', 'border-bottom': '1px solid #1f2937', display: 'flex', 'flex-direction': 'column', gap: '8px' }}>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                onClick={() => setNewBranchMode('existing')}
                style={{ 'font-size': '11px', padding: '2px 8px', 'border-radius': '4px', border: '1px solid', cursor: 'pointer', background: newBranchMode() === 'existing' ? '#1e3a5f' : 'transparent', 'border-color': newBranchMode() === 'existing' ? '#3b82f6' : '#374151', color: newBranchMode() === 'existing' ? '#93c5fd' : '#6b7280' }}
              >Existing branch</button>
              <button
                onClick={() => setNewBranchMode('new')}
                style={{ 'font-size': '11px', padding: '2px 8px', 'border-radius': '4px', border: '1px solid', cursor: 'pointer', background: newBranchMode() === 'new' ? '#1e3a5f' : 'transparent', 'border-color': newBranchMode() === 'new' ? '#3b82f6' : '#374151', color: newBranchMode() === 'new' ? '#93c5fd' : '#6b7280' }}
              >New branch</button>
            </div>
            <input
              type="text"
              value={newBranch()}
              onInput={(e) => setNewBranch(e.currentTarget.value)}
              placeholder={newBranchMode() === 'new' ? 'New branch name' : 'Branch name'}
              style={{ background: '#1f2937', border: '1px solid #374151', 'border-radius': '4px', padding: '6px 10px', color: '#e2e8f0', 'font-size': '12px', 'font-family': 'var(--font-mono)' }}
            />
            <input
              type="text"
              value={newPath()}
              onInput={(e) => setNewPath(e.currentTarget.value)}
              placeholder="/path/to/new/worktree"
              style={{ background: '#1f2937', border: '1px solid #374151', 'border-radius': '4px', padding: '6px 10px', color: '#e2e8f0', 'font-size': '12px', 'font-family': 'var(--font-mono)' }}
            />
            <button
              onClick={handleCreate}
              disabled={opLoading() || !newPath().trim() || !newBranch().trim()}
              style={{ background: '#16a34a', border: 'none', 'border-radius': '4px', color: 'white', padding: '6px 12px', 'font-size': '12px', cursor: 'pointer' }}
            >
              Create Worktree
            </button>
          </div>
        </Show>

        {/* Error */}
        <Show when={error()}>
          <div style={{ padding: '8px 16px', 'font-size': '11px', color: '#f87171', 'font-family': 'var(--font-mono)', background: '#1a0a0a' }}>
            {error()}
          </div>
        </Show>

        {/* Worktree list */}
        <div style={{ 'overflow-y': 'auto', padding: '8px 16px', flex: '1' }}>
          <Show when={loading()}>
            <div style={{ color: '#6b7280', 'font-size': '12px', 'text-align': 'center', padding: '24px' }}>Loading…</div>
          </Show>
          <Show when={!loading() && worktrees().length === 0}>
            <div style={{ color: '#6b7280', 'font-size': '12px', 'text-align': 'center', padding: '24px' }}>No worktrees</div>
          </Show>
          <For each={worktrees()}>
            {(wt) => (
              <div style={{
                display: 'flex', 'align-items': 'center', 'justify-content': 'space-between',
                padding: '10px', 'border-radius': '6px', background: '#1f2937',
                border: '1px solid #374151', 'margin-bottom': '6px',
              }}>
                <div style={{ overflow: 'hidden' }}>
                  <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'margin-bottom': '2px' }}>
                    <span style={{ 'font-size': '12px', color: '#e2e8f0', 'font-family': 'var(--font-mono)', 'text-overflow': 'ellipsis', overflow: 'hidden', 'white-space': 'nowrap' }}>
                      {wt.path}
                    </span>
                    <Show when={wt.is_main}>
                      <span style={{ 'font-size': '10px', background: '#1e3a5f', color: '#93c5fd', padding: '1px 6px', 'border-radius': '3px' }}>main</span>
                    </Show>
                    <Show when={wt.is_locked}>
                      <span style={{ 'font-size': '10px', background: '#451a03', color: '#fbbf24', padding: '1px 6px', 'border-radius': '3px' }}>locked</span>
                    </Show>
                    <Show when={wt.is_prunable}>
                      <span style={{ 'font-size': '10px', background: '#1a0a0a', color: '#f87171', padding: '1px 6px', 'border-radius': '3px' }}>prunable</span>
                    </Show>
                  </div>
                  <div style={{ 'font-size': '11px', color: '#6b7280', 'font-family': 'var(--font-mono)' }}>
                    {wt.branch} · {wt.head_sha.slice(0, 7)}
                  </div>
                </div>
                <Show when={!wt.is_main}>
                  <button
                    onClick={() => handleRemove(wt.path)}
                    disabled={opLoading()}
                    style={{ 'font-size': '11px', color: '#f87171', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 8px', 'border-radius': '4px' }}
                  >
                    Remove
                  </button>
                </Show>
              </div>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}
