// Graph search over the whole history: the loaded rows match at once (refs, WIP and stashes
// included); the backend scans the full walk in time-bounded slices (`cmd_graph_search`)
// and its hits beyond the loaded rows are loaded when the user jumps to them.
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import type { GraphRow } from './graphModel';
import type { GraphFilterArg } from './graphData';

export interface ParsedQuery {
  /** Free text, lowercased: message, author / committer name or e-mail, SHA prefix, ref names. */
  free:    string;
  author:  string[];
  message: string[];
  sha:     string[];
  /** Changed file paths: only the backend can tell. */
  file:    string[];
}

const KEYS: Record<string, keyof Omit<ParsedQuery, 'free'>> = {
  author: 'author', committer: 'author', message: 'message', msg: 'message', sha: 'sha', commit: 'sha', file: 'file', path: 'file',
};

/** Same grammar as the backend: `key:value` / `key:"a value"` terms, the rest is one phrase. */
export function parseSearchQuery(text: string): ParsedQuery {
  const out: ParsedQuery = { free: '', author: [], message: [], sha: [], file: [] };
  const free: string[] = [];
  let rest = text.trim();
  while (rest) {
    rest = rest.trimStart();
    if (!rest) break;
    const m = /^(\S+?):("([^"]*)"?|(\S*))/.exec(rest);
    const key = m ? KEYS[m[1].toLowerCase()] : undefined;
    if (m && key) {
      const value = (m[3] ?? m[4] ?? '').trim().toLowerCase();
      if (value) out[key].push(value);
      rest = rest.slice(m[0].length);
    } else {
      const end = rest.search(/\s/);
      free.push(end < 0 ? rest : rest.slice(0, end));
      rest = end < 0 ? '' : rest.slice(end);
    }
  }
  out.free = free.join(' ').toLowerCase();
  return out;
}

export function isEmptyQuery(q: ParsedQuery, authors: readonly string[]): boolean {
  return !q.free && !q.author.length && !q.message.length && !q.sha.length && !q.file.length && !authors.length;
}

/** Key the author filter uses: the e-mail, else the name, lowercased. */
export function authorKey(name: string, email: string): string {
  return (email.trim() || name.trim()).toLowerCase();
}

/**
 * Whether a loaded row matches. Path terms cannot be checked here: rows only match them
 * through backend hits (`undefined` = unknown).
 */
export function rowMatchesQuery(row: GraphRow, q: ParsedQuery, authors: readonly string[]): boolean | undefined {
  const c = row.commit;
  const isCommit = row.kind === 'commit';
  if (authors.length && !(isCommit && authors.includes(authorKey(c.author, c.author_email)))) return false;
  const msg = (c.message || c.message_short || '').toLowerCase();
  const who = `${c.author}\n${c.author_email}`.toLowerCase();
  if (q.free) {
    const hit = (isCommit && c.sha.startsWith(q.free)) || msg.includes(q.free) || who.includes(q.free)
      || (c.refs ?? []).some(r => r.name.toLowerCase().includes(q.free));
    if (!hit) return false;
  }
  if (q.sha.length && !(isCommit && q.sha.every(s => c.sha.startsWith(s)))) return false;
  if (!q.message.every(t => msg.includes(t))) return false;
  if (!q.author.every(t => who.includes(t))) return false;
  if (q.file.length) return isCommit ? undefined : false;
  return true;
}

export interface SearchHit { sha: string; index: number }

export interface MergedMatches {
  /** Matching loaded rows, in display order. */
  loaded:   number[];
  /** Backend hits not among the loaded rows, in history order. */
  unloaded: SearchHit[];
}

/** Local matches plus backend hits, without duplicates. */
export function mergeMatches(
  rows: readonly GraphRow[], indexBySha: ReadonlyMap<string, number>, q: ParsedQuery, authors: readonly string[],
  hits: readonly SearchHit[],
): MergedMatches {
  const loaded = new Set<number>();
  rows.forEach((r, i) => { if (rowMatchesQuery(r, q, authors) === true) loaded.add(i); });
  const unloaded: SearchHit[] = [];
  for (const h of hits) {
    const i = indexBySha.get(h.sha);
    if (i !== undefined) loaded.add(i); else unloaded.push(h);
  }
  return { loaded: [...loaded].sort((a, b) => a - b), unloaded: unloaded.sort((a, b) => a.index - b.index) };
}

export type MatchTarget = { kind: 'row'; index: number } | { kind: 'hit'; hit: SearchHit };

/** Next / previous match from the selected row; unloaded hits come after every loaded row. */
export function stepMerged(m: MergedMatches, current: number, dir: 1 | -1): MatchTarget | null {
  const total = m.loaded.length + m.unloaded.length;
  if (!total) return null;
  if (dir === 1) {
    const next = m.loaded.find(i => i > current);
    if (next !== undefined) return { kind: 'row', index: next };
    if (m.unloaded.length) return { kind: 'hit', hit: m.unloaded[0] };
    return { kind: 'row', index: m.loaded[0] };
  }
  for (let k = m.loaded.length - 1; k >= 0; k--) if (m.loaded[k] < current) return { kind: 'row', index: m.loaded[k] };
  if (m.unloaded.length) return { kind: 'hit', hit: m.unloaded[m.unloaded.length - 1] };
  return { kind: 'row', index: m.loaded[m.loaded.length - 1] };
}

// ── Backend scan ─────────────────────────────────────────────────────────────

interface SearchPage { hits: SearchHit[]; next: number; done: boolean; total: number; walk_id: string }

/** Matches kept at most: the counter shows "N+" beyond. */
export const MAX_HITS = 5000;

export function createHistorySearch() {
  const [hits,      setHits]      = createSignal<SearchHit[]>([]);
  const [searching, setSearching] = createSignal(false);
  const [complete,  setComplete]  = createSignal(true);
  const [scanned,   setScanned]   = createSignal(0);
  let seq = 0;

  function cancel() {
    seq++;
    setSearching(false);
  }

  /** Cancels the scan and forgets its hits (they belong to a query that is being replaced). */
  function reset() {
    cancel();
    setHits([]);
    setScanned(0);
  }

  /** Starts a scan, dropping any previous one (a newer query or repository wins). */
  async function run(repoId: string, filter: GraphFilterArg | null, text: string, authors: string[]): Promise<void> {
    const id = ++seq;
    setHits([]);
    setScanned(0);
    if (isEmptyQuery(parseSearchQuery(text), authors)) { setSearching(false); setComplete(true); return; }
    setSearching(true);
    setComplete(false);
    let from = 0;
    let found: SearchHit[] = [];
    let walk: string | null = null;
    let restarts = 0;
    try {
      for (;;) {
        const page = await invoke<SearchPage>('cmd_graph_search', {
          repoId, filter, query: { text, authors }, from, maxHits: 500, budgetMs: 150,
        });
        if (id !== seq) return;
        if (walk !== null && page.walk_id !== walk) {
          // The refs moved between slices: positions of the old walk mean nothing in the new one.
          if (++restarts > 3) { setComplete(false); break; }
          walk = null;
          from = 0;
          found = [];
          setHits(found);
          setScanned(0);
          continue;
        }
        walk = page.walk_id;
        found = [...found, ...page.hits];
        setHits(found);
        setScanned(page.next);
        if (page.done || found.length >= MAX_HITS) { setComplete(page.done); break; }
        from = page.next;
      }
    } catch {
      if (id === seq) setComplete(false);
    } finally {
      if (id === seq) setSearching(false);
    }
  }

  return { hits, searching, complete, scanned, run, cancel, reset };
}
