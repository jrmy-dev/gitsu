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

import { tidyMenuItems } from '../components/FileListParts';

describe('tidyMenuItems', () => {
  const run = () => {};
  it('collapses separators and puts destructive entries last', () => {
    const out = tidyMenuItems(['-', { label: 'A', run }, '-', '-', { label: 'Del', run, danger: true }, { label: 'B', run }, '-']);
    expect(out.map(i => (i === '-' ? '-' : i.label))).toEqual(['A', '-', 'B', '-', 'Del']);
  });
});
