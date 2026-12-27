import { createResource, createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { errorMessage } from '../../utils/errorHandler';
import { formatDate } from '../../utils/dateFormat';
import { suggestSearchTerms } from '../../utils/searchTerms';
import { setSelectedCommitSha, getActiveRepo } from '../../stores/repoStore';
import type { CommitInfo } from '../../types';
import { Icon } from '../../icons';

interface SearchResult {
  sha:     string;
  message: string;
  author?: string;
  date?:   number;
  reason:  string;
}

/**
 * History search. The backend ranks recent commit messages by keyword overlap (no AI model
 * is involved), so the copy says exactly that.
 */
export function SemanticSearch() {
  const [query,   setQuery]   = createSignal('');
  const [results, setResults] = createSignal<SearchResult[]>([]);
  const [loading, setLoading] = createSignal(false);

  const [error, setError] = createSignal<string | null>(null);
  const [searched, setSearched] = createSignal(false);

  // Suggestions come from this repository's recent subjects, never from canned examples.
  const [suggestions] = createResource(
    () => getActiveRepo()?.id,
    async (repoId) => {
      try {
        const commits = await invoke<CommitInfo[]>('cmd_list_commits', { repoId, maxCount: 150 });
        return suggestSearchTerms(commits.map(c => c.message_short ?? c.message ?? ''));
      } catch {
        return [];
      }
    },
  );

  async function doSearch() {
    const repoId = getActiveRepo()?.id;
    const q = query().trim();
    if (!q || !repoId || loading()) return;
    setLoading(true); setResults([]); setError(null);
    try {
      const r = await invoke<SearchResult[]>('cmd_semantic_search', { repoId, query: q });
      setResults(r);
    } catch (e) {
      setError(errorMessage(e, 'Search failed'));
    } finally {
      setSearched(true);
      setLoading(false);
    }
  }

  function pick(sha: string) {
    setSelectedCommitSha(sha);
    closeModal();
  }

  return (
    <ModalFrame
      title="Search history"
      subtitle="Ranks the subjects of the last 300 commits by matching keywords"
      width={640}
      anchorTop
      onSubmit={() => void doSearch()}
    >
      <div class="search-modal">
        <div class="search-modal-row">
          <div class="filter-search search-modal-field">
            <span class="filter-search-icon" aria-hidden="true">{Icon.search(13)}</span>
            <input
              class="filter-input"
              autofocus
              aria-label="Search keywords"
              placeholder="Keywords, e.g. a feature, file or component name"
              value={query()}
              onInput={e => setQuery(e.currentTarget.value)}
            />
          </div>
          <button class="btn-primary" onClick={() => void doSearch()} disabled={!query().trim() || loading()} aria-busy={loading() ? 'true' : undefined}>
            {loading() ? 'Searching…' : 'Search'}
          </button>
        </div>

        <Show when={(suggestions() ?? []).length > 0 && !searched()}>
          <div class="search-suggestions">
            <span class="search-suggestions-label">Frequent in this repository</span>
            <For each={suggestions()}>
              {(term) => (
                <button class="search-example-chip" onClick={() => { setQuery(term); void doSearch(); }}>{term}</button>
              )}
            </For>
          </div>
        </Show>

        <Show when={error()}>
          <div class="repo-picker-error" role="alert"><span>{error()}</span></div>
        </Show>
        <Show when={searched() && !loading() && !error() && results().length === 0}>
          <div class="dv-empty dv-state" role="status">
            <div class="dv-state-title">No commits match</div>
            <div class="dv-state-sub">No commit subject contains these keywords. Try other ones.</div>
          </div>
        </Show>

        <div class="search-results" role="list">
          <For each={results()}>
            {(r) => (
              <div
                class="search-result-card"
                role="listitem"
                tabIndex={0}
                onClick={() => pick(r.sha)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); pick(r.sha); } }}
              >
                <div class="src-header">
                  <span class="src-subject">{r.message}</span>
                  <code class="src-sha">{r.sha.slice(0, 7)}</code>
                </div>
                <p class="src-reason">
                  <Show when={r.author}>{r.author}</Show>
                  <Show when={r.date}>{' · '}{formatDate(r.date!)}</Show>
                  <Show when={r.reason}>{r.author || r.date ? ' · ' : ''}{r.reason}</Show>
                </p>
              </div>
            )}
          </For>
        </div>
      </div>
    </ModalFrame>
  );
}
