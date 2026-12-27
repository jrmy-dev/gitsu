// Graph columns: order, visibility and widths, persisted in localStorage for all
// repositories. Pure helpers plus a small signal store.
import { createSignal } from 'solid-js';

export type ColumnId = 'refs' | 'graph' | 'message' | 'author' | 'date' | 'sha' | 'changes';

export interface ColumnState {
  id:      ColumnId;
  visible: boolean;
  /** Pixels; ignored for `graph` (sized by its lanes) and `message` (takes the rest). */
  width:   number;
}

export interface ColumnLayout {
  version:      1;
  columns:      ColumnState[];
  /** Narrow preset: smaller widths, no author name next to the avatar. */
  compact:      boolean;
  /** Commit description (body) after the subject in the message column. */
  description:  boolean;
}

export const COLUMN_LABELS: Record<ColumnId, string> = {
  refs: 'Branch / Tag', graph: 'Graph', message: 'Commit message', author: 'Author',
  date: 'Date', sha: 'SHA', changes: 'Changes',
};

/** Columns that cannot be hidden or resized by dragging. */
export const FIXED_VISIBLE: ReadonlySet<ColumnId> = new Set(['graph', 'message']);
export const AUTO_WIDTH: ReadonlySet<ColumnId> = new Set(['graph', 'message']);

const MIN_WIDTH: Record<ColumnId, number> = { refs: 60, graph: 0, message: 0, author: 40, date: 50, sha: 50, changes: 60 };
const MAX_WIDTH = 600;

export const DEFAULT_LAYOUT: ColumnLayout = {
  version: 1,
  columns: [
    { id: 'refs',    visible: true,  width: 160 },
    { id: 'graph',   visible: true,  width: 0 },
    { id: 'message', visible: true,  width: 0 },
    { id: 'author',  visible: true,  width: 128 },
    { id: 'date',    visible: true,  width: 84 },
    { id: 'sha',     visible: true,  width: 68 },
    { id: 'changes', visible: false, width: 132 },
  ],
  compact: false,
  description: false,
};

const COMPACT_WIDTH: Partial<Record<ColumnId, number>> = { refs: 120, author: 44, date: 70, sha: 62, changes: 112 };

const IDS = DEFAULT_LAYOUT.columns.map(c => c.id);
const isId = (v: unknown): v is ColumnId => typeof v === 'string' && (IDS as string[]).includes(v);

export function clampWidth(id: ColumnId, w: number): number {
  if (AUTO_WIDTH.has(id)) return 0;
  const n = Number.isFinite(w) ? Math.round(w) : defaultWidth(id);
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH[id], n));
}

function defaultWidth(id: ColumnId): number {
  return DEFAULT_LAYOUT.columns.find(c => c.id === id)!.width;
}

/**
 * Reads a stored layout of any shape: unknown or duplicate columns are dropped, missing
 * ones (columns added in later versions) are appended with their defaults, widths are
 * clamped and the graph and message columns are always visible.
 */
export function parseLayout(raw: unknown): ColumnLayout {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return cloneDefault();
  const o = raw as Record<string, unknown>;
  const seen = new Set<ColumnId>();
  const columns: ColumnState[] = [];
  for (const c of Array.isArray(o.columns) ? o.columns : []) {
    if (!c || typeof c !== 'object') continue;
    const { id, visible, width } = c as Record<string, unknown>;
    if (!isId(id) || seen.has(id)) continue;
    seen.add(id);
    columns.push({
      id,
      visible: FIXED_VISIBLE.has(id) || visible !== false,
      width: clampWidth(id, typeof width === 'number' ? width : defaultWidth(id)),
    });
  }
  for (const d of DEFAULT_LAYOUT.columns) if (!seen.has(d.id)) columns.push({ ...d });
  return {
    version: 1,
    columns,
    compact: o.compact === true,
    description: o.description === true,
  };
}

function cloneDefault(): ColumnLayout {
  return { ...DEFAULT_LAYOUT, columns: DEFAULT_LAYOUT.columns.map(c => ({ ...c })) };
}

export function toggleColumn(l: ColumnLayout, id: ColumnId): ColumnLayout {
  if (FIXED_VISIBLE.has(id)) return l;
  return { ...l, columns: l.columns.map(c => (c.id === id ? { ...c, visible: !c.visible } : c)) };
}

export function resizeColumn(l: ColumnLayout, id: ColumnId, width: number): ColumnLayout {
  if (AUTO_WIDTH.has(id)) return l;
  return { ...l, columns: l.columns.map(c => (c.id === id ? { ...c, width: clampWidth(id, width) } : c)) };
}

/** Moves `id` right before `beforeId` (null: last); hidden columns keep their relative place. */
export function moveColumnBefore(l: ColumnLayout, id: ColumnId, beforeId: ColumnId | null): ColumnLayout {
  if (id === beforeId) return l;
  const moving = l.columns.find(c => c.id === id);
  if (!moving) return l;
  const rest = l.columns.filter(c => c.id !== id);
  const at = beforeId ? rest.findIndex(c => c.id === beforeId) : rest.length;
  rest.splice(at < 0 ? rest.length : at, 0, moving);
  return { ...l, columns: rest };
}

/** Keyboard resize step of a column (Alt+Shift+arrows, the column menu's Wider / Narrower). */
export const RESIZE_STEP = 24;

/** Width bounds of a resizable column, for the resize handle's separator values. */
export function widthRange(id: ColumnId): { min: number; max: number } {
  return { min: MIN_WIDTH[id], max: MAX_WIDTH };
}

/** Whether `id` can move one visible place left (-1) or right (1). */
export function canMoveColumn(l: ColumnLayout, id: ColumnId, dir: -1 | 1): boolean {
  const vis = visibleColumns(l).map(c => c.id);
  const i = vis.indexOf(id);
  return i >= 0 && i + dir >= 0 && i + dir < vis.length;
}

/** Moves `id` one visible place left or right; unchanged at the ends. Hidden columns keep their relative place. */
export function moveColumnBy(l: ColumnLayout, id: ColumnId, dir: -1 | 1): ColumnLayout {
  if (!canMoveColumn(l, id, dir)) return l;
  const vis = visibleColumns(l).map(c => c.id);
  const i = vis.indexOf(id);
  return moveColumnBefore(l, id, dir < 0 ? vis[i - 1] : vis[i + 2] ?? null);
}

/** Widens (positive) or narrows a resizable column by `delta`, within its bounds. */
export function resizeColumnBy(l: ColumnLayout, id: ColumnId, delta: number): ColumnLayout {
  const c = l.columns.find(x => x.id === id);
  return c ? resizeColumn(l, id, c.width + delta) : l;
}

export function setCompact(l: ColumnLayout, compact: boolean): ColumnLayout {
  if (!compact) return { ...l, compact };
  return {
    ...l,
    compact,
    columns: l.columns.map(c => (COMPACT_WIDTH[c.id] !== undefined ? { ...c, width: Math.min(c.width, COMPACT_WIDTH[c.id]!) } : c)),
  };
}

export function visibleColumns(l: ColumnLayout): ColumnState[] {
  return l.columns.filter(c => c.visible);
}

/** The message column keeps at least this much room before secondary columns are dropped. */
export const MIN_MESSAGE_WIDTH = 220;
/** Least important first. */
const DROP_ORDER: ColumnId[] = ['changes', 'sha', 'author', 'date'];
const NARROW_REFS_WIDTH = 120;

/**
 * Layout actually rendered for a graph `containerWidth` px wide: secondary columns are
 * dropped (changes, SHA, author, date) and the refs column shrinks until the message
 * column has MIN_MESSAGE_WIDTH. The stored layout is untouched.
 */
export function fitColumns(l: ColumnLayout, containerWidth: number, graphWidth: number): ColumnLayout {
  if (!(containerWidth > 0)) return l;
  const used = (cols: ColumnState[]) => cols.reduce((n, c) => n + (!c.visible ? 0 : c.id === 'graph' ? graphWidth : c.id === 'message' ? 0 : c.width), 0);
  let cols = l.columns;
  const room = () => containerWidth - used(cols) - MIN_MESSAGE_WIDTH;
  const narrowRefs = () => { cols = cols.map(c => (c.id === 'refs' && c.width > NARROW_REFS_WIDTH ? { ...c, width: NARROW_REFS_WIDTH } : c)); };
  for (const id of DROP_ORDER) {
    if (room() >= 0) break;
    if (id === 'date') narrowRefs();
    if (room() >= 0) break;
    cols = cols.map(c => (c.id === id ? { ...c, visible: false } : c));
  }
  if (room() < 0) narrowRefs();
  return cols === l.columns ? l : { ...l, columns: cols };
}

/** CSS grid-template-columns for the visible columns. */
export function gridTemplate(l: ColumnLayout, graphWidth: number): string {
  return visibleColumns(l).map(c => {
    if (c.id === 'graph') return `${graphWidth}px`;
    if (c.id === 'message') return 'minmax(120px, 1fr)';
    return `${c.width}px`;
  }).join(' ');
}

// ── Store ──────────────────────────────────────────────────────────────────

const KEY = 'gitsu_graph_columns';

function load(): ColumnLayout {
  try { return parseLayout(JSON.parse(localStorage.getItem(KEY) ?? 'null')); } catch { return cloneDefault(); }
}

const [columnLayout, setLayoutSignal] = createSignal<ColumnLayout>(load());
export { columnLayout };

/** Applies a change; `persist` false while dragging (saved on release). */
export function updateColumnLayout(fn: (l: ColumnLayout) => ColumnLayout, persist = true): void {
  setLayoutSignal(fn(columnLayout()));
  if (persist) saveColumnLayout();
}

export function saveColumnLayout(): void {
  try { localStorage.setItem(KEY, JSON.stringify(columnLayout())); } catch {}
}

export function resetColumnLayout(): void {
  setLayoutSignal(cloneDefault());
  try { localStorage.removeItem(KEY); } catch {}
}
