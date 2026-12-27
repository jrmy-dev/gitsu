import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show } from 'solid-js';
import { activeModal, closeModal } from '../stores/appStore';
import { activeRepoId } from '../stores/repoStore';
import {
  actionState, allActions, bindingsOf, CATEGORY_ORDER, getPicker, isHidden, noteRecentAction, recentActions, runAction,
  type AppAction, type PaletteProps, type PickerItem, type PickerResult,
} from '../actions/registry';
import { formatShortcut } from '../keys';
import { highlightSegments, rankFuzzy } from '../utils/fuzzy';
import { nextIndex, setupDialogFocus } from '../utils/a11y';
import { errorMessage } from '../utils/errorHandler';
import { showToast } from './Toast';
import type { PickerRow } from '../actions/pickers';

const MAX_ROWS = 200;
/** The by-category group shows at most this many rows, and only below this many title hits. */
const MAX_BY_CATEGORY = 3;
const MAX_TITLE_FOR_CATEGORY = 5;
const PAGE = 8;

type Row =
  | { kind: 'action'; key: string; action: AppAction; indices: number[]; recent: boolean; /** Matched by its category or keywords only. */ byCategory?: boolean }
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
  return rankFuzzy(list, query, a => a.title, a => `${a.category} ${(a.keywords ?? []).join(' ')}`, Infinity, { secondaryWordPrefix: true })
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

/**
 * `disabledLast`, with the disabled rows regrouped by reason in first-appearance order (stable inside a reason):
 * ranking interleaved them, so a reason said once per run left dim rows under another row's reason.
 * `reasonOf` returns null for a usable row.
 */
export function groupByReason<T>(rows: T[], reasonOf: (row: T) => string | null): T[] {
  const ok: T[] = [];
  const byReason = new Map<string, T[]>();
  for (const r of rows) {
    const reason = reasonOf(r);
    if (reason === null) { ok.push(r); continue; }
    const run = byReason.get(reason);
    if (run) run.push(r); else byReason.set(reason, [r]);
  }
  return byReason.size ? [...ok, ...[...byReason.values()].flat()] : rows;
}

const blockedReason = (a: AppAction): string | null => {
  const st = actionState(a);
  return st.enabled ? null : st.reason ?? '';
};

function Highlighted(props: { text: string; indices: number[] }) {
  // <b>, not <mark>: forced colours paint <mark> text MarkText while our CSS drops the Mark background, so the match vanished.
  return (
    <For each={highlightSegments(props.text, props.indices)}>
      {(seg) => (seg.hit ? <b class="palette-hit">{seg.text}</b> : <>{seg.text}</>)}
    </For>
  );
}

/** Recent actions form their own group at the top; the rest group by category. */
const groupOf = (a: AppAction, recent: readonly string[]) => (recent.includes(a.id) ? '' : a.category);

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

  /**
   * When every item of the picker is disabled, one line says why instead of a list of dead rows: their shared
   * reason, else the picker's own sentence. Null when some item can be picked (or nothing says it better).
   */
  const allBlocked = createMemo((): string | null => {
    const items = pickerId() ? result()?.items ?? [] : [];
    if (!items.length || items.some(i => !i.disabledReason)) return null;
    const first = items[0].disabledReason!;
    return items.every(i => i.disabledReason === first) ? first : picker()?.allBlockedText ?? null;
  });

  const rows = createMemo<Row[]>(() => {
    const q = query().trim();
    if (pickerId()) {
      if (allBlocked()) return [];
      const matches = disabledLast(pickerMatches(), r => !!r.item.disabledReason);
      return matches.slice(0, MAX_ROWS).map(r => ({ kind: 'item', key: r.item.id, item: r.item, indices: r.indices }));
    }
    const recent = recentActions();
    const list = allActions().filter(a => !isHidden(a) && (a.scope ?? 'global') === 'global');
    if (!q) {
      // Grouped under one header per category: unavailable rows go last inside their group, not to the end of the list.
      const ordered = orderActions(list, recent);
      const out: AppAction[] = [];
      for (let i = 0; i < ordered.length;) {
        const g = groupOf(ordered[i], recent);
        let j = i;
        while (j < ordered.length && groupOf(ordered[j], recent) === g) j++;
        out.push(...groupByReason(ordered.slice(i, j), blockedReason));
        i = j;
      }
      return out.map(a => ({ kind: 'action', key: a.id, action: a, indices: [], recent: recent.includes(a.id) }));
    }
    // Title hits first; rows found only through their category or keywords follow under their own header.
    const ranked = rankActions(list, q, recent);
    const toRow = (byCategory: boolean) => (r: (typeof ranked)[number]): Row =>
      ({ kind: 'action', key: r.item.id, action: r.item, indices: r.indices, recent: recent.includes(r.item.id), byCategory });
    const byTitle = ranked.filter(r => r.indices.length > 0);
    // Category matches are weak: a few, and only when the title hits leave room for them.
    const byCategory = byTitle.length < MAX_TITLE_FOR_CATEGORY ? ranked.filter(r => r.indices.length === 0).slice(0, MAX_BY_CATEGORY) : [];
    return [
      ...groupByReason(byTitle, r => blockedReason(r.item)).map(toRow(false)),
      ...groupByReason(byCategory, r => blockedReason(r.item)).map(toRow(true)),
    ];
  });

  /**
   * Header above row `i`: in the unfiltered list "Recent", then one per category; with a query, one above the rows
   * matched by category only; in a picker, the items' own sections (Light / Dark themes).
   */
  const sectionAt = (i: number): string | null => {
    if (pickerId()) {
      const list = rows() as Extract<Row, { kind: 'item' }>[];
      const s = list[i]?.item.section;
      return s && list[i - 1]?.item.section !== s ? s : null;
    }
    if (query().trim()) {
      const list = rows() as Extract<Row, { kind: 'action' }>[];
      return list[i]?.byCategory && !list[i - 1]?.byCategory ? `Matches “${query().trim()}” by category` : null;
    }
    const list = rows() as Extract<Row, { kind: 'action' }>[];
    const row = list[i];
    if (!row) return null;
    const g = row.recent ? 'Recent' : row.action.category;
    const prev = list[i - 1];
    return !prev || (prev.recent ? 'Recent' : prev.action.category) !== g ? g : null;
  };
  /** With a query, the category said on each title hit, unless they all share it (nine rows of "Branch" said nothing). */
  const showCategory = createMemo(() => {
    const cats = new Set((rows() as Row[]).filter(r => r.kind === 'action' && !r.byCategory).map(r => (r as Extract<Row, { kind: 'action' }>).action.category));
    return cats.size > 1;
  });
  const isEnabled = (r: Row) => (r.kind === 'action' ? actionState(r.action).enabled : !r.item.disabledReason);
  const reasonOf = (r: Row | undefined): string | undefined => {
    if (!r) return undefined;
    if (r.kind === 'item') return r.item.disabledReason;
    const st = actionState(r.action);
    return st.enabled ? undefined : st.reason;
  };
  /**
   * Commands say a reason once per run of rows that share it (four "GitFlow is not initialized" in a row read as
   * noise). A picker row always says it: each row is a different branch or file, and the reason is about that one.
   * The keyboard-selected row always says it too. Never on a row whose tag already says why (`reasonInTitle`,
   * "current"). The option's tooltip always carries it.
   */
  const visibleReason = (i: number): string | undefined => {
    const row = rows()[i];
    const reason = reasonOf(row);
    if (!reason || (row?.kind === 'item' && (row.item as PickerRow).reasonInTitle)) return undefined;
    if (row?.kind === 'item' || active() === i) return reason;
    return sectionAt(i) || reasonOf(rows()[i - 1]) !== reason ? reason : undefined;
  };
  /** Detail in the mono face: the whole of it (paths, URLs, SHAs), or its lead segment (a commit's SHA before author and date). */
  const detailParts = (item: PickerItem): { mono: string; rest: string } | null => {
    const how = (item as PickerRow).detailMono;
    if (!item.detail || !how) return null;
    if (how === true) return { mono: item.detail, rest: '' };
    const cut = item.detail.indexOf(' · ');
    return cut < 0 ? { mono: item.detail, rest: '' } : { mono: item.detail.slice(0, cut), rest: item.detail.slice(cut) };
  };

  // A new query or mode starts at the first row that can run.
  createEffect(on([query, pickerId, result], () => setActive(Math.max(0, rows().findIndex(isEnabled)))));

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
    if (allBlocked()) return allBlocked();
    if (pickerId() && !picker()) return 'This list is not available';
    const q = query().trim();
    const p = picker();
    if (!p) return `No command matches “${q}”`;
    // The picker's own text is for a list that is empty before filtering ("No tag"): with rows filtered out, say so.
    if (q && result()?.items.length) return `No ${p.noun ?? 'item'} matches “${q}”`;
    return p.emptyText ?? 'Nothing to list';
  };
  const truncatedNote = () => {
    const total = pickerMatches().length;
    return pickerId() && total > MAX_ROWS ? `Showing ${MAX_ROWS} of ${total.toLocaleString()} matches: type to narrow.` : null;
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
                const checked = () => (row.kind === 'action' && row.action.checked ? row.action.checked() : undefined);
                const section = () => sectionAt(i());
                return (
                  <>
                  {/* Hidden from the listbox tree, which only allows options; the order already conveys it. */}
                  <Show when={section()}>
                    {(s) => <div class="gmenu-section palette-section" role="presentation" aria-hidden="true">{s()}</div>}
                  </Show>
                  <div
                    id={optionId(i())}
                    class="palette-option"
                    role="option"
                    aria-selected={active() === i()}
                    aria-disabled={!state().enabled}
                    aria-checked={checked()}
                    title={state().enabled ? undefined : state().reason}
                    classList={{ active: active() === i(), disabled: !state().enabled }}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => { if (active() !== i()) setActive(i()); }}
                    onClick={() => choose(row)}
                  >
                    <span class="palette-main">
                      <Show when={row.kind === 'item' && row.item.swatch}>
                        {(sw) => (
                          <span class="palette-swatch" aria-hidden="true">
                            <span style={{ background: sw()[0] }} /><span style={{ background: sw()[1] }} /><span style={{ background: sw()[2] }} />
                          </span>
                        )}
                      </Show>
                      {/* A long label is cut at 60%: the title gives it whole. A disabled row keeps the option's reason tooltip. */}
                      <span class="palette-label" classList={{ mono: row.kind === 'item' && !!row.item.mono }} title={state().enabled ? (row.kind === 'action' ? row.action.title : row.item.label) : undefined}>
                        <Highlighted text={row.kind === 'action' ? row.action.title : row.item.label} indices={row.indices} />
                      </span>
                      <Show when={row.kind === 'item' && row.item.detail}>
                        <Show when={detailParts((row as Extract<Row, { kind: 'item' }>).item)} fallback={<span class="palette-detail">{(row as Extract<Row, { kind: 'item' }>).item.detail}</span>}>
                          {(d) => <span class="palette-detail"><span class="mono">{d().mono}</span>{d().rest}</span>}
                        </Show>
                      </Show>
                    </span>
                    <span class="palette-side">
                      {/* Reasons form one right-aligned column with the categories instead of starting after each label. */}
                      <Show when={visibleReason(i())}>
                        {(r) => <span class="palette-reason">{r()}</span>}
                      </Show>
                      {/* Without a query the category is the section header; with one, it is said once per row, aligned right. */}
                      <Show when={row.kind === 'action' && query().trim() && !row.byCategory && showCategory()}>
                        <span class="palette-category">{(row as Extract<Row, { kind: 'action' }>).action.category}</span>
                      </Show>
                      <Show when={checked() !== undefined}>
                        <span class="palette-tag">{checked() ? 'On' : 'Off'}</span>
                      </Show>
                      <Show when={row.kind === 'item' && row.item.hint}>
                        <span class="palette-tag" classList={{ ref: !!(row as Extract<Row, { kind: 'item' }>).item.hintMono }}>{(row as Extract<Row, { kind: 'item' }>).item.hint}</span>
                      </Show>
                      {/* A disabled row explains itself instead of advertising a shortcut that does nothing. */}
                      <Show when={state().enabled && keys()}>
                        {(k) => <kbd class="palette-kbd">{formatShortcut(k())}</kbd>}
                      </Show>
                    </span>
                  </div>
                  </>
                );
              }}
            </For>
          </Show>
        </div>
        <Show when={result()?.note || truncatedNote()}>
          <div class="palette-note">{[result()?.note, truncatedNote()].filter(Boolean).join(' ')}</div>
        </Show>
        <div class="palette-footer" aria-hidden="true">
          <Show when={rows().length > 0}><span><kbd>↑</kbd><kbd>↓</kbd> navigate</span></Show>
          <Show when={rows().length > 0}><span><kbd>Enter</kbd> run</span></Show>
          <Show when={pickerId()}><span><kbd>Backspace</kbd> back</span></Show>
          <span><kbd>Esc</kbd> close</span>
        </div>
      </div>
    </div>
  );
}
