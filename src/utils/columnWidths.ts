// Widths of the resizable columns of the repository list, persisted as one JSON object.

export const COLUMN_IDS = ['branch', 'changes', 'sync', 'fetch'] as const;
export type ColumnId = (typeof COLUMN_IDS)[number];
export type ColumnWidths = Record<ColumnId, number>;

export const DEFAULT_COLUMN_WIDTHS: ColumnWidths = { branch: 120, changes: 56, sync: 104, fetch: 80 };
export const MIN_COLUMN_WIDTH = 44;
export const MAX_COLUMN_WIDTH = 360;
/** Gap between the cells of the status block (matches `.rm-status` in the stylesheet). */
const GAP = 8;

export const clampWidth = (w: number): number => Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(w)));

/** Stored widths with defaults for anything missing or invalid. */
export function parseColumnWidths(raw: unknown): ColumnWidths {
  const out = { ...DEFAULT_COLUMN_WIDTHS };
  if (raw && typeof raw === 'object') {
    for (const id of COLUMN_IDS) {
      const v = (raw as Record<string, unknown>)[id];
      if (typeof v === 'number' && Number.isFinite(v)) out[id] = clampWidth(v);
    }
  }
  return out;
}

export function resizeColumn(widths: ColumnWidths, id: ColumnId, width: number): ColumnWidths {
  return { ...widths, [id]: clampWidth(width) };
}

/** Width of the whole status block: the four columns and the gaps between them. */
export function statusBlockWidth(w: ColumnWidths): number {
  return COLUMN_IDS.reduce((sum, id) => sum + w[id], 0) + GAP * (COLUMN_IDS.length - 1);
}

/** The color of the first workspace containing `path` that has one. */
export function workspaceColorOf<W extends { name: string; color: string | null; repos: { path: string }[] }>(
  workspaces: readonly W[],
  path: string,
  key: (p: string) => string,
): { color: string; name: string } | null {
  const k = key(path);
  for (const w of workspaces) {
    if (w.color && w.repos.some(r => key(r.path) === k)) return { color: w.color, name: w.name };
  }
  return null;
}
