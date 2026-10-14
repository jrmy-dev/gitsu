// Line-based three-way merge (diff3) for the built-in merge tool. Both sides are diffed
// against the common ancestor; changes of one side only merge cleanly, changes of both sides
// that overlap or touch (as in Git) are conflicts unless they are identical.

/** Half-open range of line indexes. */
export interface LineRange { start: number; end: number }

/**
 * - stable: unchanged on both sides
 * - a / b: changed on that side only (merged automatically)
 * - same: changed identically on both sides (merged automatically)
 * - conflict: changed differently on both sides
 */
export type RegionKind = 'stable' | 'a' | 'b' | 'same' | 'conflict';

export interface MergeRegion {
  kind: RegionKind;
  base: LineRange;
  a: LineRange;
  b: LineRange;
  /** Resolved lines; empty for conflicts (their lines are `a` / `b` ranges of the sides). */
  lines: string[];
  /** Index among conflicts; -1 for the other kinds. */
  conflict: number;
}

export interface Diff3Result {
  base: string[];
  a: string[];
  b: string[];
  regions: MergeRegion[];
  conflicts: number;
}

export interface Diff3Options {
  /** Lines differing only in whitespace (line endings included) compare equal. */
  ignoreWhitespace?: boolean;
}

interface Hunk { oStart: number; oEnd: number; nStart: number; nEnd: number }

/**
 * Above this edit distance the changed middle part is reported as one replaced block, which
 * bounds time and memory (the trace grows with its square) on unrelated texts.
 */
export const MAX_EDIT_COST = 2000;

/** Lines with their terminators kept ("a\n", "b\r\n", "last"). */
export function splitLines(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  while (start < text.length) {
    const nl = text.indexOf('\n', start);
    if (nl < 0) { out.push(text.slice(start)); break; }
    out.push(text.slice(start, nl + 1));
    start = nl + 1;
  }
  return out;
}

/** Myers diff of two id sequences, as hunks of `o` replaced by `n`. */
export function diffIds(o: readonly number[], n: readonly number[], maxCost = MAX_EDIT_COST): Hunk[] {
  let pre = 0;
  while (pre < o.length && pre < n.length && o[pre] === n[pre]) pre++;
  let suf = 0;
  while (suf < o.length - pre && suf < n.length - pre && o[o.length - 1 - suf] === n[n.length - 1 - suf]) suf++;
  const N = o.length - pre - suf;
  const M = n.length - pre - suf;
  if (N === 0 && M === 0) return [];
  const whole = [{ oStart: pre, oEnd: pre + N, nStart: pre, nEnd: pre + M }];
  if (N === 0 || M === 0) return whole;
  const A = (i: number) => o[pre + i];
  const B = (i: number) => n[pre + i];

  const max = N + M;
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  // trace[d] holds v[-d..d] as it was before step d.
  const trace: Int32Array[] = [];
  let done = false;
  for (let d = 0; d <= max && !done; d++) {
    if (d > maxCost) return whole;
    trace.push(v.slice(off - d, off + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < N && y < M && A(x) === B(y)) { x++; y++; }
      v[off + k] = x;
      if (x >= N && y >= M) { done = true; break; }
    }
  }

  // Walk back collecting the matched pairs (diagonal moves).
  const pairs: [number, number][] = [];
  let x = N;
  let y = M;
  for (let d = trace.length - 1; d >= 0; d--) {
    const k = x - y;
    let prevX = 0;
    let prevY = 0;
    // Where the snake of step d starts: right after its single insertion / deletion.
    let midX = 0;
    if (d > 0) {
      const t = trace[d];
      const at = (kk: number) => t[kk + d];
      const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
      prevX = at(prevK);
      prevY = prevX - prevK;
      midX = prevK === k + 1 ? prevX : prevX + 1;
    }
    const midY = midX - k;
    while (x > midX && y > midY) { x--; y--; pairs.push([x, y]); }
    x = prevX;
    y = prevY;
  }
  pairs.reverse();

  const hunks: Hunk[] = [];
  let pa = 0;
  let pb = 0;
  for (const [ia, ib] of [...pairs, [N, M] as [number, number]]) {
    if (ia > pa || ib > pb) hunks.push({ oStart: pre + pa, oEnd: pre + ia, nStart: pre + pb, nEnd: pre + ib });
    pa = ia + 1;
    pb = ib + 1;
  }
  return hunks;
}

function sameIds(x: readonly number[], xs: number, xe: number, y: readonly number[], ys: number, ye: number): boolean {
  if (xe - xs !== ye - ys) return false;
  for (let i = 0; i < xe - xs; i++) if (x[xs + i] !== y[ys + i]) return false;
  return true;
}

export function diff3Merge(baseText: string, aText: string, bText: string, opts: Diff3Options = {}): Diff3Result {
  const base = splitLines(baseText);
  const a = splitLines(aText);
  const b = splitLines(bText);
  const ids = new Map<string, number>();
  const idOf = (line: string) => {
    const key = opts.ignoreWhitespace ? line.replace(/\s+/g, '') : line;
    let id = ids.get(key);
    if (id === undefined) { id = ids.size; ids.set(key, id); }
    return id;
  };
  const oi = base.map(idOf);
  const ai = a.map(idOf);
  const bi = b.map(idOf);
  type SideHunk = Hunk & { side: 'a' | 'b' };
  const all: SideHunk[] = [
    ...diffIds(oi, ai).map(h => ({ ...h, side: 'a' as const })),
    ...diffIds(oi, bi).map(h => ({ ...h, side: 'b' as const })),
  ].sort((p, q) => p.oStart - q.oStart || p.oEnd - q.oEnd);

  const regions: MergeRegion[] = [];
  let conflicts = 0;
  let basePos = 0;
  let offA = 0;
  let offB = 0;
  const r = (start: number, end: number): LineRange => ({ start, end });
  const push = (kind: RegionKind, o: LineRange, ra: LineRange, rb: LineRange, lines: string[]) => {
    regions.push({ kind, base: o, a: ra, b: rb, lines, conflict: kind === 'conflict' ? conflicts++ : -1 });
  };
  const pushStable = (end: number) => {
    if (end <= basePos) return;
    push('stable', r(basePos, end), r(basePos + offA, end + offA), r(basePos + offB, end + offB), a.slice(basePos + offA, end + offA));
  };

  let i = 0;
  while (i < all.length) {
    const rs = all[i].oStart;
    let re = all[i].oEnd;
    const group = [all[i++]];
    // Touching changes conflict too, as in Git.
    while (i < all.length && all[i].oStart <= re) {
      re = Math.max(re, all[i].oEnd);
      group.push(all[i++]);
    }
    pushStable(rs);
    const span = (hs: SideHunk[], offset: number): [number, number] => hs.length
      ? [hs[0].nStart - (hs[0].oStart - rs), hs[hs.length - 1].nEnd + (re - hs[hs.length - 1].oEnd)]
      : [rs + offset, re + offset];
    const ga = group.filter(h => h.side === 'a');
    const gb = group.filter(h => h.side === 'b');
    const [as, ae] = span(ga, offA);
    const [bs, be] = span(gb, offB);
    const o = r(rs, re);
    if (!gb.length) push('a', o, r(as, ae), r(bs, be), a.slice(as, ae));
    else if (!ga.length) push('b', o, r(as, ae), r(bs, be), b.slice(bs, be));
    else if (sameIds(ai, as, ae, bi, bs, be)) push('same', o, r(as, ae), r(bs, be), a.slice(as, ae));
    else {
      // Lines both sides added identically at the edges are not part of the conflict.
      let p = 0;
      while (as + p < ae && bs + p < be && ai[as + p] === bi[bs + p]) p++;
      let s = 0;
      while (ae - s > as + p && be - s > bs + p && ai[ae - 1 - s] === bi[be - 1 - s]) s++;
      if (p) push('same', r(rs, rs), r(as, as + p), r(bs, bs + p), a.slice(as, as + p));
      push('conflict', o, r(as + p, ae - s), r(bs + p, be - s), []);
      if (s) push('same', r(re, re), r(ae - s, ae), r(be - s, be), a.slice(ae - s, ae));
    }
    offA = ae - re;
    offB = be - re;
    basePos = re;
  }
  pushStable(base.length);
  return { base, a, b, regions, conflicts };
}
