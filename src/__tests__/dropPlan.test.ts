import { describe, expect, it } from 'vitest';
import { canDropOn, dropBlockedReason, planDrop, type DragCommit, type DragRef, type DropState } from '../utils/dropPlan';

const local = (name: string, sha: string, current = false, upstream: string | null = null): DragRef =>
  ({ kind: 'ref', name, local: true, current, sha, upstream });
const remote = (name: string, sha: string): DragRef =>
  ({ kind: 'ref', name, local: false, current: false, sha, remote: name.split('/')[0] });
const commit = (sha: string, subject = 'feat: thing', isHead = false): DragCommit => ({ kind: 'commit', sha, subject, isHead });
const state = (o: Partial<DropState> = {}): DropState =>
  ({ current: 'main', clean: true, prAvailable: false, sourceOnly: 1, targetOnly: 1, ...o });
const labels = (p: ReturnType<typeof planDrop>) => p.groups.flat().map(i => i.label);

describe('planDrop: branch onto branch', () => {
  it('offers merge and rebase of the current branch when the branches diverged', () => {
    const p = planDrop(local('feature', 'f1'), local('main', 'm1', true), state());
    expect(labels(p)).toEqual([
      'Merge feature into main…',
      'Rebase main onto feature…',
      'Interactive rebase main onto feature…',
      'Reset main to feature (soft)…',
      'Reset main to feature (mixed)…',
      'Reset main to feature (hard)…',
      'Compare feature and main',
    ]);
  });

  it('rebases the dragged branch when it is the current one', () => {
    const p = planDrop(local('feature', 'f1', true), local('main', 'm1'), state({ current: 'feature' }));
    expect(labels(p)).toContain('Rebase feature onto main…');
    expect(labels(p)).toContain('Merge main into feature…');
    expect(labels(p)).not.toContain('Merge feature into main…');
  });

  it('offers a fast-forward only when the target is behind and has nothing of its own', () => {
    const ff = planDrop(local('feature', 'f1'), local('main', 'm1', true), state({ targetOnly: 0 }));
    expect(labels(ff)[0]).toBe('Fast-forward main to feature');
    expect(labels(ff)).not.toContain('Merge feature into main…');
    expect(labels(planDrop(local('feature', 'f1'), local('main', 'm1', true), state()))).not.toContain('Fast-forward main to feature');
  });

  it('fast-forwards a branch that is not checked out without merge or rebase', () => {
    const p = planDrop(local('feature', 'f1'), local('release', 'r1'), state({ targetOnly: 0 }));
    expect(labels(p)).toEqual(['Fast-forward release to feature', 'Compare feature and release']);
  });

  it('pushes a local branch onto its remote branch, force with lease when diverged', () => {
    const ahead = planDrop(local('feature', 'f2', false, 'origin/feature'), remote('origin/feature', 'f1'), state({ targetOnly: 0 }));
    expect(labels(ahead)[0]).toBe('Push feature to origin/feature');
    const action = ahead.groups[0][0].action;
    expect(action).toMatchObject({ kind: 'push', remote: 'origin', remoteBranch: 'feature', force: false, setUpstream: false });
    const diverged = planDrop(local('feature', 'f2'), remote('origin/feature', 'f1'), state());
    expect(diverged.groups[0][0]).toMatchObject({ danger: true, action: { kind: 'push', force: true, setUpstream: true } });
  });

  it('states how many remote commits a force push replaces', () => {
    const hint = (n: number) => planDrop(local('feature', 'f2'), remote('origin/feature', 'f1'), state({ targetOnly: n })).groups[0][0].hint;
    expect(hint(1)).toBe('1 commit replaced');
    expect(hint(40)).toBe('40 commits replaced');
    expect(hint(500)).toBe('500+ commits replaced');
  });

  it('fast-forwards a local branch from its remote branch dropped on it', () => {
    const p = planDrop(remote('origin/main', 'o1'), local('main', 'm1', true), state({ targetOnly: 0 }));
    expect(labels(p)[0]).toBe('Fast-forward main to origin/main');
    expect(labels(p)).not.toContain('Push main to origin/main');
  });

  it('offers a pull request only with a connected account', () => {
    const s = state({ prAvailable: true });
    expect(labels(planDrop(local('feature', 'f1'), local('main', 'm1', true), s))).toContain('Start a pull request from feature to main…');
    expect(labels(planDrop(local('feature', 'f1'), remote('origin/feature', 'o1'), s)).some(l => l.startsWith('Start a pull request'))).toBe(false);
  });

  it('shows nothing for the same branch or the same commit', () => {
    expect(planDrop(local('main', 'm1', true), local('main', 'm1', true), state()).groups).toEqual([]);
    expect(planDrop(local('a', 'x'), local('b', 'x'), state()).groups).toEqual([]);
  });
});

describe('planDrop: commits', () => {
  it('cherry-picks a commit dropped on the HEAD row', () => {
    const p = planDrop(commit('abcdef123'), commit('head000', 'x', true), state({ targetOnly: 0 }));
    expect(labels(p)).toEqual(['Cherry-pick abcdef1']);
    expect(p.groups[0][0].action).toEqual({ kind: 'cherry-pick', sha: 'abcdef123', checkout: null });
  });

  it('shows nothing on any other commit row', () => {
    expect(planDrop(commit('abcdef123'), commit('other'), state()).groups).toEqual([]);
    expect(canDropOn(commit('abcdef123'), commit('other'))).toBe(false);
  });

  it('disables the cherry-pick of a commit already on the branch', () => {
    const item = planDrop(commit('abcdef123'), local('main', 'm1', true), state({ sourceOnly: 0 })).groups[0][0];
    expect(item.disabled).toBe('main already contains this commit');
  });

  it('checks out another branch first, only with a clean tree', () => {
    const item = planDrop(commit('abcdef123'), local('feature', 'f1'), state()).groups[0][0];
    expect(item.label).toBe('Check out feature and cherry-pick abcdef1');
    expect(item.action).toEqual({ kind: 'cherry-pick', sha: 'abcdef123', checkout: 'feature' });
    expect(planDrop(commit('abcdef123'), local('feature', 'f1'), state({ clean: false })).groups[0][0].disabled).toMatch(/stash/);
    expect(planDrop(commit('abcdef123'), remote('origin/main', 'o1'), state()).groups).toEqual([]);
  });

  it('resets the current branch dropped on a commit, never another branch', () => {
    const p = planDrop(local('main', 'm1', true), commit('abcdef123'), state());
    expect(labels(p)).toEqual(['Rebase main onto abcdef1…', 'Reset main to abcdef1 (soft)…', 'Reset main to abcdef1 (mixed)…', 'Reset main to abcdef1 (hard)…']);
    expect(planDrop(local('feature', 'f1'), commit('abcdef123'), state()).groups).toEqual([]);
    expect(canDropOn(local('feature', 'f1'), commit('abcdef123'))).toBe(false);
  });

  it('offers a rebase onto the commit with the replayed count, disabled when it would do nothing', () => {
    const rebase = (st: Partial<DropState>) => planDrop(local('main', 'm1', true), commit('abcdef123'), state(st)).groups[0][0];
    const ok = rebase({ sourceOnly: 3, targetOnly: 2 });
    expect(ok.action).toEqual({ kind: 'rebase', branch: 'main', onto: 'abcdef123' });
    expect(ok.hint).toBe('3 commits replayed');
    expect(ok.disabled).toBeUndefined();
    expect(rebase({ sourceOnly: 1, targetOnly: 1 }).hint).toBe('1 commit replayed');
    expect(rebase({ sourceOnly: 500, targetOnly: 1 }).hint).toBe('500+ commits replayed');
    expect(rebase({ sourceOnly: 2, targetOnly: 0 }).disabled).toBe('main already contains this commit');
    expect(rebase({ sourceOnly: 0, targetOnly: 2 }).disabled).toMatch(/no commits of its own/);
  });
});

describe('refSubject', () => {
  it('drags local and remote branch pills, never tags or stashes', async () => {
    const { refSubject } = await import('../components/graph/graphModel');
    expect(refSubject({ kind: 'branch', label: 'main', local: 'main', remotes: ['origin/main'], isHead: true }, 's1'))
      .toEqual({ kind: 'ref', name: 'main', local: true, current: true, sha: 's1' });
    expect(refSubject({ kind: 'remote', label: 'origin/feature/x', remotes: ['origin/feature/x'], isHead: false }, 's2'))
      .toEqual({ kind: 'ref', name: 'origin/feature/x', local: false, current: false, sha: 's2', remote: 'origin' });
    expect(refSubject({ kind: 'tag', label: 'v1', remotes: [], isHead: false }, 's3')).toBeNull();
    expect(refSubject({ kind: 'stash', label: 'stash@{0}', remotes: [], isHead: false }, 's4')).toBeNull();
  });
});

describe('dropBlockedReason', () => {
  const refused = (s: Parameters<typeof canDropOn>[0], t: Parameters<typeof canDropOn>[1]) => {
    expect(canDropOn(s, t)).toBe(false);
    return dropBlockedReason(s, t);
  };
  it('explains each case canDropOn refuses', () => {
    expect(refused(commit('a'), commit('a', 'x', true))).toBe('Cannot drop a commit on itself');
    expect(refused(commit('a'), commit('b'))).toMatch(/HEAD row/);
    expect(refused(commit('a'), remote('origin/main', 'o1'))).toMatch(/local branch/);
    expect(refused(local('f', 'f1', true), commit('f1'))).toMatch(/already at/);
    expect(refused(local('f', 'f1'), commit('c1'))).toMatch(/checked-out/);
    expect(refused(remote('origin/f', 'f1'), commit('c1'))).toMatch(/local branch can be rebased/);
    expect(refused(local('f', 'f1'), local('f', 'f1'))).toBe('Cannot drop a branch on itself');
  });
});
