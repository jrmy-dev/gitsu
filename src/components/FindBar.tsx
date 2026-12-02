// Find bar for the read-only code views (diff, file, blame, file history): matches are
// painted with the CSS Custom Highlight API, so the rendered rows are never modified.
import { createEffect, createSignal, on, onCleanup, onMount } from 'solid-js';
import type { JSX } from 'solid-js';
import { findMatches, matchLabel, MAX_FIND_MATCHES, stepMatch } from '../utils/findInText';
import { registerFinder } from '../stores/findStore';

/**
 * Searched cells of a diff: inline rows, and in split mode the left cell plus the right cell
 * of changed rows only (a context line is shown twice and must count once).
 */
export const DIFF_FIND_SELECTOR = '.dv-row .dv-code, .dv-srow > .dv-code:nth-child(2), .dv-srow > .dv-code:nth-child(4):not(.ctx)';

const ALL = 'gitsu-find';
const CURRENT = 'gitsu-find-current';

interface HighlightRegistry { set(name: string, h: unknown): void; delete(name: string): void }
const registry = (): HighlightRegistry | null =>
  (typeof CSS !== 'undefined' ? (CSS as unknown as { highlights?: HighlightRegistry }).highlights ?? null : null);
const HighlightCtor = (): (new (...r: Range[]) => unknown) | null =>
  (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight ?? null;

/** One Range per occurrence of `query` inside the text of each element matching `selector`. */
export function collectRanges(root: HTMLElement, selector: string, query: string, caseSensitive: boolean): Range[] {
  const out: Range[] = [];
  for (const el of root.querySelectorAll(selector)) {
    const nodes: { node: Text; start: number }[] = [];
    let text = '';
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      nodes.push({ node: n as Text, start: text.length });
      text += n.nodeValue ?? '';
    }
    for (const at of findMatches(text, query, caseSensitive, MAX_FIND_MATCHES - out.length)) {
      const end = at + query.length;
      const a = [...nodes].reverse().find(n => n.start <= at);
      const b = [...nodes].reverse().find(n => n.start < end);
      if (!a || !b) continue;
      const r = document.createRange();
      r.setStart(a.node, at - a.start);
      r.setEnd(b.node, end - b.start);
      out.push(r);
    }
    if (out.length >= MAX_FIND_MATCHES) break;
  }
  return out;
}

/**
 * Opens / closes the find bar of one view and registers it for Ctrl/⌘+F and the palette.
 * `container` is the view's root element, which must contain the bar.
 */
export function createFindHost(container: () => HTMLElement | undefined): { open: () => boolean; close: () => void } {
  const [open, setOpen] = createSignal(false);
  const focusField = () => {
    const i = container()?.querySelector<HTMLInputElement>('.find-input');
    i?.focus();
    i?.select();
  };
  const off = registerFinder({ root: container, open: () => { setOpen(true); queueMicrotask(focusField); } });
  onCleanup(off);
  return { open, close: () => setOpen(false) };
}

export function FindBar(props: {
  /** Scrollable element holding the rows. */
  root: () => HTMLElement | undefined;
  /** Elements whose text is searched (one match never spans two of them). */
  selector: string;
  onClose: () => void;
  label?: string;
}): JSX.Element {
  const [query, setQuery] = createSignal('');
  const [caseSensitive, setCaseSensitive] = createSignal(false);
  const [ranges, setRanges] = createSignal<Range[]>([]);
  const [index, setIndex] = createSignal(-1);
  let input!: HTMLInputElement;

  function paint() {
    const reg = registry();
    const H = HighlightCtor();
    if (!reg || !H) return;
    const all = ranges();
    if (all.length) reg.set(ALL, new H(...all)); else reg.delete(ALL);
    const cur = all[index()];
    if (cur) reg.set(CURRENT, new H(cur)); else reg.delete(CURRENT);
  }

  function reveal() {
    const r = ranges()[index()];
    const el = r?.startContainer.parentElement;
    el?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }

  function search(keepIndex: boolean) {
    const root = props.root();
    const q = query();
    const prev = index();
    const found = root && q ? collectRanges(root, props.selector, q, caseSensitive()) : [];
    setRanges(found);
    setIndex(found.length ? (keepIndex && prev >= 0 ? Math.min(prev, found.length - 1) : 0) : -1);
    paint();
    if (!keepIndex) reveal();
  }

  function step(dir: 1 | -1) {
    if (!ranges().length) { search(false); return; }
    setIndex(stepMatch(ranges().length, index(), dir));
    paint();
    reveal();
  }

  createEffect(on([query, caseSensitive], () => search(false), { defer: true }));

  // Rows are rendered lazily and change with the repository: keep the matches in step.
  onMount(() => {
    input.focus();
    input.select();
    const root = props.root();
    if (!root) return;
    let timer: number | undefined;
    const mo = new MutationObserver(() => {
      if (!query()) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => search(true), 150);
    });
    mo.observe(root, { childList: true, subtree: true, characterData: true });
    onCleanup(() => { mo.disconnect(); window.clearTimeout(timer); });
  });

  onCleanup(() => { registry()?.delete(ALL); registry()?.delete(CURRENT); });

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); props.onClose(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); input.select(); }
  }

  const status = () => matchLabel(query(), ranges().length, index(), ranges().length >= MAX_FIND_MATCHES);

  return (
    <div class="find-anchor">
      <div class="find-bar" role="search" aria-label={props.label ?? 'Find in this view'}>
        <input
          ref={input}
          class="form-input find-input"
          classList={{ invalid: !!query() && ranges().length === 0 }}
          aria-invalid={!!query() && ranges().length === 0}
          type="text"
          placeholder="Find…"
          aria-label="Find"
          spellcheck={false}
          value={query()}
          onInput={e => setQuery(e.currentTarget.value)}
          onKeyDown={onKeyDown}
        />
        <span class="find-count" role="status" aria-live="polite" classList={{ none: !!query() && ranges().length === 0 }}>{status()}</span>
        <button class="diff-tool-btn icon" title="Previous match (Shift+Enter)" aria-label="Previous match"
          disabled={!ranges().length} onClick={() => step(-1)}>↑</button>
        <button class="diff-tool-btn icon" title="Next match (Enter)" aria-label="Next match"
          disabled={!ranges().length} onClick={() => step(1)}>↓</button>
        <button class="diff-tool-btn find-case" classList={{ active: caseSensitive() }} aria-pressed={caseSensitive()}
          title="Match case" aria-label="Match case" onClick={() => setCaseSensitive(v => !v)}>Aa</button>
        <button class="diff-tool-btn icon" title="Close (Esc)" aria-label="Close find" onClick={props.onClose}>×</button>
      </div>
    </div>
  );
}
