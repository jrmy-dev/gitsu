import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { headChain, rewriteAvailability, rewriteHistory, squashMessage, type ChainRow } from '../components/graph/rewrite';

const mockInvoke = invoke as unknown as ReturnType<typeof vi.fn>;
const c = (sha: string, ...parents: string[]): ChainRow => ({ sha, parents, kind: 'commit' });

// Display order: c4 (HEAD) - c3 - m (merge of c2 and o1) ; o1 on another branch ; c2 - c1 (root).
const rows: ChainRow[] = [
  { sha: 'WIP', parents: ['c4'], kind: 'wip' },
  c('c4', 'c3'), c('c3', 'm'), c('o2', 'o1'), c('m', 'c2', 'o1'), c('o1', 'c1'), c('c2', 'c1'), c('c1'),
];

describe('history rewriting from the graph', () => {
  it('follows the first-parent chain from HEAD', () => {
    expect(headChain(rows, 'c4')).toEqual(['c4', 'c3', 'm', 'c2', 'c1']);
    expect(headChain(rows, null)).toEqual([]);
  });

  it('allows rewrites above the last merge and explains the rest', () => {
    expect(rewriteAvailability('reword', ['c3'], rows, 'c4')).toBe(true);
    expect(rewriteAvailability('move-up', ['c3'], rows, 'c4')).toBe(true);
    expect(rewriteAvailability('move-up', ['c4'], rows, 'c4')).toMatch(/newest/);
    // Moving c3 down would move it below the merge.
    expect(rewriteAvailability('move-down', ['c3'], rows, 'c4')).toMatch(/Merge commit in range/);
    expect(rewriteAvailability('fixup', ['c4'], rows, 'c4')).toBe(true);
    expect(rewriteAvailability('reword', ['m'], rows, 'c4')).toMatch(/Merge commits/);
    expect(rewriteAvailability('drop', ['c2'], rows, 'c4')).toMatch(/Merge commit in range/);
    expect(rewriteAvailability('drop', ['o2'], rows, 'c4')).toMatch(/checked-out branch/);
    expect(rewriteAvailability('squash', ['c4'], rows, 'c4')).toMatch(/at least two/);
    expect(rewriteAvailability('squash', ['c3', 'c4'], rows, 'c4')).toBe(true);
    expect(rewriteAvailability('drop', ['c3', 'c4'], rows, 'c4')).toBe(true);
    expect(rewriteAvailability('edit', ['c3', 'c4'], rows, 'c4')).toMatch(/one commit/);
    expect(rewriteAvailability('fixup', ['c1'], [c('c2', 'c1'), c('c1')], 'c2')).toMatch(/no parent/);
    expect(rewriteAvailability('reword', ['c3'], rows, null)).toMatch(/checked out/);
  });

  it('prefills a squash with the messages oldest first', () => {
    expect(squashMessage(['feat: a\n\nbody a\n', '  ', 'fix: b\n'])).toBe('feat: a\n\nbody a\n\nfix: b');
  });

  beforeEach(() => mockInvoke.mockReset());

  it('confirms before rewriting published commits and runs the plan', async () => {
    const plan = { onto_sha: 'x', onto_branch: 'x', commits: [], current_idx: null };
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'cmd_plan_rewrite') return Promise.resolve({ plan, published: null, rewritten: 2 });
      if (cmd === 'cmd_apply_rebase') return Promise.resolve({ success: true, conflicts: [], current_commit: null, total_commits: null, message: '' });
      return Promise.resolve(null);
    });
    expect(await rewriteHistory('r', 'move-up', ['c3'])).toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith('cmd_plan_rewrite', { repoId: 'r', request: { kind: 'move-up', shas: ['c3'], message: null } });
    expect(mockInvoke).toHaveBeenCalledWith('cmd_apply_rebase', { repoId: 'r', plan, options: { autostash: true, rebase_merges: false } });
  });
});

describe('sharedRewriteReason', () => {
  it('returns the reason only when every kind is blocked for the same one', async () => {
    const { sharedRewriteReason } = await import('../components/graph/rewrite');
    const kinds = ['reword', 'edit'] as const;
    expect(sharedRewriteReason(kinds, () => 'Only commits of the checked-out branch can be rewritten')).toBe('Only commits of the checked-out branch can be rewritten');
    expect(sharedRewriteReason(kinds, k => (k === 'edit' ? 'Select one commit' : 'other'))).toBeNull();
    expect(sharedRewriteReason(kinds, () => true)).toBeNull();
  });
});
