import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createRoot } from 'solid-js';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
// The date setting decides the real format: pin it so the picker line can be asserted exactly.
vi.mock('../utils/dateFormat', async (orig) => ({ ...(await orig<typeof import('../utils/dateFormat')>()), formatDate: () => 'PINNED' }));

import { invoke } from '@tauri-apps/api/core';
import {
  authorKey, createHistorySearch, isEmptyQuery, mergeMatches, parseSearchQuery, rowMatchesQuery, stepMerged,
} from '../components/graph/historySearch';
import { filterAuthors, toggleAuthor } from '../components/graph/AuthorFilter';
import { commitItem } from '../actions/pickers';
import type { GraphRow } from '../components/graph/graphModel';
import type { CommitInfo } from '../types';

const mockInvoke = invoke as unknown as ReturnType<typeof vi.fn>;

const commit = (sha: string, message: string, author = 'Ann', email = 'ann@x.com', refs: CommitInfo['refs'] = []): CommitInfo =>
  ({ sha, parents: [], author, author_email: email, date: 1_700_000_000, message, message_short: message.split('\n')[0], refs });
const row = (c: CommitInfo, kind: GraphRow['kind'] = 'commit'): GraphRow => ({ sha: c.sha, parents: c.parents, kind, commit: c });

describe('search query parsing', () => {
  it('splits prefixed terms from the free phrase like the backend', () => {
    expect(parseSearchQuery('Fix lane author:alice file:"src/a b.ts" sha:ABC1')).toEqual({
      free: 'fix lane', author: ['alice'], message: [], sha: ['abc1'], file: ['src/a b.ts'],
    });
    expect(parseSearchQuery('see: http://x').free).toBe('see: http://x');
    expect(parseSearchQuery('msg:wip committer:bob path:x').message).toEqual(['wip']);
    expect(isEmptyQuery(parseSearchQuery('  '), [])).toBe(true);
    expect(isEmptyQuery(parseSearchQuery(''), ['ann@x.com'])).toBe(false);
    expect(authorKey('Ann', ' Ann@X.com ')).toBe('ann@x.com');
    expect(authorKey('Ann', '')).toBe('ann');
  });

  it('matches loaded rows on message, author, SHA and refs; paths only through the backend', () => {
    const r = row(commit('abc123', 'feat: lanes\n\nbody text', 'Ann Lee', 'ann@x.com', [{ name: 'release/1', kind: 'branch', is_head: false }]));
    const q = (t: string, authors: string[] = []) => rowMatchesQuery(r, parseSearchQuery(t), authors);
    expect(q('LANES')).toBe(true);
    expect(q('body')).toBe(true);
    expect(q('lee')).toBe(true);
    expect(q('abc1')).toBe(true);
    expect(q('release')).toBe(true);
    expect(q('nope')).toBe(false);
    expect(q('author:ann message:feat')).toBe(true);
    expect(q('sha:abd')).toBe(false);
    expect(q('file:src')).toBeUndefined();
    expect(q('', ['ann@x.com'])).toBe(true);
    expect(q('', ['bob@x.com'])).toBe(false);
    expect(rowMatchesQuery(row(commit('WIP', 'WIP'), 'wip'), parseSearchQuery(''), ['ann@x.com'])).toBe(false);
  });
});

describe('merging local matches and history hits', () => {
  const rows = [row(commit('a1', 'fix one')), row(commit('a2', 'other')), row(commit('a3', 'fix two'))];
  const idx = new Map(rows.map((r, i) => [r.sha, i] as const));

  it('keeps loaded rows in display order and the rest in history order', () => {
    const m = mergeMatches(rows, idx, parseSearchQuery('fix'), [], [
      { sha: 'a3', index: 2 }, { sha: 'z9', index: 900 }, { sha: 'z5', index: 500 },
    ]);
    expect(m.loaded).toEqual([0, 2]);
    expect(m.unloaded.map(h => h.sha)).toEqual(['z5', 'z9']);
    // A path query matches loaded rows only through the backend hits.
    const p = mergeMatches(rows, idx, parseSearchQuery('file:x'), [], [{ sha: 'a2', index: 1 }]);
    expect(p.loaded).toEqual([1]);
  });

  it('steps through loaded matches, then unloaded hits, wrapping around', () => {
    const m = { loaded: [0, 2], unloaded: [{ sha: 'z5', index: 500 }] };
    expect(stepMerged(m, -1, 1)).toEqual({ kind: 'row', index: 0 });
    expect(stepMerged(m, 0, 1)).toEqual({ kind: 'row', index: 2 });
    expect(stepMerged(m, 2, 1)).toEqual({ kind: 'hit', hit: { sha: 'z5', index: 500 } });
    expect(stepMerged({ loaded: [0, 2], unloaded: [] }, 2, 1)).toEqual({ kind: 'row', index: 0 });
    expect(stepMerged(m, 0, -1)).toEqual({ kind: 'hit', hit: { sha: 'z5', index: 500 } });
    expect(stepMerged(m, 2, -1)).toEqual({ kind: 'row', index: 0 });
    expect(stepMerged({ loaded: [], unloaded: [] }, 0, 1)).toBeNull();
  });
});

describe('history search scan', () => {
  beforeEach(() => mockInvoke.mockReset());

  it('continues slice by slice and a newer query drops the older scan', async () => {
    const calls: Array<{ text: string; from: number }> = [];
    mockInvoke.mockImplementation((cmd: string, args: { query: { text: string }; from: number }) => {
      if (cmd !== 'cmd_graph_search') return Promise.resolve(null);
      calls.push({ text: args.query.text, from: args.from });
      const from = args.from;
      return Promise.resolve({
        hits: [{ sha: `${args.query.text}${from}`, index: from }], next: from + 10, done: from >= 20, total: 30, walk_id: 'w',
      });
    });
    await createRoot(async (dispose) => {
      const s = createHistorySearch();
      await s.run('r', null, 'fix', []);
      expect(calls.map(c => c.from)).toEqual([0, 10, 20]);
      expect(s.hits().map(h => h.sha)).toEqual(['fix0', 'fix10', 'fix20']);
      expect(s.complete()).toBe(true);
      expect(s.searching()).toBe(false);

      calls.length = 0;
      const first = s.run('r', null, 'old', []);
      const second = s.run('r', null, 'new', []);
      await Promise.all([first, second]);
      expect(s.hits().every(h => h.sha.startsWith('new'))).toBe(true);
      expect(calls.filter(c => c.text === 'old')).toHaveLength(1); // stopped after its first slice

      await s.run('r', null, '', []);
      expect(s.hits()).toEqual([]);
      dispose();
    });
  });

  it('restarts when the walk changes between slices and resets synchronously', async () => {
    let walk = 'w1';
    const froms: number[] = [];
    mockInvoke.mockImplementation((cmd: string, args: { from: number }) => {
      if (cmd !== 'cmd_graph_search') return Promise.resolve(null);
      froms.push(args.from);
      const page = { hits: [{ sha: `${walk}-${args.from}`, index: args.from }], next: args.from + 10, done: args.from >= 10, total: 20, walk_id: walk };
      if (froms.length === 1) walk = 'w2'; // refs move after the first slice
      return Promise.resolve(page);
    });
    await createRoot(async (dispose) => {
      const s = createHistorySearch();
      await s.run('r', null, 'fix', []);
      expect(froms).toEqual([0, 10, 0, 10]);
      expect(s.hits().map(h => h.sha)).toEqual(['w2-0', 'w2-10']);
      expect(s.complete()).toBe(true);
      s.reset();
      expect(s.hits()).toEqual([]);
      expect(s.searching()).toBe(false);
      dispose();
    });
  });
});

describe('author filter and commit picker', () => {
  it('lists matching authors, selected first, and toggles keys', () => {
    const list = [
      { name: 'Ann', email: 'ann@x.com', commits: 9 },
      { name: 'Bob', email: 'bob@y.org', commits: 5 },
      { name: 'Cyd', email: '', commits: 1 },
    ];
    expect(filterAuthors(list, '', ['cyd']).map(a => a.name)).toEqual(['Cyd', 'Ann', 'Bob']);
    expect(filterAuthors(list, 'Y.ORG', []).map(a => a.name)).toEqual(['Bob']);
    expect(toggleAuthor(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleAuthor(['a', 'b'], 'a')).toEqual(['b']);
  });

  it('commit picker items search by SHA and author', () => {
    const item = commitItem(commit('0123456789abcdef', 'feat: x', 'Ann', 'ann@x.com', [{ name: 'main', kind: 'branch', is_head: true }]));
    expect(item.label).toBe('feat: x');
    expect(item.detail).toBe('0123456 · Ann · PINNED');
    expect(item.search).toContain('0123456789abcdef');
    expect(item.hint).toBe('HEAD');
  });
});
