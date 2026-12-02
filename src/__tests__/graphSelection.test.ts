import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { invoke } from '@tauri-apps/api/core';
import {
  clickSelect, compareTarget, consecutiveRange, EMPTY_SELECTION, extendSelection, newestFirst, oldestFirst, rangeBetween,
} from '../components/graph/selection';
import { cherryPickMany } from '../components/graph/MultiCommitMenu';
import { reachableRows, WIP_SHA, type GraphRow } from '../components/graph/graphModel';
import { activeModal, closeModal } from '../stores/appStore';
import { compareLabel } from '../components/modals/CompareRefs';
import type { CommitInfo } from '../types';

const mockInvoke = invoke as unknown as ReturnType<typeof vi.fn>;
const order = ['WIP', 'e', 'd', 'c', 'b', 'a'];

describe('multi-selection', () => {
  it('plain, toggle and range clicks', () => {
    let s = clickSelect(EMPTY_SELECTION, 'd', { toggle: false, range: false }, order);
    expect(s).toEqual({ anchor: 'd', cursor: 'd', shas: ['d'] });
    s = clickSelect(s, 'b', { toggle: true, range: false }, order);
    expect(s.shas).toEqual(['d', 'b']);
    s = clickSelect(s, 'd', { toggle: true, range: false }, order);
    expect(s).toEqual({ anchor: 'd', cursor: 'b', shas: ['b'] });
    // Toggling the last selected row keeps it selected.
    expect(clickSelect(s, 'b', { toggle: true, range: false }, order).shas).toEqual(['b']);

    s = clickSelect({ anchor: 'e', cursor: 'e', shas: ['e'] }, 'b', { toggle: false, range: true }, order);
    expect(s).toEqual({ anchor: 'e', cursor: 'b', shas: ['e', 'd', 'c', 'b'] });
    // Shift-click upwards from the same anchor.
    expect(clickSelect(s, 'WIP', { toggle: false, range: true }, order).shas).toEqual(['WIP', 'e']);
    // A row that is not in the order (stash) selects just itself.
    expect(rangeBetween(order, 'e', 'stash1')).toEqual(['stash1']);
  });

  it('Shift + arrows extend from the anchor', () => {
    let s = clickSelect(EMPTY_SELECTION, 'd', { toggle: false, range: false }, order);
    s = extendSelection(s, 1, order);
    s = extendSelection(s, 1, order);
    expect(s).toEqual({ anchor: 'd', cursor: 'b', shas: ['d', 'c', 'b'] });
    s = extendSelection(s, -1, order);
    s = extendSelection(s, -1, order);
    s = extendSelection(s, -1, order);
    expect(s).toEqual({ anchor: 'd', cursor: 'e', shas: ['e', 'd'] });
    expect(extendSelection({ anchor: 'a', cursor: 'a', shas: ['a'] }, 1, order).cursor).toBe('a');
  });

  it('orders commits for cherry-pick and revert, compares two rows', () => {
    expect(oldestFirst(['d', 'WIP', 'b', 'e'], order)).toEqual(['b', 'd', 'e']);
    expect(newestFirst(['d', 'b', 'e'], order)).toEqual(['e', 'd', 'b']);
    expect(compareTarget(['d', 'b'], order)).toEqual({ base: 'b', target: 'd' });
    expect(compareTarget(['b', 'd'], order)).toEqual({ base: 'b', target: 'd' });
    expect(compareTarget([WIP_SHA, 'c'], order)).toEqual({ base: 'c', target: WIP_SHA });
    expect(compareTarget(['a', 'b', 'c'], order)).toBeNull();
    expect(compareLabel('WIP')).toBe('working copy');
    expect(compareLabel('a'.repeat(40))).toBe('aaaaaaa');
    expect(compareLabel('origin/main')).toBe('origin/main');
  });
});

describe('cherry-picking several commits', () => {
  beforeEach(() => { mockInvoke.mockReset(); closeModal(); });

  it('applies oldest first and stops at the first conflict', async () => {
    const picked: string[] = [];
    mockInvoke.mockImplementation((cmd: string, args: { commitSha?: string }) => {
      if (cmd === 'cmd_cherry_pick') {
        if (args.commitSha === 'c') return Promise.reject('Cherry-pick stopped: conflicts in a.txt');
        picked.push(args.commitSha!);
        return Promise.resolve(null);
      }
      if (cmd === 'cmd_get_operation_state') return Promise.resolve('cherry-pick');
      if (cmd === 'cmd_get_conflicts') return Promise.resolve([{ path: 'a.txt', ours: '', theirs: '', base: null }]);
      return Promise.resolve(null);
    });
    await cherryPickMany('r', oldestFirst(['d', 'c', 'b'], order));
    expect(picked).toEqual(['b']);
    expect(mockInvoke.mock.calls.filter(c => c[0] === 'cmd_cherry_pick').map(c => c[1].commitSha)).toEqual(['b', 'c']);
    expect(activeModal()?.name).toBe('conflicts');
  });
});

describe('cherry-picking commits already applied', () => {
  beforeEach(() => { mockInvoke.mockReset(); closeModal(); });

  it('skips a commit whose changes are already on the branch and goes on', async () => {
    const picked: string[] = [];
    mockInvoke.mockImplementation((cmd: string, args: { commitSha?: string }) => {
      if (cmd === 'cmd_cherry_pick') {
        if (args.commitSha === 'c') return Promise.reject('Nothing to cherry-pick: the changes of c are already on the current branch');
        picked.push(args.commitSha!);
        return Promise.resolve(null);
      }
      return Promise.resolve(null);
    });
    await cherryPickMany('r', ['b', 'c', 'd']);
    expect(picked).toEqual(['b', 'd']);
    expect(activeModal()).toBeNull();
  });
});

describe('ref hover highlight', () => {
  const commit = (sha: string, parents: string[]): GraphRow =>
    ({ sha, parents, kind: 'commit', commit: { sha, parents, author: '', author_email: '', date: 0, message: '', message_short: '', refs: [] } as CommitInfo });
  // main: m2 - m1 - base ; topic: t1 - base ; merge M of t2 into m3 (m3 - M? simplified)
  const rows = [
    commit('m3', ['m2', 't2']),
    commit('t2', ['t1']),
    commit('x1', ['base']),
    commit('m2', ['m1']),
    commit('t1', ['base']),
    commit('m1', ['base']),
    commit('base', []),
  ];
  const idx = new Map(rows.map((r, i) => [r.sha, i] as const));
  const shas = (s: Set<number>) => [...s].sort((a, b) => a - b).map(i => rows[i].sha);

  it('marks the rows reachable from the hovered tip and its first-parent chain', () => {
    const r = reachableRows(rows, idx, 0, rows.length - 1);
    expect(shas(r.all)).toEqual(['m3', 't2', 'm2', 't1', 'm1', 'base']);
    expect(shas(r.firstParent)).toEqual(['m3', 'm2', 'm1', 'base']);
    const t = reachableRows(rows, idx, 1, rows.length - 1);
    expect(shas(t.all)).toEqual(['t2', 't1', 'base']);
  });

  it('stops at the end of the rendered window', () => {
    const r = reachableRows(rows, idx, 0, 3);
    expect(shas(r.all)).toEqual(['m3', 't2', 'm2']);
    expect(reachableRows(rows, idx, 99, 3).all.size).toBe(0);
  });
});

describe('consecutiveRange', () => {
  // display order, newest first: e <- d <- c <- b <- a (a is the root)
  const order = ['e', 'd', 'c', 'b', 'a'];
  const parents: Record<string, string[]> = { e: ['d'], d: ['c'], c: ['b'], b: ['a'], a: [] };
  const parentsOf = (s: string) => parents[s];

  it('accepts a run of first-parent commits and bases it on the oldest parent', () => {
    expect(consecutiveRange(['d', 'b', 'c'], order, parentsOf)).toEqual({ shas: ['b', 'c', 'd'], oldest: 'b', newest: 'd', base: 'a' });
  });

  it('uses an empty base for a root commit', () => {
    expect(consecutiveRange(['a', 'b'], order, parentsOf)?.base).toBe('');
  });

  it('refuses gaps, single commits, merges and the working copy', () => {
    expect(consecutiveRange(['e', 'c'], order, parentsOf)).toBeNull();
    expect(consecutiveRange(['c'], order, parentsOf)).toBeNull();
    expect(consecutiveRange(['b', 'c'], order, s => (s === 'c' ? ['b', 'x'] : parents[s]))).toBeNull();
    expect(consecutiveRange([WIP_SHA, 'c'], order, parentsOf)).toBeNull();
    expect(consecutiveRange(['c', 'zzz'], order, parentsOf)).toBeNull();
  });
});
