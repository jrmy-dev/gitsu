import { describe, expect, it } from 'vitest';
import { findMatches, matchLabel, stepMatch } from '../utils/findInText';
import { hasFinder, openFind, openFindInFocus, registerFinder } from '../stores/findStore';

describe('findMatches', () => {
  it('is case-insensitive by default and non-overlapping', () => {
    expect(findMatches('Foo foo FOO', 'foo', false)).toEqual([0, 4, 8]);
    expect(findMatches('Foo foo FOO', 'foo', true)).toEqual([4]);
    expect(findMatches('aaaa', 'aa', true)).toEqual([0, 2]);
  });
  it('returns nothing for an empty query and respects the limit', () => {
    expect(findMatches('abc', '', false)).toEqual([]);
    expect(findMatches('a a a a', 'a', false, 2)).toEqual([0, 2]);
  });
});

describe('stepMatch / matchLabel', () => {
  it('wraps around in both directions', () => {
    expect(stepMatch(3, 2, 1)).toBe(0);
    expect(stepMatch(3, 0, -1)).toBe(2);
    expect(stepMatch(3, -1, 1)).toBe(0);
    expect(stepMatch(3, -1, -1)).toBe(2);
    expect(stepMatch(0, -1, 1)).toBe(-1);
  });
  it('labels the match count', () => {
    expect(matchLabel('', 0, -1)).toBe('');
    expect(matchLabel('x', 0, -1)).toBe('No matches');
    expect(matchLabel('x', 4, -1)).toBe('4 matches');
    expect(matchLabel('x', 12, 2)).toBe('3 of 12');
    expect(matchLabel('x', 5000, 0, true)).toBe('1 of 5000+');
  });
});

describe('finder registry', () => {
  it('opens the latest finder and unregisters', () => {
    expect(hasFinder()).toBe(false);
    expect(openFind()).toBe(false);
    let opened = 0;
    const off = registerFinder({ open: () => { opened++; }, root: () => undefined });
    expect(hasFinder()).toBe(true);
    expect(openFind()).toBe(true);
    expect(opened).toBe(1);
    expect(openFindInFocus()).toBe(false);
    off();
    expect(hasFinder()).toBe(false);
  });
});

describe('diff find selector', () => {
  it('counts a split-view context line once', async () => {
    const { collectRanges, DIFF_FIND_SELECTOR } = await import('../components/FindBar');
    const root = document.createElement('div');
    root.innerHTML = `
      <div class="dv-srow"><span class="dv-ln"></span><span class="dv-code ctx">foo</span><span class="dv-ln"></span><span class="dv-code ctx">foo</span></div>
      <div class="dv-srow"><span class="dv-ln"></span><span class="dv-code del">foo a</span><span class="dv-ln"></span><span class="dv-code add">foo b</span></div>
      <div class="dv-row add"><span class="dv-code">foo</span></div>`;
    expect(collectRanges(root, DIFF_FIND_SELECTOR, 'foo', false)).toHaveLength(4);
  });
});
