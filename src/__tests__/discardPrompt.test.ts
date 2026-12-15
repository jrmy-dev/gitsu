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
  });
  it('says permanently only when Undo cannot bring the file back', () => {
    expect(discardPrompt('src/new.ts', 'Untracked', false).confirmLabel).toBe('Delete file');
    expect(discardPrompt('src/new.ts', 'Untracked', false, ['src/new.ts (too large to back up)']).confirmLabel).toBe('Delete permanently');
  });
  it('covers a staged new file', () => {
    const p = discardPrompt('new.txt', 'Added', true);
    expect(p.title).toBe('Delete new.txt?');
    expect(p.confirmLabel).toBe('Delete file');
  });
  it('covers staged and unstaged modified files', () => {
    const staged = discardPrompt('src/x.ts', 'Modified', true);
    expect(staged.title).toBe('Discard all changes to x.ts?');
    expect(staged.confirmLabel).toBe('Discard');
    const unstaged = discardPrompt('src/x.ts', 'Modified', false);
    expect(unstaged.message).toBe('Unstaged changes to src/x.ts will be lost.\nUndo can bring it back until you quit Gitsu.');
  });
});

describe('discard undo wording', () => {
  it('promises Undo only for this session when everything is covered', () => {
    expect(discardUndoNote([])).toBe('Undo can bring it back until you quit Gitsu.');
    expect(discardPrompt('m.txt', 'Modified', false).message).toContain('until you quit Gitsu');
  });

  it('lists what Undo cannot restore, one path per line without nested parentheses', () => {
    expect(discardUndoNote(['link.txt (symbolic link or folder)'])).toBe('This cannot be undone:\n• link.txt — symbolic link or folder');
    const p = discardPrompt('big.bin', 'Untracked', false, ['big.bin (too large to back up)']);
    expect(p.message).toContain('This cannot be undone');
    expect(p.message).not.toContain('Undo can bring it back');
  });

  it('names the files a mixed batch cannot restore and keeps the rest covered', () => {
    const note = discardUndoNote(['big.bin (too large to back up)'], 3);
    expect(note).toBe('Cannot be restored by Undo:\n• big.bin — too large to back up\nThe other files can be restored until you quit Gitsu.');
    expect(discardUndoNote(['a (x)', 'b (y)'], 2)).toBe('This cannot be undone:\n• a — x\n• b — y');
    expect(discardUndoNote(['docs/report (copy).pdf (too large to back up)'])).toBe('This cannot be undone:\n• docs/report (copy).pdf — too large to back up');
  });
});
