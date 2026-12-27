import { describe, it, expect } from 'vitest';
import { buildStack, childrenOf, stackCandidates, stackedOnHint, stackMergeNotice, stackParentFor, stackPositionLabel } from '../utils/prStack';
import type { PR } from '../types';

const pr = (number: number, head: string, base: string, over: Partial<PR> = {}): PR => ({
  id: String(number), number, title: `PR ${number}`, description: null, state: 'Open', author: '', head_branch: head, base_branch: base,
  url: '', created_at: 0, updated_at: 0, draft: false, head_sha: null, author_login: '', assignees: [], reviewers: [], labels: [], from_fork: false, ...over,
} as PR);

const list = [pr(1, 'a', 'main'), pr(2, 'b', 'a'), pr(3, 'c', 'b'), pr(9, 'x', 'main')];

describe('buildStack', () => {
  it('orders the chain bottom first from any member', () => {
    for (const n of [1, 2, 3]) {
      const s = buildStack(list, n)!;
      expect(s.entries.map(e => e.pr.number)).toEqual([1, 2, 3]);
      expect(s.current).toBe(n);
    }
    expect(stackPositionLabel(buildStack(list, 2)!)).toBe('2 of 3');
  });

  it('returns null for a pull request alone on its base', () => {
    expect(buildStack(list, 9)).toBeNull();
    expect(buildStack(list, 404)).toBeNull();
  });

  it('ignores closed, merged and fork pull requests', () => {
    const l = [pr(1, 'a', 'main'), pr(2, 'b', 'a', { state: 'Merged' }), pr(3, 'c', 'a', { from_fork: true })];
    expect(buildStack(l, 1)).toBeNull();
  });

  it('flags a fork in the stack and keeps the lowest-numbered branch', () => {
    const l = [pr(1, 'a', 'main'), pr(2, 'b', 'a'), pr(3, 'c', 'a')];
    const s = buildStack(l, 1)!;
    expect(s.entries.map(e => e.pr.number)).toEqual([1, 2]);
    expect(s.forked).toBe(true);
  });

  it('survives a cycle', () => {
    const l = [pr(1, 'a', 'b'), pr(2, 'b', 'a')];
    expect(buildStack(l, 1)!.entries).toHaveLength(2);
  });
});

describe('merge notice and defaults', () => {
  it('names the pull requests to retarget', () => {
    const kids = childrenOf(list, list[0]);
    expect(stackMergeNotice(list[0], kids, 'main')).toBe('#2 is stacked on a and will need to change its base to main after this merge.');
    expect(stackMergeNotice(list[0], kids, 'main', true)).toBe('#2 was stacked on a. If its base was not updated automatically, change its base to main.');
    expect(stackMergeNotice(list[2], [], 'main')).toBeNull();
  });

  it('picks the nearest ancestor branch that has an open pull request', () => {
    expect(stackParentFor(list, 'd', ['c', 'b', 'main'])?.number).toBe(3);
    expect(stackParentFor(list, 'd', ['main'])).toBeNull();
    expect(stackParentFor(list, 'a', ['a'])).toBeNull();
  });
});

describe('long-lived branches', () => {
  it('does not stack feature pull requests on a release pull request', () => {
    const l = [pr(1, 'develop', 'main'), pr(2, 'feat', 'develop'), pr(3, 'feat2', 'develop')];
    expect(buildStack(l, 2)).toBeNull();
    expect(buildStack(l, 1)).toBeNull();
    expect(stackParentFor(l, 'x', ['develop'])).toBeNull();
  });
  it('never stacks a long-lived head on a feature branch', () => {
    const l = [pr(40, 'feature/search', 'main')];
    expect(stackParentFor(l, 'main', ['feature/search'])).toBeNull();
    expect(stackCandidates(l, 'main')).toEqual([]);
  });
  it('ignores a same-named head that targets the same base', () => {
    const l = [pr(1, 'a', 'main'), pr(2, 'a', 'release-x'), pr(3, 'b', 'a')];
    expect(buildStack(l, 3)!.entries.map(e => e.pr.number)).toEqual([1, 3]);
  });
});

describe('new pull request defaults', () => {
  it('lists candidate parent branches once, without the head', () => {
    expect(stackCandidates([...list, pr(10, 'a', 'main')], 'b').sort()).toEqual(['a', 'c', 'x']);
  });
  it('explains the stacked base', () => {
    expect(stackedOnHint(list[0], 'main')).toBe('Stacked on #1 (a): merge #1 first, then change the base to main.');
  });
});
