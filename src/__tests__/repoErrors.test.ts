import { describe, expect, it } from 'vitest';
import { friendlyRepoError } from '../utils/repoErrors';

describe('friendlyRepoError', () => {
  it('does not repeat the path from the field and keeps the raw text as detail', () => {
    const raw = String.raw`Not a Git repository: C:\shots\plain (could not find repository at 'C:\shots\plain')`;
    const e = friendlyRepoError(raw, 'open');
    expect(e.message).toBe('This folder is not a Git repository. Use New repository to create one there.');
    expect(e.detail).toBe(raw);
  });
  it('words a missing clone source without the fatal prefix', () => {
    const e = friendlyRepoError("fatal: repository 'https://github.com/a/b.git/' not found", 'clone');
    expect(e.message).toBe('Repository not found. Check the URL and your access to it.');
  });
  it('words refused credentials', () => {
    expect(friendlyRepoError('remote: Invalid credentials', 'clone').message).toMatch(/^Authentication failed/);
  });
  it('passes other errors through without the fatal prefix', () => {
    expect(friendlyRepoError('fatal: destination path exists', 'clone')).toEqual({ message: 'destination path exists' });
  });
});
