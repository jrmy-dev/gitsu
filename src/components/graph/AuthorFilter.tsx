// Graph author filter: pick one or more authors of the history; non-matching commits are
// dimmed and the search counter / Enter navigation cover the whole history.
import { createMemo, createResource, createSignal, For, onCleanup, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { activeRepoId, getActiveRepo, repoVersion } from '../../stores/repoStore';
import { authorFilter, setAuthorFilter } from './graphStore';
import { graphFilterOf, graphPrefsFor } from './graphPrefs';
import { authorKey } from './historySearch';
import { AuthorAvatar } from './AuthorAvatar';

interface AuthorCount { name: string; email: string; commits: number }

/** Authors whose name or e-mail contains `q` (all when empty), selected ones first. */
export function filterAuthors(list: readonly AuthorCount[], q: string, selected: readonly string[]): AuthorCount[] {
  const t = q.trim().toLowerCase();
  const shown = t ? list.filter(a => a.name.toLowerCase().includes(t) || a.email.toLowerCase().includes(t)) : [...list];
  const sel = new Set(selected);
  return shown.sort((a, b) => Number(sel.has(authorKey(b.name, b.email))) - Number(sel.has(authorKey(a.name, a.email))));
}

export function toggleAuthor(selected: readonly string[], key: string): string[] {
  return selected.includes(key) ? selected.filter(k => k !== key) : [...selected, key];
}

const MAX_LISTED = 200;

export function AuthorFilter(): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal('');
  let root!: HTMLDivElement;

  const [authors] = createResource(
    () => {
      const id = activeRepoId();
      return open() && id ? { id, v: repoVersion(), filter: graphFilterOf(graphPrefsFor(getActiveRepo()?.path)) } : undefined;
    },
    ({ id, filter }) => invoke<AuthorCount[]>('cmd_graph_authors', { repoId: id, filter }).catch(() => [] as AuthorCount[]),
  );
  const shown = createMemo(() => filterAuthors(authors.latest ?? [], query(), authorFilter()).slice(0, MAX_LISTED));

  const onDown = (e: MouseEvent) => { if (!root.contains(e.target as Node)) setOpen(false); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && open()) { e.stopPropagation(); setOpen(false); } };
  window.addEventListener('mousedown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  onCleanup(() => { window.removeEventListener('mousedown', onDown, true); window.removeEventListener('keydown', onKey, true); });

  return (
    <div class="author-filter" ref={root}>
      <button
        class="scope-btn"
        classList={{ active: authorFilter().length > 0 }}
        title="Filter the graph by author"
        aria-haspopup="true"
        aria-expanded={open()}
        onClick={() => setOpen(o => !o)}
      >
        Authors<Show when={authorFilter().length}> · {authorFilter().length}</Show>
      </button>
      <Show when={open()}>
        <div class="author-filter-pop" role="dialog" aria-label="Filter by author">
          <input
            class="form-input author-filter-input"
            placeholder="Filter authors…"
            aria-label="Filter authors"
            value={query()}
            autofocus
            onInput={e => setQuery(e.currentTarget.value)}
          />
          {/* Real checkboxes in a labelled group: an option role would flatten them and promise arrow keys. */}
          <div class="author-filter-list" role="group" aria-label="Authors">
            <Show when={!authors.loading || authors.latest !== undefined} fallback={<div class="author-filter-empty">Loading authors…</div>}>
              <For each={shown()} fallback={<div class="author-filter-empty">{query().trim() ? `No author matches “${query().trim()}”` : 'No authors'}</div>}>
                {(a) => {
                  const key = authorKey(a.name, a.email);
                  const on = () => authorFilter().includes(key);
                  return (
                    <label class="author-filter-row">
                      <input type="checkbox" checked={on()} onChange={() => setAuthorFilter(toggleAuthor(authorFilter(), key))} />
                      <AuthorAvatar name={a.name} email={a.email} size={16} />
                      <span class="author-filter-name" title={a.email}>{a.name || a.email}</span>
                      <span class="author-filter-count">{a.commits}</span>
                    </label>
                  );
                }}
              </For>
            </Show>
          </div>
          {/* Clear only exists while a filter does: a dead Clear under an unfiltered list explained nothing. */}
          <Show when={authorFilter().length > 0}>
            <div class="author-filter-foot">
              <button class="btn-secondary" onClick={() => setAuthorFilter([])}>Clear</button>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}
