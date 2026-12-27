import { describe, it, expect } from 'vitest';
import { discardPrompt, discardUndoNote, discardUndoParts } from '../utils/fileStatus';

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
    expect(unstaged.message).toBe('Unstaged changes to src/x.ts are lost.\nUndo can bring them back until you quit Gitsu.');
    expect(staged.message).toContain('Undo can bring them back');
  });
});

describe('discard undo wording', () => {
  it('promises Undo only for this session when everything is covered', () => {
    expect(discardUndoNote([])).toBe('Undo can bring it back until you quit Gitsu.');
    expect(discardUndoNote([], 3)).toBe('Undo can bring them back until you quit Gitsu.');
    expect(discardUndoNote([], 1, true)).toBe('Undo can bring them back until you quit Gitsu.');
    expect(discardPrompt('m.txt', 'Modified', false).message).toContain('until you quit Gitsu');
  });

  it('gives only the reason for the one file the message already names', () => {
    expect(discardUndoNote(['link.txt (symbolic link or folder)'])).toBe('This cannot be undone (symbolic link or folder).');
    expect(discardUndoNote(['big.bin (not restorable: the file is too large to back up)'])).toBe('This cannot be undone (the file is too large to back up).');
    expect(discardUndoNote(['docs/report (copy).pdf (too large to back up)'])).toBe('This cannot be undone (too large to back up).');
    const p = discardPrompt('big.bin', 'Untracked', false, ['big.bin (too large to back up)']);
    expect(p.message).toContain('This cannot be undone');
    expect(p.message.match(/big\.bin/g)).toHaveLength(1);
    expect(p.message).not.toContain('Undo can bring it back');
  });

  it('names the files a mixed batch cannot restore, one per line without bullets, and keeps the rest covered', () => {
    const note = discardUndoNote(['big.bin (too large to back up)'], 3);
    expect(note).toBe('Cannot be restored by Undo:\nbig.bin · too large to back up\nThe other files can be restored until you quit Gitsu.');
    expect(discardUndoNote(['a (x)', 'b (y)'], 2)).toBe('This cannot be undone:\na · x\nb · y');
    expect(discardUndoNote(['docs/report (copy).pdf (too large to back up)', 'c'], 2)).toBe('This cannot be undone:\ndocs/report (copy).pdf · too large to back up\nc');
    // Discard all counts files instead of naming them, so even one uncovered file is listed with its path.
    expect(discardUndoNote(['a (symbolic link or folder)'], 1, true, false)).toContain('a · symbolic link or folder');
  });

  it('splits the ending into the lead sentence, the mono path list and the Undo note paragraph', () => {
    expect(discardUndoParts([], 3, true, false)).toEqual({ note: 'Undo can bring them back until you quit Gitsu.' });
    expect(discardUndoParts(['a (symbolic link or folder)', 'b (unreadable)'], 2, true, false))
      .toEqual({ lead: 'This cannot be undone:', detail: 'a · symbolic link or folder\nb · unreadable' });
    expect(discardUndoParts(['big.bin (too large to back up)'], 3, true, false)).toEqual({
      lead: 'Cannot be restored by Undo:', detail: 'big.bin · too large to back up', note: 'The other files can be restored until you quit Gitsu.',
    });
  });
});
