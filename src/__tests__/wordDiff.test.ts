import { describe, expect, it } from 'vitest';
import type { DiffLine } from '../utils/diffParser';
import { applyWordRanges, hunkWordRanges, tokenize, wordDiffPair, WORD_DIFF_MAX_LINE } from '../utils/wordDiff';

const del = (content: string, oldNo = 1): DiffLine => ({ kind: 'del', content, oldNo, newNo: null });
const add = (content: string, newNo = 1): DiffLine => ({ kind: 'add', content, oldNo: null, newNo });
const ctx = (content: string): DiffLine => ({ kind: 'ctx', content, oldNo: 1, newNo: 1 });

describe('tokenize', () => {
  it('splits words, whitespace and punctuation', () => {
    expect(tokenize('foo(bar, 1)')).toEqual(['foo', '(', 'bar', ',', ' ', '1', ')']);
  });
});

describe('wordDiffPair', () => {
  it('highlights only the changed word', () => {
    const r = wordDiffPair('const total = price * qty;', 'const total = cost * qty;')!;
    expect(r.a).toEqual([[14, 19]]);
    expect(r.b).toEqual([[14, 18]]);
  });

  it('handles an insertion', () => {
    const r = wordDiffPair('call(a)', 'call(a, b)')!;
    expect(r.a).toEqual([]);
    expect(r.b).toEqual([[6, 9]]);
  });

  it('returns null for identical, unrelated or very long lines', () => {
    expect(wordDiffPair('same', 'same')).toBeNull();
    expect(wordDiffPair('alpha beta', 'gamma delta')).toBeNull();
    const long = 'x '.repeat(WORD_DIFF_MAX_LINE);
    expect(wordDiffPair(long, `${long}y`)).toBeNull();
  });

  it('merges ranges separated only by whitespace', () => {
    const r = wordDiffPair('keep one two keep', 'keep uno dos keep')!;
    expect(r.a).toEqual([[5, 12]]);
  });
});

describe('hunkWordRanges', () => {
  it('pairs removed and added lines in order and ignores context', () => {
    const d1 = del('let a = 1;'), d2 = del('let b = 2;'), a1 = add('let a = 10;'), a2 = add('let b = 20;');
    const m = hunkWordRanges([ctx('x'), d1, d2, a1, a2, ctx('y')]);
    expect(m.get(d1)).toEqual([[8, 9]]);
    expect(m.get(a2)).toEqual([[8, 10]]);
    expect(m.size).toBe(4);
  });

  it('leaves unpaired lines alone', () => {
    const d = del('only removed');
    expect(hunkWordRanges([d]).size).toBe(0);
  });
});

describe('applyWordRanges', () => {
  it('returns the input segments when there is nothing to mark', () => {
    const segs = [{ text: 'ab', cls: 'k' }];
    expect(applyWordRanges('ab', segs, [])).toBe(segs);
    expect(applyWordRanges('ab', null, undefined)).toBeNull();
  });

  it('marks ranges over plain text', () => {
    expect(applyWordRanges('abcdef', null, [[2, 4]])).toEqual([
      { text: 'ab', cls: undefined },
      { text: 'cd', cls: 'wd-change' },
      { text: 'ef', cls: undefined },
    ]);
  });

  it('keeps syntax classes and splits across segments', () => {
    const out = applyWordRanges('foobar', [{ text: 'foo', cls: 'kw' }, { text: 'bar' }], [[2, 4]])!;
    expect(out.map(s => [s.text, s.cls])).toEqual([
      ['fo', 'kw'], ['o', 'kw wd-change'], ['b', 'wd-change'], ['ar', undefined],
    ]);
    expect(out.map(s => s.text).join('')).toBe('foobar');
  });
});
