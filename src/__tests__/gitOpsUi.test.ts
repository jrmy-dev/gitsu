import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { formatShortcut, matchShortcut, findShortcut, isEditableTarget } from '../shortcuts';
import '../actions/appActions';
import { validateRefName } from '../utils/refNames';
import { describeReflogEntry, isMissingUpstreamError, syncSummary, undoMessage, undoSummary } from '../gitActions';

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
  key: k, code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods,
}) as KeyboardEvent;

describe('formatShortcut', () => {
  it('uses Ctrl names off macOS', () => {
    expect(formatShortcut('Mod+Shift+F', false)).toBe('Ctrl+Shift+F');
    expect(formatShortcut('Mod+`', false)).toBe('Ctrl+`');
  });
  it('uses symbols on macOS', () => {
    expect(formatShortcut('Mod+Shift+U', true)).toBe('⌘⇧U');
    expect(formatShortcut('Mod+,', true)).toBe('⌘,');
  });
});

describe('matchShortcut', () => {
  it('matches Ctrl on Windows and ⌘ on macOS', () => {
    expect(matchShortcut(key('F', { ctrlKey: true, shiftKey: true }), 'Mod+Shift+F', false)).toBe(true);
    expect(matchShortcut(key('F', { metaKey: true, shiftKey: true }), 'Mod+Shift+F', false)).toBe(false);
    expect(matchShortcut(key('f', { metaKey: true, shiftKey: true }), 'Mod+Shift+F', true)).toBe(true);
    expect(matchShortcut(key('f', { ctrlKey: true, shiftKey: true }), 'Mod+Shift+F', true)).toBe(false);
  });
  it('requires exact modifiers', () => {
    expect(matchShortcut(key('z', { ctrlKey: true, shiftKey: true }), 'Mod+Z', false)).toBe(false);
    expect(matchShortcut(key('z', { ctrlKey: true }), 'Mod+Z', false)).toBe(true);
    expect(matchShortcut(key('z'), 'Mod+Z', false)).toBe(false);
  });
  it('accepts the physical backquote key on non-US layouts', () => {
    expect(matchShortcut({ ...key('²', { ctrlKey: true }), code: 'Backquote' } as KeyboardEvent, 'Mod+`', false)).toBe(true);
  });
});

describe('findShortcut', () => {
  it('skips undo / new branch while typing', () => {
    expect(findShortcut(key('z', { ctrlKey: true }), true, true)).toBeNull();
    expect(findShortcut(key('b', { ctrlKey: true }), true, true)).toBeNull();
    expect(findShortcut(key('F', { ctrlKey: true, shiftKey: true }), true, true)?.id).toBe('fetch');
  });
  it('skips repo shortcuts without a repo', () => {
    expect(findShortcut(key('U', { ctrlKey: true, shiftKey: true }), false, false)).toBeNull();
    expect(findShortcut(key('o', { ctrlKey: true }), false, false)?.id).toBe('openRepo');
  });
  it('maps pull to Ctrl+Shift+L', () => {
    expect(findShortcut(key('L', { ctrlKey: true, shiftKey: true }), false, true)?.id).toBe('pull');
  });
});

describe('isEditableTarget', () => {
  it('detects text fields but not checkboxes', () => {
    const input = document.createElement('input');
    const cb = document.createElement('input'); cb.type = 'checkbox';
    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(cb)).toBe(false);
    expect(isEditableTarget(document.createElement('textarea'))).toBe(true);
    expect(isEditableTarget(document.createElement('div'))).toBe(false);
  });
});

describe('validateRefName', () => {
  it('accepts common names', () => {
    for (const n of ['main', 'feat/login', 'release-1.0', 'v1.0.0', 'user/jdoe/fix_42']) expect(validateRefName(n)).toBeNull();
  });
  it('rejects invalid names', () => {
    for (const n of ['', ' x', 'a b', '-x', 'x/', '/x', 'x.', 'a..b', 'a//b', 'a@{b', 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\b', 'x.lock', '.hidden', 'a/.b', '@', 'HEAD']) {
      expect(validateRefName(n), n).not.toBeNull();
    }
  });
  it('allows HEAD-like names only for tags', () => {
    expect(validateRefName('HEAD', 'tag')).toBeNull();
  });
});

describe('gitActions helpers', () => {
  it('recognises missing-upstream errors', () => {
    expect(isMissingUpstreamError("reference 'refs/remotes/origin/feat/x' not found")).toBe(true);
    expect(isMissingUpstreamError('The current branch has no upstream branch')).toBe(true);
    expect(isMissingUpstreamError('authentication required')).toBe(false);
  });
  it('summarises ahead/behind', () => {
    expect(syncSummary(0, 0)).toBe('Up to date');
    expect(syncSummary(2, 1)).toBe('2 commits ahead · 1 commit behind');
  });
  it('describes reflog entries', () => {
    expect(describeReflogEntry('commit: feat: add x')).toBe('Commit “feat: add x”');
    expect(describeReflogEntry('commit (amend): fix')).toBe('Amend commit “fix”');
    expect(describeReflogEntry('checkout: moving from main to dev')).toBe('Checkout: main → dev');
    expect(describeReflogEntry('reset: moving to HEAD~1')).toBe('Reset (moving to HEAD~1)');
  });
});

describe('undo wording', () => {
  it('names HEAD operations from the reflog and the other kinds as the backend wrote them', () => {
    expect(undoSummary({ kind: 'head', operation: 'commit: feat: x' })).toBe('Commit “feat: x”');
    expect(undoSummary({ operation: 'commit: feat: x' })).toBe('Commit “feat: x”');
    expect(undoSummary({ kind: 'discard', operation: 'Discard changes to 3 files' })).toBe('Discard changes to 3 files');
    expect(undoSummary({ kind: 'delete-branch', operation: "Delete branch 'x'" })).toBe("Delete branch 'x'");
  });
  it('words the confirmation for each kind', () => {
    expect(undoMessage({ kind: 'discard' }, 'main')).toContain('discarded changes back');
    expect(undoMessage({ kind: 'delete-branch' }, 'main')).toContain('deleted branch back');
    expect(undoMessage({ kind: 'remove-remote' }, 'main')).toContain('removed remote back');
    expect(undoMessage({ kind: 'head' }, 'main')).toBe('This moves main back to the state before:');
    expect(undoMessage({ kind: 'head' }, '')).toContain('HEAD');
  });
  it('says the local changes are stashed first when the undo would overwrite them', () => {
    const msg = undoMessage({ kind: 'head', requires_stash: true }, 'main');
    expect(msg).toContain('stashed first');
    expect(msg).toContain('main');
  });
});
