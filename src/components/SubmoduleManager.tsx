import { createSignal, For, Show, onMount } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';

interface SubmoduleInfo {
  path: string;
  url: string;
  branch: string;
  sha: string;
  is_initialized: boolean;
  has_changes: boolean;
}

interface SubmoduleManagerProps {
  repoId: string;
  onClose: () => void;
}

export function SubmoduleManager(props: SubmoduleManagerProps) {
  const [submodules, setSubmodules] = createSignal<SubmoduleInfo[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [opLoading, setOpLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [success, setSuccess] = createSignal<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const subs = await invoke<SubmoduleInfo[]>('cmd_list_submodules', { repoId: props.repoId });
      setSubmodules(subs);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  onMount(load);

  const op = async (label: string, fn: () => Promise<void>) => {
    setOpLoading(true);
    setError(null);
    setSuccess(null);
    try {
      await fn();
      setSuccess(`${label} complete`);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setOpLoading(false);
    }
  };

  const initAll = () => op('Init', () => invoke('cmd_init_submodules', { repoId: props.repoId, path: null }));
  const updateAll = () => op('Update', () => invoke('cmd_update_submodules', { repoId: props.repoId, path: null, recursive: true, init: true }));
  const syncAll = () => op('Sync', () => invoke('cmd_sync_submodules', { repoId: props.repoId, recursive: false }));
  const initOne = (path: string) => op(`Init ${path}`, () => invoke('cmd_init_submodules', { repoId: props.repoId, path }));
  const updateOne = (path: string) => op(`Update ${path}`, () => invoke('cmd_update_submodules', { repoId: props.repoId, path, recursive: false, init: true }));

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
        'border-radius': '8px', width: '600px', 'max-width': '90vw',
        'max-height': '80vh', display: 'flex', 'flex-direction': 'column',
      }}>
        {/* Header */}
        <div style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', padding: '12px 16px', 'border-bottom': '1px solid #1f2937' }}>
          <h2 style={{ color: '#f1f5f9', 'font-size': '14px', 'font-weight': '600', margin: '0' }}>Submodules</h2>
          <div style={{ display: 'flex', gap: '6px', 'align-items': 'center' }}>
            <button onClick={initAll} disabled={opLoading()} style={{ 'font-size': '11px', color: '#93c5fd', background: 'none', border: '1px solid #1e3a5f', 'border-radius': '4px', padding: '3px 8px', cursor: 'pointer' }}>Init All</button>
            <button onClick={updateAll} disabled={opLoading()} style={{ 'font-size': '11px', color: '#86efac', background: 'none', border: '1px solid #14532d', 'border-radius': '4px', padding: '3px 8px', cursor: 'pointer' }}>Update All</button>
            <button onClick={syncAll} disabled={opLoading()} style={{ 'font-size': '11px', color: '#c4b5fd', background: 'none', border: '1px solid #2e1065', 'border-radius': '4px', padding: '3px 8px', cursor: 'pointer' }}>Sync All</button>
            <button onClick={props.onClose} style={{ color: '#6b7280', background: 'none', border: 'none', cursor: 'pointer', 'font-size': '16px', padding: '0 4px' }}>✕</button>
          </div>
        </div>

        {/* Messages */}
        <Show when={error()}>
          <div style={{ padding: '8px 16px', 'font-size': '11px', color: '#f87171', 'font-family': 'var(--font-mono)', background: '#1a0a0a' }}>{error()}</div>
        </Show>
        <Show when={success()}>
          <div style={{ padding: '8px 16px', 'font-size': '11px', color: '#86efac', background: '#052e16' }}>{success()}</div>
        </Show>

        {/* List */}
        <div style={{ 'overflow-y': 'auto', padding: '8px 16px', flex: '1' }}>
          <Show when={loading()}>
            <div style={{ color: '#6b7280', 'font-size': '12px', 'text-align': 'center', padding: '24px' }}>Loading…</div>
          </Show>
          <Show when={!loading() && submodules().length === 0}>
            <div style={{ color: '#6b7280', 'font-size': '12px', 'text-align': 'center', padding: '24px' }}>No submodules found</div>
          </Show>
          <For each={submodules()}>
            {(sub) => (
              <div style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', padding: '10px', 'border-radius': '6px', background: '#1f2937', border: '1px solid #374151', 'margin-bottom': '6px' }}>
                <div style={{ overflow: 'hidden', flex: '1' }}>
                  <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'margin-bottom': '2px' }}>
                    <span style={{ 'font-size': '12px', color: '#e2e8f0', 'font-family': 'var(--font-mono)' }}>{sub.path}</span>
                    <Show when={!sub.is_initialized}>
                      <span style={{ 'font-size': '10px', background: '#451a03', color: '#fbbf24', padding: '1px 6px', 'border-radius': '3px' }}>uninitialized</span>
                    </Show>
                    <Show when={sub.has_changes}>
                      <span style={{ 'font-size': '10px', background: '#1a2e1a', color: '#86efac', padding: '1px 6px', 'border-radius': '3px' }}>modified</span>
                    </Show>
                  </div>
                  <div style={{ 'font-size': '11px', color: '#6b7280', 'font-family': 'var(--font-mono)', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>
                    {sub.url} · {sub.sha.slice(0, 7)}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '6px', 'margin-left': '12px' }}>
                  <Show when={!sub.is_initialized}>
                    <button onClick={() => initOne(sub.path)} disabled={opLoading()} style={{ 'font-size': '11px', color: '#93c5fd', background: 'none', border: '1px solid #1e3a5f', 'border-radius': '4px', padding: '3px 6px', cursor: 'pointer' }}>Init</button>
                  </Show>
                  <button onClick={() => updateOne(sub.path)} disabled={opLoading()} style={{ 'font-size': '11px', color: '#86efac', background: 'none', border: '1px solid #14532d', 'border-radius': '4px', padding: '3px 6px', cursor: 'pointer' }}>Update</button>
                </div>
              </div>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}
