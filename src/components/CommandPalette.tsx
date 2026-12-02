import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show } from 'solid-js';
import { activeModal, closeModal } from '../stores/appStore';
import { activeRepoId } from '../stores/repoStore';
import {
  actionState, allActions, bindingsOf, CATEGORY_ORDER, getPicker, noteRecentAction, recentActions, runAction,
  type AppAction, type PaletteProps, type PickerItem, type PickerResult,
} from '../actions/registry';
import { formatShortcut } from '../keys';
import { highlightSegments, rankFuzzy } from '../utils/fuzzy';
import { nextIndex, setupDialogFocus } from '../utils/a11y';
import { errorMessage } from '../utils/errorHandler';
import { showToast } from './Toast';

const MAX_ROWS = 200;
const PAGE = 8;

type Row =
  | { kind: 'action'; key: string; action: AppAction; indices: number[]; recent: boolean }
  | { kind: 'item'; key: string; item: PickerItem; indices: number[] };

/** Recent actions first (most recent on top), then the rest by category. */
export function orderActions(list: AppAction[], recent: readonly string[]): AppAction[] {
  const rank = (a: AppAction) => {
    const r = recent.indexOf(a.id);
    return r >= 0 ? r - recent.length : CATEGORY_ORDER.indexOf(a.category);
  };
  return list
    .map((a, i) => ({ a, i, r: rank(a) }))
    .sort((x, y) => x.r - y.r || x.i - y.i)
    .map(x => x.a);
}

/** Fuzzy-ranked actions; recently used ones get a boost that fades with their age. */
export function rankActions(list: AppAction[], query: string, recent: readonly string[]) {
  return rankFuzzy(list, query, a => a.title, a => `${a.category} ${(a.keywords ?? []).join(' ')}`)
    .map(r => {
      const i = recent.indexOf(r.item.id);
      return { ...r, score: r.score + (i >= 0 ? 12 - i : 0) };
    })
    .sort((a, b) => b.score - a.score);
}

/** Stable partition: unavailable rows go last so the default selection is always usable. */
export function disabledLast<T>(rows: T[], isDisabled: (row: T) => boolean): T[] {
  const ok: T[] = [];
  const blocked: T[] = [];
  for (const r of rows) (isDisabled(r) ? blocked : ok).push(r);
  return blocked.length ? [...ok, ...blocked] : rows;
}

function Highlighted(props: { text: string; indices: number[] }) {
  return (
    <For each={highlightSegments(props.text, props.indices)}>
      {(seg) => (seg.hit ? <mark class="palette-hit">{seg.text}</mark> : <>{seg.text}</>)}
    </For>
  );
}

export function CommandPalette() {
  const initial = (activeModal()?.props ?? {}) as PaletteProps;
  const [pickerId, setPickerId] = createSignal<string | null>(initial.picker ?? null);
  const [query, setQuery] = createSignal(initial.query ?? '');
  const [active, setActive] = createSignal(0);
  const [result, setResult] = createSignal<PickerResult | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const listId = createUniqueId();
  let panelEl!: HTMLDivElement;
  let inputEl!: HTMLInputElement;

  const picker = () => {
    const id = pickerId();
    return id ? getPicker(id) ?? null : null;
  };

  let loadSeq = 0;
  createEffect(on(pickerId, (id) => {
    const seq = ++loadSeq;
    setResult(null);
    setLoadError(null);
    const p = id ? getPicker(id) : undefined;
    if (!p) return;
    if (p.needsRepo && !activeRepoId()) { setLoadError('Open a repository first'); return; }
    setLoading(true);
    Promise.resolve()
      .then(() => p.load())
      .then(
        (r) => { if (seq === loadSeq) setResult(Array.isArray(r) ? { items: r } : r); },
        (e) => { if (seq === loadSeq) setLoadError(errorMessage(e, 'Could not load the list')); },
      )
      .finally(() => { if (seq === loadSeq) setLoading(false); });
  }));

  // Ranked once per query: file lists can hold 100,000 entries.
  const pickerMatches = createMemo(() => {
    if (!pickerId()) return [];
    const items = result()?.items ?? [];
    const q = query().trim();
    return q
      ? rankFuzzy(items, q, i => i.label, i => i.search ?? i.detail ?? '')
      : items.map(item => ({ item, indices: [] as number[] }));
  });

  const rows = createMemo<Row[]>(() => {
    const q = query().trim();
    if (pickerId()) {
      const matches = disabledLast(pickerMatches(), r => !!r.item.disabledReason);
      return matches.slice(0, MAX_ROWS).map(r => ({ kind: 'item', key: r.item.id, item: r.item, indices: r.indices }));
    }
    const recent = recentActions();
    const list = allActions().filter(a => !a.hidden && (a.scope ?? 'global') === 'global');
    if (!q) {
      return disabledLast(orderActions(list, recent), a => !actionState(a).enabled).map(a => ({ kind: 'action', key: a.id, action: a, indices: [], recent: recent.includes(a.id) }));
    }
    return disabledLast(rankActions(list, q, recent), r => !actionState(r.item).enabled).map(r => ({ kind: 'action', key: r.item.id, action: r.item, indices: r.indices, recent: recent.includes(r.item.id) }));
  });

  // A new query or mode starts at the top.
  createEffect(on([query, pickerId, result], () => setActive(0), { defer: true }));

  const optionId = (i: number) => `${listId}-${i}`;

  function scrollActiveIntoView() {
    queueMicrotask(() => document.getElementById(optionId(active()))?.scrollIntoView({ block: 'nearest' }));
  }

  function enterPicker(id: string) {
    setPickerId(id);
    setQuery('');
    inputEl?.focus();
  }

  function choose(row: Row | undefined) {
    if (!row) return;
    if (row.kind === 'action') {
      const a = row.action;
      const st = actionState(a);
      if (!st.enabled) { showToast(st.reason ?? 'Not available right now', 'info', a.title); return; }
      if (a.picker && getPicker(a.picker)) { noteRecentAction(a.id); enterPicker(a.picker); return; }
      closeModal();
      runAction(a);
      return;
    }
    const p = picker();
    if (!p) return;
    if (row.item.disabledReason) { showToast(row.item.disabledReason, 'info', row.item.label); return; }
    closeModal();
    void p.pick(row.item);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.isComposing) return;
    const count = rows().length;
    switch (e.key) {
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        closeModal();
        return;
      case 'Enter':
        e.preventDefault();
        choose(rows()[active()]);
        return;
      case 'ArrowDown':
      case 'ArrowUp': {
        const idx = nextIndex(active(), count, e.key);
        if (idx < 0) return;
        e.preventDefault();
        setActive(idx);
        scrollActiveIntoView();
        return;
      }
      case 'PageDown':
      case 'PageUp':
        if (!count) return;
        e.preventDefault();
        setActive(i => Math.max(0, Math.min(count - 1, i + (e.key === 'PageDown' ? PAGE : -PAGE))));
        scrollActiveIntoView();
        return;
      case 'Backspace':
        // Back from a picker to the action list.
        if (pickerId() && !query()) { e.preventDefault(); setPickerId(null); }
        return;
      case 'Tab':
        e.preventDefault();
        return;
    }
  }

  onMount(() => {
    onCleanup(setupDialogFocus(panelEl, () => inputEl));
  });

  const placeholder = () => picker()?.placeholder ?? 'Type a command…';
  const emptyText = () => {
    if (loading()) return 'Loading…';
    if (loadError()) return loadError();
    if (pickerId() && !picker()) return 'This list is not available';
    return picker()?.emptyText ?? 'No matching command';
  };
  const truncatedNote = () => {
    const total = pickerMatches().length;
    return pickerId() && total > MAX_ROWS ? `Showing ${MAX_ROWS} of ${total.toLocaleString()} matches — type to narrow.` : null;
  };

  return (
    <div class="palette-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) closeModal(); }}>
      <div ref={panelEl} class="palette gitsu-fadein" role="dialog" aria-modal="true" aria-label="Command palette">
        <div class="palette-input-row">
          <Show when={picker()}>
            {(p) => (
              <button
                class="palette-crumb"
                tabIndex={-1}
                title="Back to all commands (Backspace)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { setPickerId(null); inputEl.focus(); }}
              >{p().title}</button>
            )}
          </Show>
          <input
            ref={inputEl}
            class="palette-input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={rows().length ? optionId(active()) : undefined}
            aria-label={picker()?.title ?? 'Command'}
            placeholder={placeholder()}
            spellcheck={false}
            autocomplete="off"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={onKeyDown}
          />
        </div>
        <div class="palette-list" id={listId} role="listbox" aria-label={picker()?.title ?? 'Commands'}>
          <Show when={rows().length > 0} fallback={<div class="palette-empty" role="status">{emptyText()}</div>}>
            <For each={rows()}>
              {(row, i) => {
                const state = () => (row.kind === 'action' ? actionState(row.action) : { enabled: !row.item.disabledReason, reason: row.item.disabledReason });
                const keys = () => (row.kind === 'action' ? bindingsOf(row.action.id)[0] : undefined);
                return (
                  <div
                    id={optionId(i())}
                    class="palette-option"
                    role="option"
                    aria-selected={active() === i()}
                    aria-disabled={!state().enabled}
                    classList={{ active: active() === i(), disabled: !state().enabled }}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => { if (active() !== i()) setActive(i()); }}
                    onClick={() => choose(row)}
                  >
                    <span class="palette-main">
                      <span class="palette-label">
                        <Highlighted text={row.kind === 'action' ? row.action.title : row.item.label} indices={row.indices} />
                      </span>
                      <Show when={row.kind === 'item' && row.item.detail}>
                        <span class="palette-detail">{(row as Extract<Row, { kind: 'item' }>).item.detail}</span>
                      </Show>
                      <Show when={row.kind === 'action'}>
                        <span class="palette-detail">{(row as Extract<Row, { kind: 'action' }>).action.category}</span>
                      </Show>
                      <Show when={!state().enabled && state().reason}>
                        <span class="palette-reason">{state().reason}</span>
                      </Show>
                    </span>
                    <span class="palette-side">
                      <Show when={row.kind === 'action' && row.recent && !query().trim()}>
                        <span class="palette-tag">recent</span>
                      </Show>
                      <Show when={row.kind === 'item' && row.item.hint}>
                        <span class="palette-tag">{(row as Extract<Row, { kind: 'item' }>).item.hint}</span>
                      </Show>
                      <Show when={keys()}>
                        {(k) => <kbd class="palette-kbd">{formatShortcut(k())}</kbd>}
                      </Show>
                    </span>
                  </div>
                );
              }}
            </For>
          </Show>
        </div>
        <Show when={result()?.note || truncatedNote()}>
          <div class="palette-note">{[result()?.note, truncatedNote()].filter(Boolean).join(' ')}</div>
        </Show>
        <div class="palette-footer" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
          <span><kbd>Enter</kbd> run</span>
          <Show when={pickerId()}><span><kbd>Backspace</kbd> back</span></Show>
          <span><kbd>Esc</kbd> close</span>
        </div>
      </div>
    </div>
  );
}
