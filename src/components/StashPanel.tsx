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

  const [stashes] = createResource(
    () => ({ repoId: props.repoId, key: props.refreshKey }),
    async ({ repoId }) => {
      if (!repoId) return [];
      try {
        const result = await invoke<StashInfo[]>('cmd_list_stashes', {
          repo_id: repoId,
        });
        return result;
      } catch (e) {
        showToast(`Failed to load stashes: ${e}`, 'error');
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
      // Reload stashes
      setTimeout(() => {
        // Trigger refresh via refreshKey update in parent
      }, 100);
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
      await invoke('cmd_stash_pop', {
        repo_id: repoId,
        index,
      });
      showToast('Stash popped', 'success');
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
      await invoke('cmd_stash_apply', {
        repo_id: repoId,
        index,
      });
      showToast('Stash applied', 'success');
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
      await invoke('cmd_stash_drop', {
        repo_id: repoId,
        index,
      });
      showToast('Stash dropped', 'success');
    } catch (e) {
      showToast(`Failed to drop stash: ${e}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div class="flex flex-col h-full bg-gray-900 border-r border-gray-700">
      {/* Header */}
      <div class="flex items-center justify-between px-3 py-2 border-b border-gray-700 bg-gray-800">
        <span class="text-xs font-bold text-gray-300 uppercase tracking-wider">Stashes</span>
        <button
          onClick={() => setShowCreateModal(!showCreateModal())}
          disabled={!props.repoId}
          class="px-2 py-1 text-xs bg-green-600 hover:bg-green-700 disabled:bg-gray-600 text-white rounded"
          title="Create new stash"
        >
          +
        </button>
      </div>

      {/* Create Stash Modal */}
      <Show when={showCreateModal()}>
        <div class="p-3 border-b border-gray-700 bg-gray-800 space-y-2">
          <input
            type="text"
            value={stashMessage()}
            onInput={(e) => setStashMessage(e.currentTarget.value)}
            placeholder="Stash message (optional)"
            class="w-full text-xs bg-gray-900 border border-gray-600 rounded px-2 py-1 text-white placeholder-gray-500"
          />
          <label class="flex items-center gap-2 text-xs text-gray-300">
            <input
              type="checkbox"
              checked={includeUntracked()}
              onChange={(e) => setIncludeUntracked(e.currentTarget.checked)}
              class="w-3 h-3"
            />
            Include untracked files
          </label>
          <div class="flex gap-2">
            <button
              onClick={handleCreateStash}
              disabled={loading()}
              class="flex-1 py-1 bg-green-600 hover:bg-green-700 disabled:bg-gray-600 text-white text-xs rounded"
            >
              {loading() ? 'Creating...' : 'Create'}
            </button>
            <button
              onClick={() => setShowCreateModal(false)}
              class="flex-1 py-1 bg-gray-700 hover:bg-gray-600 text-white text-xs rounded"
            >
              Cancel
            </button>
          </div>
        </div>
      </Show>

      {/* Stash List */}
      <div class="flex-1 overflow-auto">
        <Show when={stashes() && stashes()!.length > 0} fallback={
          <div class="p-3 text-xs text-gray-500 text-center">
            {props.repoId ? 'No stashes' : 'Open a repository'}
          </div>
        }>
          <For each={stashes()}>
            {(stash) => (
              <div class="px-3 py-2 border-b border-gray-800 hover:bg-gray-800 transition">
                <div class="flex items-center justify-between gap-2 mb-1">
                  <span class="text-xs font-mono text-gray-400">stash@{'{' + stash.index + '}'}</span>
                  <div class="flex gap-1">
                    <button
                      onClick={() => handleApplyStash(stash.index)}
                      disabled={loading()}
                      class="px-2 py-0.5 text-xs bg-blue-700 hover:bg-blue-600 disabled:opacity-50 text-white rounded"
                      title="Apply (keep stash)"
                    >
                      Apply
                    </button>
                    <button
                      onClick={() => handlePopStash(stash.index)}
                      disabled={loading()}
                      class="px-2 py-0.5 text-xs bg-green-700 hover:bg-green-600 disabled:opacity-50 text-white rounded"
                      title="Pop (apply and delete)"
                    >
                      Pop
                    </button>
                    <button
                      onClick={() => handleDropStash(stash.index)}
                      disabled={loading()}
                      class="px-2 py-0.5 text-xs bg-red-700 hover:bg-red-600 disabled:opacity-50 text-white rounded"
                      title="Delete"
                    >
                      ✕
                    </button>
                  </div>
                </div>
                <p class="text-xs text-gray-300 truncate">{stash.message}</p>
              </div>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
}
