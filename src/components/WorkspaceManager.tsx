import { createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { Icon } from '../icons';
import { showToast } from './Toast';
// workspaceStore removed — stubs until workspace feature is reimplemented
import type { Workspace } from '../types';
const workspaces = () => [] as Workspace[];
const activeWorkspaceId = () => null as string | null;
const activeWorkspace = () => null as Workspace | null;
async function createWorkspace(_name: string): Promise<Workspace> { throw new Error('not implemented'); }
async function deleteWorkspace(_id: string) {}
async function renameWorkspace(_id: string, _name: string) {}
function switchWorkspace(_id: string) {}
async function addRepo(_workspaceId: string, _repoPath: string) {}
async function removeRepo(_workspaceId: string, _repoPath: string) {}

export function WorkspaceManager(props: { onClose: () => void }) {
  const [newName, setNewName] = createSignal('');
  const [creating, setCreating] = createSignal(false);
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const [editName, setEditName] = createSignal('');
  const [adding, setAdding] = createSignal(false);

  const handleCreate = async () => {
    const n = newName().trim();
    if (!n) return;
    setCreating(true);
    try {
      await createWorkspace(n);
      setNewName('');
      showToast(`Workspace "${n}" created`, 'success');
    } catch (e: unknown) {
      showToast(String(e), 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (id: string, name: string) => {
    try {
      await deleteWorkspace(id);
      showToast(`Workspace "${name}" deleted`, 'info');
    } catch (e: unknown) {
      showToast(String(e), 'error');
    }
  };

  const handleRename = async (id: string) => {
    const n = editName().trim();
    if (!n) return;
    try {
      await renameWorkspace(id, n);
      setEditingId(null);
    } catch (e: unknown) {
      showToast(String(e), 'error');
    }
  };

  const handleAddRepo = async () => {
    const ws = activeWorkspace();
    if (!ws) return;
    setAdding(true);
    try {
      const selected = await open({ directory: true, multiple: false, title: 'Add repository to workspace' });
      if (!selected || typeof selected !== 'string') return;
      await addRepo(ws.id, selected);
      showToast(`Added ${selected.split(/[/\\]/).pop()}`, 'success');
    } catch (e: unknown) {
      showToast(String(e), 'error');
    } finally {
      setAdding(false);
    }
  };

  const handleRemoveRepo = async (repoPath: string) => {
    const ws = activeWorkspace();
    if (!ws) return;
    try {
      await removeRepo(ws.id, repoPath);
    } catch (e: unknown) {
      showToast(String(e), 'error');
    }
  };

  return (
    <div class="scrim" onClick={props.onClose}>
      <div class="modal" style={{ width: '560px', "max-height": '82vh' }} onClick={e => e.stopPropagation()}>
        <div class="head">
          <div>
            <h2>Workspaces</h2>
            <div class="sub">group repos, aggregate commits</div>
          </div>
          <button class="x" onClick={props.onClose}>{Icon.cross(13)}</button>
        </div>

        <div class="body" style={{ display: 'flex', gap: '16px', "min-height": 0, overflow: 'hidden' }}>
          {/* Left: workspace list */}
          <div style={{ width: '200px', "flex-shrink": 0, display: 'flex', "flex-direction": 'column', gap: '4px' }}>
            <div style={{ "font-size": '10px', "font-weight": 600, "letter-spacing": '0.08em', "text-transform": 'uppercase', color: 'var(--fg-4)', "margin-bottom": '4px' }}>
              Workspaces
            </div>

            <div style={{ flex: 1, "overflow-y": 'auto', display: 'flex', "flex-direction": 'column', gap: '2px' }}>
              <For each={workspaces()}>{(ws) => (
                <div
                  style={{
                    display: 'flex', "align-items": 'center', gap: '6px',
                    padding: '6px 8px', "border-radius": '6px', cursor: 'default',
                    background: activeWorkspaceId() === ws.id ? 'var(--accent-soft)' : 'transparent',
                    "border-left": activeWorkspaceId() === ws.id ? '2px solid var(--accent)' : '2px solid transparent',
                  }}
                  onClick={() => switchWorkspace(ws.id)}
                >
                  <Show when={editingId() === ws.id} fallback={
                    <>
                      <span style={{ flex: 1, "font-size": '12.5px', overflow: 'hidden', "text-overflow": 'ellipsis', "white-space": 'nowrap', color: 'var(--fg)' }}>
                        {ws.name}
                      </span>
                      <button
                        class="icon-btn-sm"
                        onClick={(e) => { e.stopPropagation(); setEditingId(ws.id); setEditName(ws.name); }}
                        title="Rename"
                      >
                        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M11 2l3 3L5 14H2v-3L11 2z"/></svg>
                      </button>
                      <button
                        class="icon-btn-sm"
                        onClick={(e) => { e.stopPropagation(); handleDelete(ws.id, ws.name); }}
                        title="Delete"
                        style={{ color: 'var(--rem)' }}
                      >
                        {Icon.cross(10)}
                      </button>
                    </>
                  }>
                    <input
                      class="input"
                      style={{ flex: 1, padding: '2px 6px', "font-size": '12px' }}
                      value={editName()}
                      onInput={e => setEditName(e.currentTarget.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') handleRename(ws.id);
                        if (e.key === 'Escape') setEditingId(null);
                      }}
                      autofocus
                    />
                  </Show>
                </div>
              )}</For>
            </div>

            {/* Create new */}
            <div style={{ "border-top": '1px solid var(--border-strong)', "padding-top": '8px', "margin-top": '4px' }}>
              <div style={{ display: 'flex', gap: '4px' }}>
                <input
                  class="input"
                  style={{ flex: 1, padding: '4px 8px', "font-size": '12px' }}
                  placeholder="New workspace…"
                  value={newName()}
                  onInput={e => setNewName(e.currentTarget.value)}
                  onKeyDown={e => e.key === 'Enter' && handleCreate()}
                />
                <button
                  class="btn sm primary"
                  disabled={creating() || !newName().trim()}
                  onClick={handleCreate}
                >
                  +
                </button>
              </div>
            </div>
          </div>

          {/* Right: active workspace repos */}
          <div style={{ flex: 1, "min-width": 0, display: 'flex', "flex-direction": 'column', gap: '8px' }}>
            <Show when={activeWorkspace()} fallback={
              <div style={{ color: 'var(--fg-4)', "font-size": '12px', padding: '24px 0', "text-align": 'center' }}>
                Select a workspace to manage its repos
              </div>
            }>
              {(ws) => (
                <>
                  <div style={{ display: 'flex', "align-items": 'center', "justify-content": 'space-between' }}>
                    <span style={{ "font-size": '10px', "font-weight": 600, "letter-spacing": '0.08em', "text-transform": 'uppercase', color: 'var(--fg-4)' }}>
                      Repos — {ws().name}
                    </span>
                    <button class="btn xs" onClick={handleAddRepo} disabled={adding()}>
                      {adding() ? '…' : '+ Add repo'}
                    </button>
                  </div>

                  <Show when={ws().repos.length === 0}>
                    <div style={{ color: 'var(--fg-4)', "font-size": '12px', padding: '16px 0', "text-align": 'center' }}>
                      No repos yet — click "+ Add repo" to get started
                    </div>
                  </Show>

                  <div style={{ flex: 1, "overflow-y": 'auto', display: 'flex', "flex-direction": 'column', gap: '2px' }}>
                    <For each={ws().repos}>{(repo) => (
                      <div style={{
                        display: 'flex', "align-items": 'center', gap: '8px',
                        padding: '6px 10px', background: 'var(--bg-2)',
                        "border-radius": '6px', "border-left": `3px solid ${repo.color}`,
                      }}>
                        <span style={{ flex: 1, "font-family": 'var(--font-mono)', "font-size": '12px', overflow: 'hidden', "text-overflow": 'ellipsis', "white-space": 'nowrap', color: 'var(--fg)' }}>
                          {repo.name}
                        </span>
                        <span style={{ "font-size": '10.5px', color: 'var(--fg-4)', "font-family": 'var(--font-mono)', overflow: 'hidden', "text-overflow": 'ellipsis', "max-width": '120px', "white-space": 'nowrap' }}>
                          {repo.path}
                        </span>
                        <button
                          class="icon-btn-sm"
                          onClick={() => handleRemoveRepo(repo.path)}
                          title="Remove from workspace"
                          style={{ color: 'var(--rem)', "flex-shrink": 0 }}
                        >
                          {Icon.cross(10)}
                        </button>
                      </div>
                    )}</For>
                  </div>
                </>
              )}
            </Show>
          </div>
        </div>

        <div class="foot">
          <div class="spacer"/>
          <button class="btn ghost" onClick={props.onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
