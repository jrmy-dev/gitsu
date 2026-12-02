import { describe, expect, it } from 'vitest';
import { matchesFilter, splitRemoteBranch } from '../utils/shellUtils';

describe('sidebar filter with a remote prefix', () => {
  const remotes = ['origin', 'upstream'];
  const names = ['origin/feat/login', 'origin/main', 'upstream/feat/login', 'feat/local'];

  it('matches remote branches by their full name', () => {
    expect(names.filter(n => matchesFilter(n, 'origin/feat'))).toEqual(['origin/feat/login']);
    expect(names.filter(n => matchesFilter(n, 'ORIGIN/'))).toEqual(['origin/feat/login', 'origin/main']);
    expect(names.filter(n => matchesFilter(n, 'feat'))).toHaveLength(3);
  });

  it('keeps matching branches under their remote', () => {
    expect(splitRemoteBranch('origin/feat/login', remotes).remote).toBe('origin');
  });
});
