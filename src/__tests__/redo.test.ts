import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { findShortcut } from '../shortcuts';
import '../actions/appActions';
import { actionState, getAction } from '../actions/registry';
import { setActiveRepoId, setOpenRepos, type ManagedRepo } from '../stores/repoStore';
import { redoButtonState, undoBlockedReason, undoSummaryText, undoTitle } from '../gitActions';

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
  key: k, code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods,
}) as KeyboardEvent;

describe('redo', () => {
  it('button is enabled only when the backend can redo', () => {
    expect(redoButtonState(null)).toEqual({ blocked: true, label: 'Redo' });
    expect(redoButtonState({ can_redo: false, description: 'Nothing to redo', operation: '' }))
      .toEqual({ blocked: true, label: 'Nothing to redo' });
    expect(redoButtonState({ can_redo: false, description: 'Cannot redo: HEAD or the branch changed since the undo', operation: 'commit: x' }).label)
      .toBe('Nothing to redo: HEAD or the branch changed since the undo');
    expect(redoButtonState({ can_redo: true, description: "Move 'main' forward to abc1234 x again", operation: 'commit: x' }))
      .toEqual({ blocked: false, label: "Redo: Move 'main' forward to abc1234 x again" });
  });

  it('is bound to Ctrl+Y and Ctrl+Shift+Z, not while typing', () => {
    const isMac = false;
    expect(findShortcut(key('y', { ctrlKey: true }), false, true, false, false, isMac)?.id).toBe('redo');
    expect(findShortcut(key('Z', { ctrlKey: true, shiftKey: true }), false, true, false, false, isMac)?.id).toBe('redo');
    expect(findShortcut(key('z', { ctrlKey: true }), false, true, false, false, isMac)?.id).toBe('undo');
    expect(findShortcut(key('y', { ctrlKey: true }), true, true, false, false, isMac)).toBeNull();
  });

  it('is refused by the palette and the shortcut when the toolbar says there is nothing to redo or undo', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'cmd_describe_redo') return { can_redo: false, description: 'Cannot redo: HEAD or the branch changed since the undo', operation: '' };
      if (cmd === 'cmd_describe_undo') return { can_undo: false, action: 'undo', kind: 'head', description: 'No operation to undo', operation: '', target_sha: null };
      return null;
    });
    const repo: ManagedRepo = {
      id: 'h1', path: 'C:/src/h', name: 'h', branch: 'main', is_dirty: false, staged_count: 0, unstaged_count: 0,
      ahead: 0, behind: 0, last_fetch: null, opened_at: 0, last_accessed_at: 0,
    };
    setOpenRepos([repo]);
    setActiveRepoId('h1');
    try {
      await vi.waitFor(() => expect(actionState(getAction('redo')!).reason).toBe('Nothing to redo: HEAD or the branch changed since the undo'));
      expect(actionState(getAction('undo')!).reason).toBe('Nothing to undo');
    } finally {
      setActiveRepoId(null);
      setOpenRepos([]);
      vi.mocked(invoke).mockReset();
    }
  });
});

describe('undo wording', () => {
  it('shows a backend refusal as written, never as "Nothing to undo: Cannot undo…"', () => {
    const refusal = 'Cannot undo: a merge is in progress. Complete or abort it first.';
    expect(undoBlockedReason({ can_undo: false, description: refusal })).toBe(refusal);
    expect(undoBlockedReason({ can_undo: false, description: refusal })).not.toMatch(/^Nothing to undo/);
    expect(undoBlockedReason({ can_undo: false, description: '' })).toBe('Nothing to undo');
    expect(undoBlockedReason({ can_undo: true, description: 'Commit “x”' })).toBeNull();
    expect(undoBlockedReason(null)).toBeNull();
  });
  it('turns the backend verbs into noun phrases with curly-quoted refs', () => {
    expect(undoTitle("Delete branch 'feature/x'", 'main')).toBe('Undo deleting branch “feature/x”?');
    expect(undoTitle("Remove remote 'fork'", 'main')).toBe('Undo removing remote “fork”?');
    expect(undoTitle('Discard changes to 2 files', 'main')).toBe('Undo discarding changes to 2 files?');
    expect(undoSummaryText("Delete branch 'feature/x'")).toBe('Deleting branch “feature/x”');
  });
  it('keeps HEAD operations and commit subjects as they are', () => {
    expect(undoTitle("Commit “it's done”", 'main')).toBe("Undo commit “it's done”?");
    expect(undoTitle('Reset to HEAD~1', 'main')).toBe('Undo the reset of “main” to HEAD~1?');
  });
});
