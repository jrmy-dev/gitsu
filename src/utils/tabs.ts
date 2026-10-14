// Pure tab-bar helpers: worktree grouping and display order, keyboard navigation targets,
// bulk-close sets and the recently-closed list.
import { pathKey, pushRecent } from './shellUtils';

export interface TabLike { id: string; path: string; common_dir?: string }

export interface TabGroup {
  key: string;
  /** Repository name the worktrees belong to. */
  label: string;
  size: number;
  /** Position of the tab inside its group, 0-based. */
  index: number;
  /** Stable colour of the group (0–359). */
  hue: number;
}

/** "C:\src\gitsu\.git" → "gitsu"; a bare-style "repo.git" → "repo". */
export function groupLabel(commonDir: string): string {
  const parts = commonDir.replace(/\\/g, '/').replace(/\/+$/, '').split('/').filter(Boolean);
  const last = parts[parts.length - 1] ?? '';
  if (last === '.git') return parts[parts.length - 2] ?? last;
  return last.replace(/\.git$/, '') || last;
}

function hueOf(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h % 360;
}

/**
 * Display order of the tabs: open order, except that with `group` on the worktrees of one
 * repository (same common git dir) are pulled next to the first of them. Only groups of two
 * or more tabs are reported.
 */
export function orderTabs<T extends TabLike>(tabs: readonly T[], group: boolean): { order: T[]; groups: Record<string, TabGroup> } {
  if (!group) return { order: [...tabs], groups: {} };
  const buckets = new Map<string, T[]>();
  const keys: string[] = [];
  tabs.forEach(t => {
    // Not checked yet (or missing): its own bucket, keeps its place.
    const key = t.common_dir ? pathKey(t.common_dir) : `tab:${t.id}`;
    const b = buckets.get(key);
    if (b) b.push(t); else { buckets.set(key, [t]); keys.push(key); }
  });
  const order: T[] = [];
  const groups: Record<string, TabGroup> = {};
  for (const key of keys) {
    const members = buckets.get(key)!;
    members.forEach((t, index) => {
      order.push(t);
      if (members.length > 1) {
        groups[t.id] = { key, label: groupLabel(t.common_dir ?? ''), size: members.length, index, hue: hueOf(key) };
      }
    });
  }
  return { order, groups };
}

/** Ctrl+Tab / Ctrl+Shift+Tab target, wrapping around. */
export function cycleTab(order: readonly string[], activeId: string | null, dir: 1 | -1): string | null {
  if (!order.length) return null;
  const i = activeId ? order.indexOf(activeId) : -1;
  if (i < 0) return order[dir > 0 ? 0 : order.length - 1];
  return order[(i + dir + order.length) % order.length];
}

/** Ctrl+1…8 pick that tab, Ctrl+9 the last one (as in browsers). */
export function tabAtNumber(order: readonly string[], n: number): string | null {
  if (n === 9) return order[order.length - 1] ?? null;
  return order[n - 1] ?? null;
}

/** Tabs closed by "Close others" / "Close to the right" of `id`. */
export function tabsToClose(order: readonly string[], id: string, which: 'others' | 'right'): string[] {
  const i = order.indexOf(id);
  if (i < 0) return [];
  return which === 'others' ? order.filter(x => x !== id) : order.slice(i + 1);
}

export interface ClosedTab {
  path: string;
  name: string;
  alias?: string | null;
  closedAt: number;
}

export const MAX_CLOSED_TABS = 10;

/** Newest first; reopening the same folder twice keeps one entry. */
export function pushClosedTab(list: readonly ClosedTab[], entry: ClosedTab, max = MAX_CLOSED_TABS): ClosedTab[] {
  return pushRecent(list, entry, max, (a, b) => pathKey(a.path) === pathKey(b.path));
}

/** The closed entries whose folder is not open again (opened from elsewhere since). */
export function closedNotOpen(list: readonly ClosedTab[], open: readonly { path: string }[]): ClosedTab[] {
  const openKeys = new Set(open.map(r => pathKey(r.path)));
  return list.filter(e => !openKeys.has(pathKey(e.path)));
}

/** Entries read back from storage, dropping malformed ones. */
export function parseClosedTabs(raw: unknown): ClosedTab[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e): e is ClosedTab => !!e && typeof e.path === 'string' && !!e.path && typeof e.name === 'string')
    .map(e => ({ path: e.path, name: e.name, alias: typeof e.alias === 'string' ? e.alias : null, closedAt: Number(e.closedAt) || 0 }))
    .slice(0, MAX_CLOSED_TABS);
}
