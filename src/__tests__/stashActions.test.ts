import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { dirtyApplyOptions, stashMessageText } from '../stashActions';

describe('dirtyApplyOptions', () => {
  it('applies directly on a clean tree', () => {
    expect(dirtyApplyOptions({ dirty: false, overlapping: [] })).toEqual(['apply']);
  });
  it('offers apply anyway only without overlapping files', () => {
    expect(dirtyApplyOptions({ dirty: true, overlapping: [] })).toEqual(['apply', 'stash-first', 'cancel']);
    expect(dirtyApplyOptions({ dirty: true, overlapping: ['a.txt'] })).toEqual(['stash-first', 'cancel']);
  });
});

describe('stashMessageText', () => {
  it("drops Git's branch prefix", () => {
    expect(stashMessageText('On main: fix the build')).toBe('fix the build');
    expect(stashMessageText('WIP on feat/x: 1234567 subject')).toBe('1234567 subject');
    expect(stashMessageText('custom message: with colon')).toBe('custom message: with colon');
  });
});
