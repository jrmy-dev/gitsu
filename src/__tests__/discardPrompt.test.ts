import { describe, it, expect } from 'vitest';
import { discardPrompt } from '../utils/fileStatus';

describe('discardPrompt', () => {
  it('warns that untracked files are deleted', () => {
    expect(discardPrompt('a.txt', 'Untracked', false).confirmLabel).toBe('Delete');
  });

  it('warns that a staged new file is deleted from disk', () => {
    const p = discardPrompt('new.txt', 'Added', true);
    expect(p.confirmLabel).toBe('Delete');
    expect(p.message).toMatch(/deletes it from disk/);
  });

  it('restores staged modifications to the last commit', () => {
    expect(discardPrompt('m.txt', 'Modified', true).title).toBe('Discard all changes?');
  });

  it('only drops unstaged changes on the unstaged side', () => {
    expect(discardPrompt('m.txt', 'Modified', false).message).toMatch(/^Unstaged changes/);
  });
});
