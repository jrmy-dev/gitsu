import { describe, expect, it } from 'vitest';
import { diff3Merge, diffIds, splitLines, type Diff3Result } from '../utils/diff3';
import { buildOutput } from '../utils/mergeTool';

const L = (...lines: string[]) => lines.map(l => `${l}\n`).join('');
const clean = (r: Diff3Result) => buildOutput(r, [], { a: 'A', b: 'B' }).text;
const kinds = (r: Diff3Result) => r.regions.map(x => x.kind);

describe('splitLines', () => {
  it('keeps terminators and a last line without one', () => {
    expect(splitLines('a\nb\r\nc')).toEqual(['a\n', 'b\r\n', 'c']);
    expect(splitLines('a\n')).toEqual(['a\n']);
    expect(splitLines('')).toEqual([]);
  });
});

describe('diffIds', () => {
  it('finds the minimal hunks', () => {
    expect(diffIds([1, 2, 3, 4], [1, 9, 3, 4, 5])).toEqual([
      { oStart: 1, oEnd: 2, nStart: 1, nEnd: 2 },
      { oStart: 4, oEnd: 4, nStart: 4, nEnd: 5 },
    ]);
    expect(diffIds([1, 2, 3], [1, 2, 3])).toEqual([]);
    expect(diffIds([], [1])).toEqual([{ oStart: 0, oEnd: 0, nStart: 0, nEnd: 1 }]);
  });

  it('pairs the longest common subsequence', () => {
    // a b c a b b a → c b a b a c (classic Myers example: 5 edits)
    const o = [1, 2, 3, 1, 2, 2, 1];
    const n = [3, 2, 1, 2, 1, 3];
    const hunks = diffIds(o, n);
    const edits = hunks.reduce((s, h) => s + (h.oEnd - h.oStart) + (h.nEnd - h.nStart), 0);
    expect(edits).toBe(5);
  });

  it('is minimal and rebuilds the new sequence on random inputs', () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let t = 0; t < 300; t++) {
      const o = Array.from({ length: rnd(12) }, () => rnd(4));
      const n = Array.from({ length: rnd(12) }, () => rnd(4));
      const hunks = diffIds(o, n);
      const rebuilt: number[] = [];
      let pos = 0;
      for (const h of hunks) {
        rebuilt.push(...o.slice(pos, h.oStart), ...n.slice(h.nStart, h.nEnd));
        pos = h.oEnd;
      }
      rebuilt.push(...o.slice(pos));
      expect(rebuilt).toEqual(n);
      const lcs = Array.from({ length: o.length + 1 }, () => new Array(n.length + 1).fill(0));
      for (let i = o.length - 1; i >= 0; i--) {
        for (let j = n.length - 1; j >= 0; j--) {
          lcs[i][j] = o[i] === n[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
        }
      }
      const edits = hunks.reduce((s, h) => s + (h.oEnd - h.oStart) + (h.nEnd - h.nStart), 0);
      expect(edits).toBe(o.length + n.length - 2 * lcs[0][0]);
    }
  });

  it('falls back to one block above the edit cost', () => {
    expect(diffIds([1, 2, 3, 4], [5, 6, 7, 8], 1)).toEqual([{ oStart: 0, oEnd: 4, nStart: 0, nEnd: 4 }]);
  });
});

describe('diff3Merge', () => {
  it('merges changes of different lines', () => {
    const r = diff3Merge(L('1', '2', '3', '4', '5'), L('one', '2', '3', '4', '5'), L('1', '2', '3', '4', 'five'));
    expect(r.conflicts).toBe(0);
    expect(clean(r)).toBe(L('one', '2', '3', '4', 'five'));
    expect(kinds(r)).toEqual(['a', 'stable', 'b']);
  });

  it('treats edits of adjacent lines as a conflict, like Git', () => {
    const r = diff3Merge(L('1', '2', '3'), L('1', 'two', '3'), L('1', '2', 'three'));
    expect(r.conflicts).toBe(1);
    const c = r.regions.find(x => x.kind === 'conflict')!;
    expect(r.a.slice(c.a.start, c.a.end)).toEqual(['two\n', '3\n']);
    expect(r.b.slice(c.b.start, c.b.end)).toEqual(['2\n', 'three\n']);
    expect(c.base).toEqual({ start: 1, end: 3 });
  });

  it('reports overlapping edits as one conflict with its base lines', () => {
    const r = diff3Merge(L('a', 'b', 'c', 'd'), L('a', 'X', 'Y', 'd'), L('a', 'P', 'd'));
    expect(r.conflicts).toBe(1);
    const c = r.regions[1];
    expect(c.kind).toBe('conflict');
    expect(r.base.slice(c.base.start, c.base.end)).toEqual(['b\n', 'c\n']);
    expect(kinds(r)).toEqual(['stable', 'conflict', 'stable']);
  });

  it('merges identical changes on both sides', () => {
    const r = diff3Merge(L('a', 'b', 'c'), L('a', 'B', 'c'), L('a', 'B', 'c'));
    expect(r.conflicts).toBe(0);
    expect(kinds(r)).toEqual(['stable', 'same', 'stable']);
    expect(clean(r)).toBe(L('a', 'B', 'c'));
  });

  it('keeps lines added identically at the edges of a conflict out of it', () => {
    const r = diff3Merge(L('a', 'z'), L('a', 'new', 'mine', 'z'), L('a', 'new', 'theirs', 'z'));
    expect(kinds(r)).toEqual(['stable', 'same', 'conflict', 'stable']);
    const c = r.regions[2];
    expect(r.a.slice(c.a.start, c.a.end)).toEqual(['mine\n']);
  });

  it('merges a deletion with an unrelated edit and conflicts on delete vs edit', () => {
    const del = diff3Merge(L('1', '2', '3', '4', '5'), L('1', '3', '4', '5'), L('1', '2', '3', '4', 'five'));
    expect(del.conflicts).toBe(0);
    expect(clean(del)).toBe(L('1', '3', '4', 'five'));
    const clash = diff3Merge(L('1', '2', '3'), L('1', '3'), L('1', 'two', '3'));
    expect(clash.conflicts).toBe(1);
    const c = clash.regions.find(x => x.kind === 'conflict')!;
    expect(c.a.end - c.a.start).toBe(0);
  });

  it('handles a last line without a newline', () => {
    const r = diff3Merge('a\nb', 'a\nb\nc', 'A\nb');
    // Appending to a line without a newline changes that line: it touches the other edit.
    expect(r.conflicts).toBe(1);
    const ok = diff3Merge('1\n2\n3\nlast', '1\n2\n3\nlast\nmore\n', 'one\n2\n3\nlast');
    expect(ok.conflicts).toBe(0);
    expect(clean(ok)).toBe('one\n2\n3\nlast\nmore\n');
  });

  it('merges CRLF files and keeps their line endings', () => {
    const crlf = (...l: string[]) => l.map(x => `${x}\r\n`).join('');
    const r = diff3Merge(crlf('1', '2', '3', '4'), crlf('one', '2', '3', '4'), crlf('1', '2', '3', 'four'));
    expect(r.conflicts).toBe(0);
    expect(clean(r)).toBe(crlf('one', '2', '3', 'four'));
  });

  it('ignores whitespace and line ending differences when asked', () => {
    const base = L('if (x) {', '  call();', '}');
    const a = L('if (x) {', '    call();', '}');
    const b = 'if (x) {\r\n  call(2);\r\n}\r\n';
    expect(diff3Merge(base, a, b).conflicts).toBe(1);
    const r = diff3Merge(base, a, b, { ignoreWhitespace: true });
    expect(r.conflicts).toBe(0);
    expect(clean(r)).toBe('if (x) {\n  call(2);\r\n}\n');
  });

  it('turns two additions to an empty base into one conflict', () => {
    const r = diff3Merge('', L('x'), L('y'));
    expect(r.conflicts).toBe(1);
    expect(kinds(r)).toEqual(['conflict']);
  });

  it('keeps every line of the sides in their regions', () => {
    const r = diff3Merge(L('a', 'b', 'c', 'd', 'e', 'f'), L('a', 'B', 'c', 'd', 'E', 'f', 'g'), L('a', 'b2', 'c', 'd', 'e', 'f'));
    let a = 0;
    let b = 0;
    for (const reg of r.regions) {
      expect(reg.a.start).toBe(a);
      expect(reg.b.start).toBe(b);
      a = reg.a.end;
      b = reg.b.end;
    }
    expect([a, b]).toEqual([r.a.length, r.b.length]);
  });
});
