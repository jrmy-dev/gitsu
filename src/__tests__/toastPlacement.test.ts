import { describe, it, expect } from 'vitest';
import { toastStackOffset } from '../utils/toastPlacement';

const viewport = { width: 1400, height: 900 };
// Composer at the bottom of a 360 px right panel, above the status bar.
const rightComposer = { left: 1040, top: 640, right: 1400, bottom: 876 };

describe('toast stack placement', () => {
  it('moves a bottom-right stack beside the composer', () => {
    expect(toastStackOffset('bottom-right', rightComposer, viewport, 300)).toEqual({ right: 1400 - 1040 + 12 });
  });

  it('stacks above the composer when there is no room beside it', () => {
    const wide = { left: 200, top: 640, right: 1400, bottom: 876 };
    expect(toastStackOffset('bottom-right', wide, viewport, 300)).toEqual({ bottom: 900 - 640 + 12 });
  });

  it('keeps the CSS position when nothing is in the way', () => {
    expect(toastStackOffset('bottom-right', null, viewport, 300)).toBeNull();
    expect(toastStackOffset('bottom-left', rightComposer, viewport, 300)).toBeNull();
    expect(toastStackOffset('top-right', rightComposer, viewport, 300)).toBeNull();
    // Composer scrolled out or far from the bottom edge.
    expect(toastStackOffset('bottom-right', { left: 1040, top: 100, right: 1400, bottom: 300 }, viewport, 300)).toBeNull();
  });

  it('moves a bottom-left stack beside a composer on the left', () => {
    const leftComposer = { left: 0, top: 640, right: 360, bottom: 876 };
    expect(toastStackOffset('bottom-left', leftComposer, viewport, 300)).toEqual({ left: 372 });
  });
});
