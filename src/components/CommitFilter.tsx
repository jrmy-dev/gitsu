import { Show, createEffect, createSignal, onCleanup } from 'solid-js';
import { commitFilter, setCommitFilter, commitScope, setCommitScope } from '../stores/repoStore';
import type { CommitScope } from '../stores/repoStore';
import { formatShortcut, shortcutHint } from '../shortcuts';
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
  // With an author filter alone, the count says how many commits match ("7 of 27 commits"). A text query already shows
  // its count inside the field ("5 matches"), so the label goes back to the total: the count is said once.
  // A search still scanning with nothing found yet keeps the total rather than a premature "0 of".
  // Screen readers get the match count either way: the in-field count is not announced.
  const countLabel = (spoken = false) => {
    const m = matchInfo();
    return commitCountLabel(props.count!, m && m.partial && m.count === 0 ? null : m, !spoken && !!commitFilter().trim());
  };
  // An author filter alone shows how many commits match: the narrow row keeps that answer as "7/27" (layout.css).
  const filteredShort = () => {
    const m = matchInfo();
    if (!m || commitFilter().trim() || (m.partial && m.count === 0) || props.count === null) return null;
    return `${m.count}${m.partial ? '+' : ''}/${props.count}`;
  };
  // Screen readers hear the count even when the narrow layout hides it; settled, so a scan in progress is not read out at every step.
  const [announced, setAnnounced] = createSignal('');
  createEffect(() => {
    const text = props.count === null ? '' : countLabel(true);
    const t = setTimeout(() => setAnnounced(text), 600);
    onCleanup(() => clearTimeout(t));
  });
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
          placeholder="Find by message, author or SHA…"
          title="Searches the whole history and refs. Terms: author:name, file:path, sha:prefix, message:text; quotes for spaces."
          value={commitFilter()}
          onInput={e => setCommitFilter(e.currentTarget.value)}
          onKeyDown={onKeyDown}
        />
        <Show when={commitFilter().trim() ? matchInfo() : null}>
          {(m) => (
            <span class="filter-matches" classList={{ none: m().count === 0 && !m().partial }} title={`${m().partial ? 'Still searching the history… ' : ''}${formatShortcut('Enter')}: next match · ${formatShortcut('Shift+Enter')}: previous`}>
              {m().count === 0 ? (m().partial ? 'Searching…' : 'No matches')
                : m().position ? `${m().position} of ${m().count}${m().partial ? '+' : ''}`
                : `${m().count}${m().partial ? '+' : ''} match${m().count === 1 && !m().partial ? '' : 'es'}`}
            </span>
          )}
        </Show>
        <Show when={commitFilter().trim() && matchInfo() && matchInfo()!.count > 0}>
          <button class="filter-nav" title={`Previous match (${formatShortcut('Shift+Enter')})`} onClick={() => jumpToMatch(-1)}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10l4-4 4 4"/></svg>
          </button>
          <button class="filter-nav" title={`Next match (${formatShortcut('Enter')})`} onClick={() => jumpToMatch(1)}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>
          </button>
        </Show>
        <Show when={commitFilter()}>
          <button class="filter-nav" title={`Clear search (${formatShortcut('Escape')})`} onClick={() => setCommitFilter('')}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>
          </button>
        </Show>
        {/* Search history lives in the toolbar; the empty field only shows how to reach it from the keyboard. */}
        <Show when={!commitFilter() && shortcutHint('filterCommits')}>
          {(k) => <kbd class="filter-kbd" aria-hidden="true">{k()}</kbd>}
        </Show>
      </div>

      <AuthorFilter />

      <div class="filter-scope">
        {SCOPES.map(s => (
          <button
            class="scope-btn"
            classList={{ active: commitScope() === s }}
            aria-pressed={commitScope() === s}
            title={SCOPE_TITLES[s]}
            onClick={() => setCommitScope(s)}
          >
            {SCOPE_LABELS[s]}
          </button>
        ))}
      </div>

      <Show when={props.count !== null}>
        <span class="filter-count" classList={{ filtered: !!filteredShort() }} aria-hidden="true">
          <span class="filter-count-long">{countLabel()}</span>
          <Show when={filteredShort()}>{(t) => <span class="filter-count-short">{t()}</span>}</Show>
        </span>
      </Show>
      <span class="sr-only" role="status" aria-live="polite">{announced()}</span>
    </div>
  );
}
