import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { PR, PRState, ProviderKind } from '../types';

interface Props {
  repoOwner: string;
  repoName: string;
  provider: ProviderKind;
}

function stateColor(state: PRState): string {
  switch (state) {
    case 'Open':   return 'text-green-400 bg-green-900';
    case 'Merged': return 'text-purple-400 bg-purple-900';
    case 'Draft':  return 'text-gray-400 bg-gray-700';
    case 'Closed': return 'text-red-400 bg-red-900';
  }
}

export function PRPanel(props: Props) {
  const [selected, setSelected] = createSignal<PR | null>(null);
  const [creating, setCreating] = createSignal(false);
  const [newTitle, setNewTitle] = createSignal('');
  const [newHead, setNewHead] = createSignal('');
  const [newBase, setNewBase] = createSignal('main');
  const [createError, setCreateError] = createSignal<string | null>(null);

  const [prs, { refetch }] = createResource<PR[]>(() =>
    invoke<PR[]>('cmd_list_prs', {
      provider: props.provider,
      repoOwner: props.repoOwner,
      repoName: props.repoName,
    }).catch(() => [])
  );

  const submitCreate = async () => {
    if (!newTitle().trim() || !newHead().trim()) return;
    setCreateError(null);
    try {
      await invoke('cmd_create_pr', {
        provider: props.provider,
        repoOwner: props.repoOwner,
        repoName: props.repoName,
        title: newTitle(),
        description: null,
        head: newHead(),
        base: newBase(),
      });
      setCreating(false);
      setNewTitle('');
      setNewHead('');
      refetch();
    } catch (e: unknown) {
      setCreateError(typeof e === 'string' ? e : 'Failed to create PR');
    }
  };

  return (
    <div class="flex flex-col h-full">
      <div class="flex items-center justify-between p-3 border-b border-gray-700">
        <span class="text-white font-semibold text-sm">Pull Requests</span>
        <button
          onClick={() => setCreating((v) => !v)}
          class="text-xs px-2 py-1 bg-green-700 hover:bg-green-600 text-white rounded"
        >
          {creating() ? 'Cancel' : '+ New PR'}
        </button>
      </div>

      <Show when={creating()}>
        <div class="p-3 border-b border-gray-700 space-y-2">
          <input
            placeholder="Title"
            value={newTitle()}
            onInput={(e) => setNewTitle(e.currentTarget.value)}
            class="w-full bg-gray-800 border border-gray-600 rounded px-2 py-1 text-sm text-white placeholder-gray-500"
          />
          <div class="flex gap-2">
            <input
              placeholder="head branch"
              value={newHead()}
              onInput={(e) => setNewHead(e.currentTarget.value)}
              class="flex-1 bg-gray-800 border border-gray-600 rounded px-2 py-1 text-xs text-white placeholder-gray-500"
            />
            <span class="text-gray-500 text-xs self-center">→</span>
            <input
              placeholder="base"
              value={newBase()}
              onInput={(e) => setNewBase(e.currentTarget.value)}
              class="flex-1 bg-gray-800 border border-gray-600 rounded px-2 py-1 text-xs text-white placeholder-gray-500"
            />
          </div>
          <Show when={createError()}>
            {(err) => <p class="text-red-400 text-xs">{err()}</p>}
          </Show>
          <button
            onClick={submitCreate}
            class="w-full py-1.5 bg-green-700 hover:bg-green-600 text-white text-sm rounded"
          >
            Create PR
          </button>
        </div>
      </Show>

      <div class="flex-1 overflow-auto">
        <Show when={prs.loading}>
          <div class="p-4 text-gray-500 text-sm">Loading…</div>
        </Show>
        <Show when={!prs.loading && prs()?.length === 0}>
          <div class="p-4 text-gray-500 text-sm">No open PRs</div>
        </Show>
        <For each={prs()}>
          {(pr) => (
            <button
              onClick={() => setSelected((s) => (s?.id === pr.id ? null : pr))}
              class={`w-full text-left p-3 border-b border-gray-700 hover:bg-gray-800 ${
                selected()?.id === pr.id ? 'bg-gray-800' : ''
              }`}
            >
              <div class="flex items-start gap-2">
                <span class={`text-xs font-bold px-1.5 py-0.5 rounded ${stateColor(pr.state)}`}>
                  {pr.state}
                </span>
                <div class="flex-1 min-w-0">
                  <p class="text-white text-sm font-medium truncate">{pr.title}</p>
                  <p class="text-gray-400 text-xs">#{pr.number} by {pr.author}</p>
                  <p class="text-gray-500 text-xs">{pr.head_branch} → {pr.base_branch}</p>
                </div>
              </div>
            </button>
          )}
        </For>
      </div>

      <Show when={selected()}>
        {(pr) => (
          <div class="p-3 border-t border-gray-700 bg-gray-800 text-sm">
            <Show when={pr().description}>
              {(desc) => <p class="text-gray-300 mb-2 text-xs">{desc()}</p>}
            </Show>
            <a
              href={pr().url}
              target="_blank"
              rel="noopener noreferrer"
              class="text-blue-400 hover:underline text-xs"
            >
              Open in {props.provider} ↗
            </a>
          </div>
        )}
      </Show>
    </div>
  );
}
