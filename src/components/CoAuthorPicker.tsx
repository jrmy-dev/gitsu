import { createEffect, createResource, createSignal, For, on, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import type { AuthorInfo } from '../types';
import { filterAuthors, parseCoAuthor } from '../utils/commitMessage';
import { fitMenu } from '../utils/menuPlacement';
import { Icon } from '../icons';
import { formatShortcut } from '../keys';

interface CoAuthorPickerProps {
  repoId: string | null;
  value:  AuthorInfo[];
  onChange: (authors: AuthorInfo[]) => void;
}

let nextId = 0;

/** Co-authors of the next commit: a filterable list of the repository's authors, or `Name <email>`. */
export function CoAuthorPicker(props: CoAuthorPickerProps) {
  const listId = `coauthor-list-${++nextId}`;
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [active, setActive] = createSignal(0);
  let toggleEl: HTMLButtonElement | undefined;
  let popoverEl: HTMLDivElement | undefined;

  // Loaded when the picker opens, so the history walk never slows the composer down.
  const [authors] = createResource(
    () => (open() && props.repoId) || null,
    (repoId) => invoke<AuthorInfo[]>('cmd_list_authors', { repoId, limit: 200 }).catch(() => []),
  );
  const matches = () => filterAuthors(authors() ?? [], query(), props.value.map(a => a.email));
  const typed = () => parseCoAuthor(query());

  createEffect(on(query, () => setActive(0), { defer: true }));

  // Measured after the list has rendered (a microtask saw it empty, so the side depended on font loading), and again
  // when the results change. Above the trigger, never over it: below only when there is no room above.
  function place() {
    requestAnimationFrame(() => {
      const r = toggleEl?.getBoundingClientRect();
      if (!popoverEl || !r) return;
      const h = popoverEl.getBoundingClientRect().height;
      fitMenu(popoverEl, r.left, r.top - h - 4 >= 8 ? r.top - h - 4 : r.bottom + 4);
    });
  }
  createEffect(on(() => open() && [matches().length, authors.loading], (isOpen) => { if (isOpen) place(); }));

  function close(refocus: boolean) {
    setOpen(false);
    setQuery('');
    if (refocus) toggleEl?.focus();
  }

  function add(author: AuthorInfo) {
    const email = author.email.toLowerCase();
    if (!props.value.some(a => a.email.toLowerCase() === email)) props.onChange([...props.value, author]);
    setQuery('');
  }

  function remove(author: AuthorInfo) {
    props.onChange(props.value.filter(a => a !== author));
  }

  function onKeyDown(e: KeyboardEvent) {
    const count = matches().length;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (count) setActive(i => (i + 1) % count);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (count) setActive(i => (i - 1 + count) % count);
    } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      const author = typed() ?? matches()[active()];
      if (author) add(author);
    } else if (e.key === 'Escape') {
      // Closes the picker only, not the panel or dialog around it.
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  }

  return (
    <div
      class="composer-coauthors"
      onFocusOut={e => {
        if (open() && !e.currentTarget.contains(e.relatedTarget as Node | null)) close(false);
      }}
    >
      <For each={props.value}>
        {(author) => (
          <span class="coauthor-chip" title={`${author.name} <${author.email}>`}>
            {author.name}
            <button type="button" aria-label={`Remove co-author ${author.name}`} onClick={() => remove(author)}>{Icon.cross(10)}</button>
          </span>
        )}
      </For>
      <button
        ref={toggleEl}
        type="button"
        class="coauthor-add"
        aria-haspopup="listbox"
        aria-expanded={open()}
        aria-label="Add a co-author"
        title="Add a co-author"
        disabled={!props.repoId}
        onClick={() => (open() ? close(false) : setOpen(true))}
      >
        {Icon.plus(10)}
        {/* A narrow composer shows the icon only (layout.css); the name stays the same at every width. */}
        <span class="lbl-full">Co-author</span>
      </button>
      <Show when={open()}>
        <div class="coauthor-popover" ref={(el) => { popoverEl = el; place(); }}>
          <input
            ref={el => queueMicrotask(() => el.focus())}
            class="form-input"
            role="combobox"
            aria-label="Add a co-author"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={!typed() && matches().length ? `${listId}-${active()}` : undefined}
            placeholder="Search or type Name <email>"
            value={query()}
            onInput={e => setQuery(e.currentTarget.value)}
            onKeyDown={onKeyDown}
          />
          <ul id={listId} class="coauthor-list" role="listbox" aria-label="Authors">
            <For each={matches()}>
              {(author, i) => (
                <li
                  id={`${listId}-${i()}`}
                  role="option"
                  aria-selected={i() === active()}
                  classList={{ active: i() === active() }}
                  onMouseDown={e => { e.preventDefault(); add(author); }}
                  onMouseEnter={() => setActive(i())}
                >
                  <span>{author.name}</span>
                  <span class="coauthor-email">{author.email}</span>
                </li>
              )}
            </For>
          </ul>
          <p class="coauthor-hint" aria-live="polite">
            {typed()
              ? `${formatShortcut('Enter')} adds ${typed()!.name} <${typed()!.email}>`
              : authors.loading
                ? 'Loading authors…'
                : matches().length ? `↑↓ to choose, ${formatShortcut('Enter')} to add, ${formatShortcut('Escape')} to close` : 'No matching author. Type Name <email> to add someone else.'}
          </p>
        </div>
      </Show>
    </div>
  );
}
