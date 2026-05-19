import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from './Toast';
import { PRSummaryGenerator } from './PRSummaryGenerator';

interface PR {
  id: number;
  title: string;
  author: string;
  status: string; // "open" | "closed" | "draft"
  created_at: string;
  comments: number;
  url: string;
}

interface Props {
  repoId: string | null;
  repoOwner?: string;
  repoName?: string;
}

export function PullRequestPanel(props: Props) {
  const [filter, setFilter] = createSignal<'all' | 'open' | 'closed' | 'draft'>('open');
  const [showSummaryGenerator, setShowSummaryGenerator] = createSignal(false);
  const [baseSha, setBaseSha] = createSignal('');
  const [headSha, setHeadSha] = createSignal('');

  const [prs] = createResource(
    () => ({ repoId: props.repoId, owner: props.repoOwner, name: props.repoName, key: filter() }),
    async ({ repoId, owner, name }) => {
      if (!repoId || !owner || !name) return [];
      try {
        const result = await invoke<PR[]>('cmd_list_prs', {
          provider: 'GitHub',
          repo_owner: owner,
          repo_name: name,
        });
        return result;
      } catch (e) {
        showToast(`Failed to load PRs: ${e}`, 'error');
        return [];
      }
    }
  );

  const filteredPRs = () => {
    const all = prs() || [];
    const f = filter();
    if (f === 'all') return all;
    return all.filter(pr => pr.status === f);
  };

  const statusColor = (status: string) => {
    switch (status) {
      case 'open':
        return 'text-green-400';
      case 'closed':
        return 'text-red-400';
      case 'draft':
        return 'text-yellow-400';
      default:
        return 'text-gray-400';
    }
  };

  const statusBg = (status: string) => {
    switch (status) {
      case 'open':
        return 'bg-green-900';
      case 'closed':
        return 'bg-red-900';
      case 'draft':
        return 'bg-yellow-900';
      default:
        return 'bg-gray-900';
    }
  };

  return (
    <div class="flex flex-col h-full bg-gray-900 border-r border-gray-700">
      {/* Header */}
      <div class="px-3 py-2 border-b border-gray-700 bg-gray-800">
        <div style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', 'margin-bottom': '4px' }}>
          <div>
            <span class="text-xs font-bold text-gray-300 uppercase tracking-wider">Pull Requests</span>
            <p class="text-xs text-gray-500 mt-1">{props.repoOwner}/{props.repoName}</p>
          </div>
          <button
            class="btn-sm icon"
            title="Generate PR summary"
            onClick={() => setShowSummaryGenerator(v => !v)}
            style={{ "flex-shrink": 0 }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
              <path d="M2 3h12M2 8h12M2 13h8"/>
            </svg>
          </button>
        </div>
      </div>

      {/* PR Summary Generator */}
      <Show when={showSummaryGenerator()}>
        <div style={{ padding: '8px', background: 'var(--bg)', 'border-bottom': '1px solid var(--border-strong)' }}>
          <div style={{ 'font-size': '11px', color: 'var(--fg-3)', 'margin-bottom': '6px', 'font-weight': 500 }}>Generate PR Summary</div>
          <div style={{ display: 'flex', gap: '4px', 'margin-bottom': '6px' }}>
            <input
              type="text"
              placeholder="Base SHA"
              value={baseSha()}
              onInput={(e) => setBaseSha(e.currentTarget.value)}
              style={{ flex: 1, 'font-size': '11px', padding: '4px 6px', background: 'var(--bg-2)', border: '1px solid var(--border-strong)', 'border-radius': '4px', color: 'var(--fg-2)' }}
            />
            <input
              type="text"
              placeholder="Head SHA"
              value={headSha()}
              onInput={(e) => setHeadSha(e.currentTarget.value)}
              style={{ flex: 1, 'font-size': '11px', padding: '4px 6px', background: 'var(--bg-2)', border: '1px solid var(--border-strong)', 'border-radius': '4px', color: 'var(--fg-2)' }}
            />
          </div>
          <PRSummaryGenerator
            repoId={props.repoId || ''}
            baseSha={baseSha()}
            headSha={headSha()}
            onGenerated={(summary) => {
              showToast('Summary generated! Copy and use in your PR', 'success');
            }}
          />
        </div>
      </Show>

      {/* Filters */}
      <div class="flex gap-1 px-3 py-2 border-b border-gray-700 bg-gray-800">
        {(['all', 'open', 'closed', 'draft'] as const).map(f => (
          <button
            onClick={() => setFilter(f)}
            class={`px-2 py-0.5 text-xs rounded transition ${
              filter() === f
                ? 'bg-blue-600 text-white'
                : 'bg-gray-700 text-gray-300 hover:bg-gray-600'
            }`}
          >
            {f === 'all' ? 'All' : f.charAt(0).toUpperCase() + f.slice(1)}
          </button>
        ))}
      </div>

      {/* PR List */}
      <div class="flex-1 overflow-auto">
        <Show when={filteredPRs().length > 0} fallback={
          <div class="p-3 text-xs text-gray-500 text-center">
            No pull requests
          </div>
        }>
          <For each={filteredPRs()}>
            {(pr) => (
              <a
                href={pr.url}
                target="_blank"
                rel="noopener"
                class="block px-3 py-2 border-b border-gray-800 hover:bg-gray-800 transition text-decoration-none"
              >
                <div class="flex items-start justify-between gap-2 mb-1">
                  <div class="flex-1 min-w-0">
                    <p class="text-xs font-medium text-gray-200 truncate hover:text-gray-100">
                      #{pr.id} {pr.title}
                    </p>
                    <p class="text-xs text-gray-500">by {pr.author}</p>
                  </div>
                  <span class={`px-1.5 py-0.5 text-xs rounded font-mono whitespace-nowrap ${statusBg(pr.status)}`}>
                    <span class={statusColor(pr.status)}>{pr.status}</span>
                  </span>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-xs text-gray-500">
                    {new Date(pr.created_at).toLocaleDateString()}
                  </span>
                  <span class="text-xs text-gray-500">
                    💬 {pr.comments}
                  </span>
                </div>
              </a>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
}
