import { describe, expect, it } from 'vitest';
import { branchLabel, isDetachedBranch } from '../utils/refNames';
import { selectionTitle } from '../components/graph/selection';

describe('branchLabel', () => {
  it('names a detached HEAD instead of showing a bare "HEAD"', () => {
    expect(branchLabel('HEAD')).toBe('Detached HEAD');
    expect(isDetachedBranch('HEAD')).toBe(true);
  });
  it('names the operation stopped on a detached HEAD', () => {
    expect(branchLabel('HEAD', 'rebasing')).toBe('Rebasing');
    expect(branchLabel('main', 'rebasing')).toBe('main');
  });
  it('never calls an unloaded repository or an unborn branch detached', () => {
    expect(branchLabel('')).toBe('');
    expect(branchLabel(undefined)).toBe('');
    expect(branchLabel('main')).toBe('main');
    expect(isDetachedBranch('')).toBe(false);
  });
});

describe('selectionTitle', () => {
  it('is one line naming the commits', () => {
    expect(selectionTitle(2, 2)).toBe('2 commits selected');
    expect(selectionTitle(1, 1)).toBe('1 commit selected');
    expect(selectionTitle(3, 2)).toBe('3 rows selected (2 commits)');
  });
});
