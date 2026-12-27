import { describe, expect, it } from 'vitest';
import { placeMenu } from '../utils/menuPlacement';

const vp = { width: 800, height: 600 };

describe('placeMenu', () => {
  it('keeps the pointer position when the menu fits', () => {
    expect(placeMenu(100, 100, { width: 200, height: 300 }, vp)).toMatchObject({ left: 100, top: 100 });
  });
  it('shifts the menu inside the right and bottom edges', () => {
    expect(placeMenu(780, 580, { width: 200, height: 300 }, vp)).toMatchObject({ left: 592, top: 292 });
  });
  it('caps a menu taller than the window to the available height', () => {
    const p = placeMenu(10, 400, { width: 200, height: 900 }, vp);
    expect(p.maxHeight).toBe(584);
    expect(p.top).toBe(8);
  });
  it('never goes past the left and top edges', () => {
    expect(placeMenu(-20, -5, { width: 100, height: 100 }, vp)).toMatchObject({ left: 8, top: 8 });
  });
});

import { overflowMenuPoint } from '../components/OverflowMenu';

describe('overflowMenuPoint', () => {
  const button = { top: 100, bottom: 124, right: 700 };
  it('right-aligns the measured menu with its button, below it', () => {
    expect(overflowMenuPoint(button, 180, 120, false, 900)).toEqual({ x: 520, y: 128 });
  });
  it('opens upward by the measured height when it would not fit below, or from a modal footer', () => {
    expect(overflowMenuPoint({ top: 800, bottom: 824, right: 700 }, 180, 120, false, 900)).toEqual({ x: 520, y: 676 });
    expect(overflowMenuPoint(button, 180, 60, true, 900)).toEqual({ x: 520, y: 36 });
  });
});

import { tidyMenuItems } from '../components/FileListParts';

describe('tidyMenuItems', () => {
  const run = () => {};
  it('collapses separators and puts destructive entries last', () => {
    const out = tidyMenuItems(['-', { label: 'A', run }, '-', '-', { label: 'Del', run, danger: true }, { label: 'B', run }, '-']);
    expect(out.map(i => (i === '-' ? '-' : i.label))).toEqual(['A', '-', 'B', '-', 'Del']);
  });
});
