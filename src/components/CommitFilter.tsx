import { Show } from 'solid-js';
import { commitFilter, setCommitFilter, commitScope, setCommitScope } from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import type { CommitScope } from '../stores/repoStore';
import { shortcutHint } from '../shortcuts';
import { Icon } from '../icons';
import { matchInfo, jumpToMatch } from './graph/graphStore';
import { AuthorFilter } from './graph/AuthorFilter';

interface CommitFilterProps { count: number | null }

const SCOPES: CommitScope[] = ['all', 'local', 'current'];
const SCOPE_LABELS: Record<CommitScope, string> = { all: 'All', local: 'Local', current: 'Current' };
const SCOPE_TITLES: Record<CommitScope, string> = {
  all:     'All branches, remotes, tags and stashes',
  local:   'Hide commits only reachable from remote branches',
  current: 'Only commits reachable from HEAD',
};

/** Total shown next to the filters; with only an author filter applied it also says how many commits match. */
export function commitCountLabel(total: number, match: { count: number; partial?: boolean } | null, hasQuery: boolean): string {
  const noun = `commit${total === 1 ? '' : 's'}`;
  if (match && !hasQuery && match.count === 0) return `0 of ${total} ${noun}`;
  if (match && !hasQuery) return `${match.count}${match.partial ? '+' : ''} of ${total} ${noun}`;
  return `${total} ${noun}`;
}

export function CommitFilter(props: CommitFilterProps) {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      jumpToMatch(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape' && commitFilter()) {
      e.preventDefault();
      e.stopPropagation();
      setCommitFilter('');
    }
  };

  return (
    <div class="filter-row">
      <div class="filter-search">
        <svg class="filter-search-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/>
        </svg>
        <input
          class="filter-input"
          type="text"
          placeholder="Search message, author, SHA…"
          title="Searches the whole history and refs. Terms: author:name, file:path, sha:prefix, message:text; quotes for spaces."
          value={commitFilter()}
          onInput={e => setCommitFilter(e.currentTarget.value)}
          onKeyDown={onKeyDown}
        />
        <Show when={commitFilter().trim() ? matchInfo() : null}>
          {(m) => (
            <span class="filter-matches" classList={{ none: m().count === 0 && !m().partial }} title={m().partial ? 'Still searching the history… Enter: next match · Shift+Enter: previous' : 'Enter: next match · Shift+Enter: previous'}>
              {m().count === 0 ? (m().partial ? 'Searching…' : 'No matches') : `${m().position || '–'} / ${m().count}${m().partial ? '+' : ''}`}
            </span>
          )}
        </Show>
        <Show when={commitFilter().trim() && matchInfo() && matchInfo()!.count > 0}>
          <button class="filter-nav" title="Previous match (Shift+Enter)" onClick={() => jumpToMatch(-1)}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10l4-4 4 4"/></svg>
          </button>
          <button class="filter-nav" title="Next match (Enter)" onClick={() => jumpToMatch(1)}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>
          </button>
        </Show>
        <Show when={commitFilter()}>
          <button class="filter-nav" title="Clear search (Esc)" onClick={() => setCommitFilter('')}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>
          </button>
        </Show>
        <button
          class="filter-ai-pill"
          onClick={() => openModal('search')}
          title={`Search history: rank commits by keywords (${shortcutHint('search')})`}
          aria-label="Search history"
        >
          {Icon.search(11)}
          <span class="filter-ai-pill-text">Search history</span>
        </button>
      </div>

      <AuthorFilter />

      <div class="filter-scope">
        {SCOPES.map(s => (
          <button
            class="scope-btn"
            classList={{ active: commitScope() === s }}
            title={SCOPE_TITLES[s]}
            onClick={() => setCommitScope(s)}
          >
            {SCOPE_LABELS[s]}
          </button>
        ))}
      </div>

      <Show when={props.count !== null}><span class="filter-count">{commitCountLabel(props.count!, matchInfo(), !!commitFilter().trim())}</span></Show>
    </div>
  );
}
