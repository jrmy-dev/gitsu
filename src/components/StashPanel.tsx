import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from './Toast';

interface StashInfo {
  index: number;
  message: string;
}

interface Props {
  repoId: string | null;
  refreshKey?: number;
}

export function StashPanel(props: Props) {
  const [showCreateModal, setShowCreateModal] = createSignal(false);
  const [stashMessage, setStashMessage] = createSignal('');
  const [includeUntracked, setIncludeUntracked] = createSignal(true);
  const [loading, setLoading] = createSignal(false);
  const [collapsed, setCollapsed] = createSignal(false);

  const [stashes, { refetch }] = createResource(
    () => ({ repoId: props.repoId, key: props.refreshKey }),
    async ({ repoId }) => {
      if (!repoId) return [];
      try {
        return await invoke<StashInfo[]>('cmd_list_stashes', { repo_id: repoId });
      } catch {
        return [];
      }
    }
  );

  const handleCreateStash = async () => {
    const msg = stashMessage().trim() || undefined;
    const repoId = props.repoId;
    if (!repoId) return;
    setLoading(true);
    try {
      await invoke('cmd_stash_create', {
        repo_id: repoId,
        message: msg,
        include_untracked: includeUntracked(),
      });
      showToast('Stash created', 'success');
      setShowCreateModal(false);
      setStashMessage('');
      refetch();
    } catch (e) {
      showToast(`Failed to create stash: ${e}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handlePopStash = async (index: number) => {
    const repoId = props.repoId;
    if (!repoId) return;
    setLoading(true);
    try {
      await invoke('cmd_stash_pop', { repo_id: repoId, index });
      showToast('Stash popped', 'success');
      refetch();
    } catch (e) {
      showToast(`Failed to pop stash: ${e}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleApplyStash = async (index: number) => {
    const repoId = props.repoId;
    if (!repoId) return;
    setLoading(true);
    try {
      await invoke('cmd_stash_apply', { repo_id: repoId, index });
      showToast('Stash applied', 'success');
      refetch();
    } catch (e) {
      showToast(`Failed to apply stash: ${e}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleDropStash = async (index: number) => {
    const repoId = props.repoId;
    if (!repoId) return;
    if (!confirm(`Delete stash ${index}?`)) return;
    setLoading(true);
    try {
      await invoke('cmd_stash_drop', { repo_id: repoId, index });
      showToast('Stash dropped', 'success');
      refetch();
    } catch (e) {
      showToast(`Failed to drop stash: ${e}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div class={`sb-section${collapsed() ? ' collapsed' : ''}`}>
      <div class="head" onClick={() => setCollapsed(c => !c)}>
        <span class="chev">
          <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor">
            <path d="M2 3.5l3 3 3-3" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </span>
        <span>Stashes</span>
        <Show when={(stashes()?.length ?? 0) > 0}>
          <span class="count">{stashes()!.length}</span>
        </Show>
        <button
          class="icon-btn-sm"
          title="Create stash"
          disabled={!props.repoId}
          style={{ "margin-left": 'auto', "flex-shrink": 0 }}
          onClick={(e) => { e.stopPropagation(); setShowCreateModal(s => !s); }}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <path d="M5 2v6M2 5h6"/>
          </svg>
        </button>
      </div>

      <div class="body">
        <Show when={showCreateModal()}>
          <div style={{ padding: '8px', 'border-bottom': '1px solid var(--border-strong)', display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
            <input
              type="text"
              value={stashMessage()}
              onInput={(e) => setStashMessage(e.currentTarget.value)}
              placeholder="Message (optional)"
              style={{ background: 'var(--bg-2)', border: '1px solid var(--border-strong)', 'border-radius': '4px', padding: '4px 8px', color: 'var(--fg)', 'font-size': '11px', width: '100%' }}
            />
            <label style={{ display: 'flex', 'align-items': 'center', gap: '6px', 'font-size': '11px', color: 'var(--fg-3)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={includeUntracked()}
                onChange={(e) => setIncludeUntracked(e.currentTarget.checked)}
              />
              Include untracked
            </label>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button
                class="btn sm primary"
                onClick={handleCreateStash}
                disabled={loading()}
                style={{ flex: 1 }}
              >
                {loading() ? 'Creating…' : 'Create'}
              </button>
              <button
                class="btn sm"
                onClick={() => setShowCreateModal(false)}
                style={{ flex: 1 }}
              >
                Cancel
              </button>
            </div>
          </div>
        </Show>

        <Show when={!stashes.loading && (stashes()?.length ?? 0) === 0}>
          <div style={{ padding: '8px 12px', 'font-size': '11px', color: 'var(--fg-4)' }}>
            {props.repoId ? 'No stashes' : 'Open a repository'}
          </div>
        </Show>

        <For each={stashes()}>
          {(stash) => (
            <div class="sb-item" style={{ 'flex-direction': 'column', 'align-items': 'flex-start', gap: '4px', padding: '6px 10px' }}>
              <div style={{ display: 'flex', 'align-items': 'center', width: '100%', gap: '4px' }}>
                <span style={{ 'font-family': 'var(--font-mono)', 'font-size': '10px', color: 'var(--fg-4)', flex: 1, overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>
                  stash@{'{' + stash.index + '}'}
                </span>
                <button
                  class="icon-btn-sm"
                  title="Apply (keep stash)"
                  disabled={loading()}
                  onClick={() => handleApplyStash(stash.index)}
                  style={{ color: 'var(--accent)' }}
                >
                  <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M4 8h8M9 5l3 3-3 3"/>
                  </svg>
                </button>
                <button
                  class="icon-btn-sm"
                  title="Pop (apply + delete)"
                  disabled={loading()}
                  onClick={() => handlePopStash(stash.index)}
                  style={{ color: 'var(--ok)' }}
                >
                  <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M8 3v7M5 7l3 3 3-3"/><path d="M4 13h8"/>
                  </svg>
                </button>
                <button
                  class="icon-btn-sm"
                  title="Drop stash"
                  disabled={loading()}
                  onClick={() => handleDropStash(stash.index)}
                  style={{ color: 'var(--rem)' }}
                >
                  <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                    <path d="M4 4l8 8M12 4l-8 8"/>
                  </svg>
                </button>
              </div>
              <span style={{ 'font-size': '11px', color: 'var(--fg-2)', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap', width: '100%' }}>
                {stash.message}
              </span>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
