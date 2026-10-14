import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { findShortcut } from '../shortcuts';
import '../actions/appActions';
import { redoButtonState } from '../gitActions';

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
  key: k, code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods,
}) as KeyboardEvent;

describe('redo', () => {
  it('button is enabled only when the backend can redo', () => {
    expect(redoButtonState(null)).toEqual({ blocked: true, label: 'Redo' });
    expect(redoButtonState({ can_redo: false, description: 'Nothing to redo', operation: '' }))
      .toEqual({ blocked: true, label: 'Nothing to redo' });
    expect(redoButtonState({ can_redo: false, description: 'Cannot redo: HEAD or the branch changed since the undo', operation: 'commit: x' }).label)
      .toBe('Nothing to redo — Cannot redo: HEAD or the branch changed since the undo');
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
});
