// Named filter sets of the pull request panel (state, scope and search text), kept locally.
import type { PrScope, PrStateFilter } from './hosting';

export interface SavedPrFilter {
  name: string;
  state: PrStateFilter;
  scope: PrScope;
  query: string;
}

const STORE_KEY = 'gitsu.prFilters';
const STATES: PrStateFilter[] = ['open', 'closed', 'merged', 'all'];
const SCOPES: PrScope[] = ['all', 'mine', 'review', 'assigned'];
export const MAX_FILTERS = 50;

/** Valid entries of a stored value; anything else is dropped (a hand-edited or older file). */
export function parseSavedFilters(raw: unknown): SavedPrFilter[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SavedPrFilter[] = [];
  for (const f of raw) {
    if (!f || typeof f !== 'object') continue;
    const { name, state, scope, query } = f as Record<string, unknown>;
    if (typeof name !== 'string' || !name.trim() || typeof query !== 'string') continue;
    if (!STATES.includes(state as PrStateFilter) || !SCOPES.includes(scope as PrScope)) continue;
    const key = name.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: name.trim(), state: state as PrStateFilter, scope: scope as PrScope, query });
  }
  return out.slice(0, MAX_FILTERS);
}

/** The list is full and `name` would be a new entry. */
export function filtersFull(list: SavedPrFilter[], name: string): boolean {
  const key = name.trim().toLowerCase();
  return list.length >= MAX_FILTERS && !list.some(f => f.name.toLowerCase() === key);
}

/** Adds the filter, replacing the one with the same name (case-insensitive); unchanged when the list is full. */
export function upsertFilter(list: SavedPrFilter[], filter: SavedPrFilter): SavedPrFilter[] {
  if (filtersFull(list, filter.name)) return list;
  const key = filter.name.trim().toLowerCase();
  const next = list.filter(f => f.name.toLowerCase() !== key);
  next.push({ ...filter, name: filter.name.trim() });
  return next.sort((a, b) => a.name.localeCompare(b.name));
}

export function removeFilter(list: SavedPrFilter[], name: string): SavedPrFilter[] {
  return list.filter(f => f.name !== name);
}

/** The saved filter equal to the current settings, if any (so the dropdown shows it as selected). */
export function matchingFilter(list: SavedPrFilter[], current: Omit<SavedPrFilter, 'name'>): SavedPrFilter | null {
  return list.find(f => f.state === current.state && f.scope === current.scope && f.query.trim() === current.query.trim()) ?? null;
}

export function loadSavedFilters(): SavedPrFilter[] {
  try {
    return parseSavedFilters(JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

export function storeSavedFilters(list: SavedPrFilter[]): void {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch { /* storage unavailable: filters last for the session */ }
}
