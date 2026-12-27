// Pure logic of the repository management view: filtering, sorting, bulk operation progress.
import { dedupeByPath, pathKey } from './shellUtils';

export interface LibraryRepo {
  path: string;
  name: string;
}

export interface RepoSummary {
  path: string;
  available: boolean;
  branch: string;
  dirty: boolean;
  changes: number;
  ahead: number;
  behind: number;
  last_fetch: number | null;
  /** Number of remotes; absent from an older backend (unknown: treated as having some). */
  remotes?: number;
}

/** Whether the repository has nowhere to fetch from or pull from: known to have no remote at all. */
export const hasNoRemote = (s: RepoSummary | undefined): boolean => s?.remotes === 0;

/** The repositories a Fetch all / Pull all acts on: one known to have no remote is left out, not counted as failed. */
export function withRemotes<T extends LibraryRepo>(list: T[], summaries: Record<string, RepoSummary | undefined>): T[] {
  return list.filter(r => !hasNoRemote(summaries[pathKey(r.path)]));
}

export type SortKey = 'name' | 'path' | 'status';

/** Repositories hidden in their Repository settings are left out (`hidden`: path keys). */
export function withoutHidden<T extends LibraryRepo>(list: T[], hidden: ReadonlySet<string>): T[] {
  return hidden.size ? list.filter(r => !hidden.has(pathKey(r.path))) : list;
}

/** Repositories whose name or path contains every word of `query` (case-insensitive). */
export function filterLibrary<T extends LibraryRepo>(list: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter(r => {
    const text = `${r.name} ${r.path}`.toLowerCase();
    return words.every(w => text.includes(w));
  });
}

/** How much a repository needs attention: missing, then changes, behind, ahead. */
function attention(s: RepoSummary | undefined): number {
  if (!s) return 0;
  if (!s.available) return 4;
  if (s.dirty) return 3;
  if (s.behind > 0) return 2;
  if (s.ahead > 0) return 1;
  return 0;
}

/** A sorted copy. `status` puts repositories needing attention first, then by name. */
export function sortLibrary<T extends LibraryRepo>(list: T[], key: SortKey, summaries: Record<string, RepoSummary | undefined> = {}): T[] {
  const byName = (a: T, b: T) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.path.localeCompare(b.path);
  const copy = [...list];
  if (key === 'name') return copy.sort(byName);
  if (key === 'path') return copy.sort((a, b) => a.path.localeCompare(b.path, undefined, { sensitivity: 'base' }));
  return copy.sort((a, b) => attention(summaries[pathKey(b.path)]) - attention(summaries[pathKey(a.path)]) || byName(a, b));
}

// ── Bulk operations ─────────────────────────────────────────────────────────

export type BulkOp = 'fetch' | 'pull' | 'open';
export type BulkItemStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

export interface BulkItem {
  path: string;
  name: string;
  status: BulkItemStatus;
  message?: string;
}

export interface BulkState {
  op: BulkOp | null;
  items: BulkItem[];
  running: boolean;
  /** Stop after the repository in progress. */
  cancelRequested: boolean;
}

export type BulkAction =
  | { type: 'start'; op: BulkOp; repos: LibraryRepo[] }
  | { type: 'item-start'; path: string }
  | { type: 'item-done'; path: string; message?: string }
  | { type: 'item-failed'; path: string; error: string }
  | { type: 'item-skipped'; path: string; message: string }
  | { type: 'cancel' }
  | { type: 'finish' }
  | { type: 'dismiss' };

export const IDLE_BULK: BulkState = { op: null, items: [], running: false, cancelRequested: false };

function setItem(state: BulkState, path: string, patch: Partial<BulkItem>): BulkState {
  return { ...state, items: state.items.map(i => (i.path === path ? { ...i, ...patch } : i)) };
}

export function bulkReducer(state: BulkState, action: BulkAction): BulkState {
  switch (action.type) {
    case 'start':
      // One bulk operation at a time.
      if (state.running) return state;
      return {
        op: action.op,
        items: dedupeByPath(action.repos).map(r => ({ path: r.path, name: r.name, status: 'pending' })),
        running: true,
        cancelRequested: false,
      };
    case 'item-start': return setItem(state, action.path, { status: 'running', message: undefined });
    case 'item-done': return setItem(state, action.path, { status: 'done', message: action.message });
    case 'item-failed': return setItem(state, action.path, { status: 'failed', message: action.error });
    case 'item-skipped': return setItem(state, action.path, { status: 'skipped', message: action.message });
    case 'cancel': return state.running ? { ...state, cancelRequested: true } : state;
    case 'finish':
      return {
        ...state,
        running: false,
        items: state.items.map(i => (i.status === 'pending' ? { ...i, status: 'skipped', message: 'Cancelled' } : i)),
      };
    case 'dismiss': return state.running ? state : IDLE_BULK;
  }
}

/** The next repository to process, or null when done or cancelled. */
export function nextBulkItem(state: BulkState): BulkItem | null {
  if (!state.running || state.cancelRequested) return null;
  return state.items.find(i => i.status === 'pending') ?? null;
}

export function bulkCounts(state: BulkState): { done: number; failed: number; skipped: number; total: number; finished: number } {
  const count = (s: BulkItemStatus) => state.items.filter(i => i.status === s).length;
  const done = count('done');
  const failed = count('failed');
  const skipped = count('skipped');
  return { done, failed, skipped, total: state.items.length, finished: done + failed + skipped };
}
