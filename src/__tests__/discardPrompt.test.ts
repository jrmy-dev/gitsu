import { describe, it, expect } from 'vitest';
import { discardPrompt, discardUndoNote } from '../utils/fileStatus';

describe('discardPrompt', () => {
  it('names the file in the title', () => {
    expect(discardPrompt('src/a/readme.md', 'Modified', false).title).toBe('Discard changes to readme.md?');
    expect(discardPrompt('README.md', 'Modified', true).title).toBe('Discard all changes to README.md?');
  });
  it('says untracked files are deleted from disk, not moved to the trash', () => {
    const p = discardPrompt('src/new.ts', 'Untracked', false);
    expect(p.title).toBe('Delete new.ts?');
    expect(p.message).toContain('not moved to the trash');
    expect(p.confirmLabel).toBe('Delete permanently');
  });
  it('covers a staged new file', () => {
    const p = discardPrompt('new.txt', 'Added', true);
    expect(p.title).toBe('Delete new.txt?');
    expect(p.confirmLabel).toBe('Delete permanently');
  });
  it('covers staged and unstaged modified files', () => {
    const staged = discardPrompt('src/x.ts', 'Modified', true);
    expect(staged.title).toBe('Discard all changes to x.ts?');
    expect(staged.confirmLabel).toBe('Discard');
    const unstaged = discardPrompt('src/x.ts', 'Modified', false);
    expect(unstaged.message).toBe('Unstaged changes to src/x.ts will be lost. Undo can bring it back until you quit Gitsu.');
  });
});

describe('discard undo wording', () => {
  it('promises Undo only for this session when everything is covered', () => {
    expect(discardUndoNote([])).toBe('Undo can bring it back until you quit Gitsu.');
    expect(discardPrompt('m.txt', 'Modified', false).message).toContain('until you quit Gitsu');
  });

  it('says it cannot be undone for a link or an oversized file', () => {
    const note = discardUndoNote(['link.txt (symbolic link or folder)']);
    expect(note).toBe('This cannot be undone (link.txt (symbolic link or folder)).');
    const p = discardPrompt('big.bin', 'Untracked', false, ['big.bin (too large to back up)']);
    expect(p.message).toContain('This cannot be undone');
    expect(p.message).not.toContain('Undo can bring it back');
  });

  it('names the files a mixed batch cannot restore and keeps the rest covered', () => {
    const note = discardUndoNote(['big.bin (too large to back up)'], 3);
    expect(note).toContain('Undo cannot bring back big.bin (too large to back up)');
    expect(note).toContain('the other files can be restored');
    expect(discardUndoNote(['a (x)', 'b (y)'], 2)).toBe('This cannot be undone (a (x), b (y)).');
  });
});
