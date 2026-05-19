import { createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { setSelectedCommitSha, getActiveRepo } from '../../stores/repoStore';

const EXAMPLES = [
  'Why did we add Tauri?',
  'Commits that touched vercel config',
  'Last week, by Jérémy',
];

interface SearchResult {
  sha:     string;
  message: string;
  reason:  string;
}

export function SemanticSearch() {
  const [query,   setQuery]   = createSignal('');
  const [results, setResults] = createSignal<SearchResult[]>([]);
  const [loading, setLoading] = createSignal(false);

  async function doSearch() {
    if (!query()) return;
    setLoading(true); setResults([]);
    try {
      const r = await invoke<SearchResult[]>('cmd_semantic_search', {
        repoId: getActiveRepo()?.id,
        query: query(),
      });
      setResults(r);
    } catch {}
    setLoading(false);
  }

  return (
    <ModalFrame title="Semantic Search" width={640}>
      <div style="display:flex;flex-direction:column;gap:10px">
        <div style="display:flex;gap:6px">
          <div class="filter-search" style="flex:1">
            <svg class="filter-search-icon" width="14" height="14" viewBox="0 0 14 14" fill="none">
              <path d="M6.5 1.5l.6 1.8L10 4l-2.9.8L6.5 7l-.6-1.8L3 4l2.9-.8L6.5 1.5Z" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>
            </svg>
            <input
              class="filter-input"
              autofocus
              placeholder="Ask anything about your git history…"
              value={query()}
              onInput={e => setQuery(e.currentTarget.value)}
              onKeyDown={e => e.key === 'Enter' && doSearch()}
            />
          </div>
          <button class="btn-primary" onClick={doSearch} disabled={!query() || loading()}>
            {loading() ? '…' : 'Ask'}
          </button>
        </div>

        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <For each={EXAMPLES}>
            {(ex) => (
              <button
                class="search-example-chip"
                onClick={() => { setQuery(ex); doSearch(); }}
              >{ex}</button>
            )}
          </For>
        </div>

        <Show when={loading()}>
          <div class="search-loading">
            <div class="spinner" />
            <span style="font-family:'Geist Mono',monospace;font-size:12px;color:var(--accent-2)">searching…</span>
          </div>
        </Show>

        <For each={results()}>
          {(r) => (
            <div
              class="search-result-card"
              onClick={() => { setSelectedCommitSha(r.sha); closeModal(); }}
            >
              <div class="src-header">
                <span class="src-subject">{r.message}</span>
                <code class="src-sha">{r.sha.slice(0, 7)}</code>
              </div>
              <p class="src-reason">{r.reason}</p>
            </div>
          )}
        </For>
      </div>
    </ModalFrame>
  );
}
