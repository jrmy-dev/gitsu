import { describe, expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
import { canFastForward } from '../utils/refActions';
import type { BranchInfo } from '../types';

const branch = (o: Partial<BranchInfo>): BranchInfo => ({ name: 'feature', is_local: true, is_head: false, target_sha: 'a', upstream: 'origin/feature', ahead: 0, behind: 2, ...o });

describe('canFastForward', () => {
  it('needs an upstream that is strictly ahead', () => {
    expect(canFastForward(branch({}))).toBe(true);
    expect(canFastForward(branch({ ahead: 1 }))).toBe(false);
    expect(canFastForward(branch({ behind: 0 }))).toBe(false);
    expect(canFastForward(branch({ upstream: null }))).toBe(false);
    expect(canFastForward(branch({ behind: null }))).toBe(false);
    expect(canFastForward(branch({ is_local: false }))).toBe(false);
  });
});

describe('selectedLines', () => {
  it('maps a selection in a file view to 1-based lines', async () => {
    const { selectedLines } = await import('../utils/refActions');
    const pre = document.createElement('pre');
    pre.textContent = 'one\ntwo\nthree\nfour\n';
    document.body.appendChild(pre);
    const text = pre.firstChild!;
    const select = (a: number, b: number) => {
      const r = document.createRange();
      r.setStart(text, a);
      r.setEnd(text, b);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(r);
    };
    select(4, 9); // "two\nt"
    expect(selectedLines(pre)).toEqual({ start: 2, end: 3 });
    select(4, 8); // "two\n": the next line is not included
    expect(selectedLines(pre)).toEqual({ start: 2, end: 2 });
    window.getSelection()!.removeAllRanges();
    expect(selectedLines(pre)).toBeNull();
    expect(selectedLines(undefined)).toBeNull();
    pre.remove();
  });
});
