import type { JSX } from 'solid-js';
import { createSignal, createEffect, Show, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';

interface SearchResult {
  sha: string;
  message: string;
  author: string;
  date: number;
  similarity_score: number;
  reason: string;
}

interface SemanticSearchProps {
  repoId: string;
  onSelectCommit?: (sha: string) => void;
}

export function SemanticSearch(props: SemanticSearchProps): JSX.Element {
  const [query, setQuery] = createSignal('');
  const [results, setResults] = createSignal<SearchResult[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [searched, setSearched] = createSignal(false);

  const performSearch = async () => {
    if (!query().trim()) {
      setError('Enter a search query');
      return;
    }

    setLoading(true);
    setError(null);
    setSearched(true);
    try {
      const res = await invoke<SearchResult[]>('cmd_semantic_search', {
        repoId: props.repoId,
        query: query(),
      });
      setResults(res);
      if (res.length === 0) {
        setError('No commits matched your query');
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  const formatDate = (timestamp: number): string => {
    const date = new Date(timestamp * 1000);
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };

  const getScoreColor = (score: number): string => {
    if (score > 0.7) return 'var(--add)';
    if (score > 0.4) return 'var(--accent)';
    return 'var(--fg-2)';
  };

  return (
    <div style={{
      display: 'flex',
      'flex-direction': 'column',
      gap: '12px',
      padding: '12px',
      background: 'var(--bg-1)',
      'border-radius': '8px',
    }}>
      <h3 style={{ margin: '0 0 8px 0', 'font-size': '13px', color: 'var(--fg-0)', 'font-weight': 600 }}>
        🔍 Semantic Search
      </h3>

      <div style={{ display: 'flex', gap: '6px' }}>
        <input
          type="text"
          placeholder="Find commits about... (e.g., 'authentication changes')"
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') performSearch();
          }}
          style={{
            flex: 1,
            'font-size': '12px',
            padding: '8px',
            background: 'var(--bg-0)',
            border: '1px solid var(--line)',
            'border-radius': '4px',
            color: 'var(--fg-1)',
          }}
        />
        <button
          class="btn sm primary"
          onClick={performSearch}
          disabled={loading()}
        >
          {loading() ? 'Searching…' : 'Search'}
        </button>
      </div>

      <Show when={error()}>
        <div style={{
          padding: '8px',
          background: 'var(--rem-soft)',
          color: 'var(--rem)',
          'border-radius': '4px',
          'font-size': '11px',
        }}>
          {error()}
        </div>
      </Show>

      <Show when={searched() && results().length > 0}>
        <div style={{ 'font-size': '11px', color: 'var(--fg-3)', 'margin-bottom': '4px' }}>
          Found {results().length} matching commit{results().length !== 1 ? 's' : ''}
        </div>
      </Show>

      <div style={{
        display: 'flex',
        'flex-direction': 'column',
        gap: '6px',
        'max-height': '400px',
        'overflow-y': 'auto',
      }}>
        <For each={results()}>
          {(result) => (
            <div
              style={{
                padding: '8px',
                background: 'var(--bg-0)',
                'border-left': `3px solid ${getScoreColor(result.similarity_score)}`,
                'border-radius': '4px',
                cursor: 'pointer',
                transition: 'background 0.2s',
              }}
              onMouseEnter={(e) => {
                (e.currentTarget as HTMLElement).style.background = 'var(--bg-2)';
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLElement).style.background = 'var(--bg-0)';
              }}
              onClick={() => props.onSelectCommit?.(result.sha)}
            >
              <div style={{ display: 'flex', 'justify-content': 'space-between', 'align-items': 'center', 'margin-bottom': '4px' }}>
                <code style={{
                  'font-size': '11px',
                  'font-family': 'var(--font-mono)',
                  color: 'var(--accent)',
                }}>
                  {result.sha.slice(0, 12)}
                </code>
                <span style={{
                  'font-size': '10px',
                  'font-weight': 600,
                  color: getScoreColor(result.similarity_score),
                }}>
                  {(result.similarity_score * 100).toFixed(0)}%
                </span>
              </div>
              <p style={{
                margin: '0 0 4px 0',
                'font-size': '11px',
                color: 'var(--fg-1)',
                'line-height': 1.3,
              }}>
                {result.message}
              </p>
              <div style={{
                display: 'flex',
                'justify-content': 'space-between',
                'font-size': '10px',
                color: 'var(--fg-3)',
              }}>
                <span>{result.author}</span>
                <span>{formatDate(result.date)}</span>
              </div>
              <Show when={result.reason}>
                <div style={{
                  'font-size': '10px',
                  color: 'var(--fg-2)',
                  'margin-top': '4px',
                  'font-style': 'italic',
                }}>
                  Reason: {result.reason}
                </div>
              </Show>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
