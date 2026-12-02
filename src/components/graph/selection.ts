// Multi-selection of graph rows: Ctrl / ⌘ + click toggles, Shift + click selects the range
// from the anchor, Shift + ↑ / ↓ extends it. Pure helpers plus the shared selection signal.
import { createSignal } from 'solid-js';
import { isWorktreeWipSha, WIP_SHA } from './graphModel';

export interface Selection {
  /** Where a Shift range starts (last plain or Ctrl click). */
  anchor: string | null;
  /** Last row moved to; the details panel follows it. */
  cursor: string | null;
  /** Selected rows in click order (one entry for a single selection). */
  shas:   string[];
}

export const EMPTY_SELECTION: Selection = { anchor: null, cursor: null, shas: [] };

export interface ClickMods { toggle: boolean; range: boolean }

/** Rows `a`…`b` of `order` (both included, display order); just `b` when `a` is not shown. */
export function rangeBetween(order: readonly string[], a: string | null, b: string): string[] {
  const j = order.indexOf(b);
  const i = a ? order.indexOf(a) : -1;
  if (i < 0 || j < 0) return [b];
  return order.slice(Math.min(i, j), Math.max(i, j) + 1);
}

export function clickSelect(sel: Selection, sha: string, mods: ClickMods, order: readonly string[]): Selection {
  if (mods.range) {
    const anchor = sel.anchor ?? sel.cursor ?? sha;
    return { anchor, cursor: sha, shas: rangeBetween(order, anchor, sha) };
  }
  if (mods.toggle) {
    const base = sel.shas.length ? sel.shas : sel.cursor ? [sel.cursor] : [];
    if (base.includes(sha)) {
      const rest = base.filter(s => s !== sha);
      // At least one row stays selected.
      if (!rest.length) return { anchor: sha, cursor: sha, shas: [sha] };
      return { anchor: sha, cursor: rest[rest.length - 1], shas: rest };
    }
    return { anchor: sha, cursor: sha, shas: [...base, sha] };
  }
  return { anchor: sha, cursor: sha, shas: [sha] };
}

/** Shift + ↑ / ↓: moves the cursor one row and selects from the anchor to it. */
export function extendSelection(sel: Selection, dir: 1 | -1, order: readonly string[]): Selection {
  if (!order.length) return sel;
  const cur = sel.cursor ? order.indexOf(sel.cursor) : -1;
  const next = order[Math.max(0, Math.min(order.length - 1, cur < 0 ? 0 : cur + dir))];
  const anchor = sel.anchor ?? sel.cursor ?? next;
  return { anchor, cursor: next, shas: rangeBetween(order, anchor, next) };
}

/** Selected commits oldest first (parents before children), the order cherry-picks apply in. */
export function oldestFirst(shas: readonly string[], order: readonly string[]): string[] {
  const pos = new Map(order.map((s, i) => [s, i] as const));
  return shas.filter(s => s !== WIP_SHA && !isWorktreeWipSha(s) && pos.has(s)).sort((a, b) => pos.get(b)! - pos.get(a)!);
}

/** Selected commits newest first, the order reverts apply in. */
export function newestFirst(shas: readonly string[], order: readonly string[]): string[] {
  return oldestFirst(shas, order).reverse();
}

export type CompareTarget = { base: string; target: string } | null;

/**
 * What a two-row selection compares: the older commit with the newer one, or a commit with
 * the working copy when the WIP row is one of them.
 */
export function compareTarget(shas: readonly string[], order: readonly string[]): CompareTarget {
  if (shas.length !== 2) return null;
  if (shas.some(isWorktreeWipSha)) return null;
  if (shas.includes(WIP_SHA)) {
    const other = shas.find(s => s !== WIP_SHA)!;
    return { base: other, target: WIP_SHA };
  }
  const [older, newer] = oldestFirst(shas, order);
  return older && newer ? { base: older, target: newer } : null;
}

export interface CommitRange {
  /** Selected commits, oldest first. */
  shas: string[];
  oldest: string;
  newest: string;
  /** First parent of the oldest commit: the base of the combined diff; '' for a root commit. */
  base: string;
}

/**
 * The selection as one run of consecutive commits (each one the only child-by-first-parent
 * of the previous, none of them a merge but possibly the oldest), or null when it is not.
 * Only then does "oldest's parent .. newest" contain exactly the selected changes.
 */
export function consecutiveRange(
  shas: readonly string[],
  order: readonly string[],
  parentsOf: (sha: string) => readonly string[] | undefined,
): CommitRange | null {
  if (shas.length < 2 || shas.some(s => s === WIP_SHA || isWorktreeWipSha(s))) return null;
  const sorted = oldestFirst(shas, order);
  if (sorted.length !== shas.length || new Set(sorted).size !== sorted.length) return null;
  for (let i = 1; i < sorted.length; i++) {
    const p = parentsOf(sorted[i]);
    if (!p || p.length !== 1 || p[0] !== sorted[i - 1]) return null;
  }
  const first = parentsOf(sorted[0]);
  if (!first) return null;
  return { shas: sorted, oldest: sorted[0], newest: sorted[sorted.length - 1], base: first[0] ?? '' };
}

// ── Shared state ───────────────────────────────────────────────────────────

const [selection, setSelection] = createSignal<Selection>(EMPTY_SELECTION);
export { selection, setSelection };

/** The consecutive range currently selected in the graph, shown as one combined diff. */
const [selectedRange, setSelectedRange] = createSignal<CommitRange | null>(null);
export { selectedRange, setSelectedRange };

/** Rows selected beyond the single selection (2 or more), else empty. */
export function multiSelected(): string[] {
  const s = selection().shas;
  return s.length > 1 ? s : [];
}

/** One-line header: the commit count, with the row count only when the selection also holds non-commit rows. */
export function selectionTitle(rows: number, commits: number): string {
  const c = `${commits} commit${commits === 1 ? '' : 's'}`;
  return rows === commits ? `${c} selected` : `${rows} rows selected (${c})`;
}
