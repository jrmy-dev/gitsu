// Intra-line ("word level") diff: pairs removed and added lines of a hunk and finds the
// character ranges that really changed, so the diff views can highlight them.
import type { DiffLine } from './diffParser';
import type { Seg } from './highlight';

/** Half-open character range [start, end) of a line. */
export type Range = [number, number];

/** Lines longer than this are never compared: the cost is not worth the highlight. */
export const WORD_DIFF_MAX_LINE = 600;
/** Upper bound of the token-matrix size (cost of the LCS table). */
const MAX_CELLS = 40_000;
/** Below this share of unchanged tokens the lines are unrelated: highlight nothing. */
const MIN_COMMON_RATIO = 0.3;

const TOKEN_RE = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;

export function tokenize(s: string): string[] {
  return s.match(TOKEN_RE) ?? [];
}

const isSpace = (t: string) => /^\s+$/.test(t);

/** Merges ranges that touch, or that are only separated by whitespace in `text`. */
function mergeRanges(ranges: Range[], text: string): Range[] {
  const out: Range[] = [];
  for (const r of ranges) {
    const last = out[out.length - 1];
    if (last && (last[1] >= r[0] || /^\s*$/.test(text.slice(last[1], r[0])))) last[1] = r[1];
    else out.push([r[0], r[1]]);
  }
  return out;
}

/**
 * Changed ranges of both strings, or null when the pair is not worth highlighting
 * (identical, too long, too different).
 */
export function wordDiffPair(a: string, b: string): { a: Range[]; b: Range[] } | null {
  if (a === b || a.length > WORD_DIFF_MAX_LINE || b.length > WORD_DIFF_MAX_LINE) return null;
  const ta = tokenize(a);
  const tb = tokenize(b);

  let pre = 0;
  while (pre < ta.length && pre < tb.length && ta[pre] === tb[pre]) pre++;
  let suf = 0;
  while (suf < ta.length - pre && suf < tb.length - pre && ta[ta.length - 1 - suf] === tb[tb.length - 1 - suf]) suf++;
  const ma = ta.slice(pre, ta.length - suf);
  const mb = tb.slice(pre, tb.length - suf);
  if ((ma.length + 1) * (mb.length + 1) > MAX_CELLS) return null;

  const n = ma.length;
  const m = mb.length;
  const w = m + 1;
  const dp = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = ma[i] === mb[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }

  const common = pre + suf + dp[0];
  const total = Math.max(ta.length, tb.length);
  const meaningfulCommon = (() => {
    let c = 0;
    for (let k = 0; k < pre; k++) if (!isSpace(ta[k])) c++;
    for (let k = 0; k < suf; k++) if (!isSpace(ta[ta.length - 1 - k])) c++;
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (ma[i] === mb[j]) { if (!isSpace(ma[i])) c++; i++; j++; }
      else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
      else j++;
    }
    return c;
  })();
  if (meaningfulCommon === 0 || common / total < MIN_COMMON_RATIO) return null;

  const rangesA: Range[] = [];
  const rangesB: Range[] = [];
  let posA = ta.slice(0, pre).join('').length;
  let posB = posA;
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && ma[i] === mb[j]) {
      posA += ma[i].length; posB += mb[j].length; i++; j++;
    } else if (j >= m || (i < n && dp[(i + 1) * w + j] >= dp[i * w + j + 1])) {
      rangesA.push([posA, posA + ma[i].length]); posA += ma[i].length; i++;
    } else {
      rangesB.push([posB, posB + mb[j].length]); posB += mb[j].length; j++;
    }
  }
  return { a: mergeRanges(rangesA, a), b: mergeRanges(rangesB, b) };
}

/**
 * Pairs each run of removed lines with the run of added lines that follows it (in order,
 * like the split view does) and returns the changed ranges of every paired line.
 */
export function hunkWordRanges(lines: DiffLine[]): Map<DiffLine, Range[]> {
  const out = new Map<DiffLine, Range[]>();
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind === 'ctx') { i++; continue; }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].kind === 'del') dels.push(lines[i++]);
    while (i < lines.length && lines[i].kind === 'add') adds.push(lines[i++]);
    const n = Math.min(dels.length, adds.length);
    for (let k = 0; k < n; k++) {
      const r = wordDiffPair(dels[k].content, adds[k].content);
      if (!r) continue;
      if (r.a.length) out.set(dels[k], r.a);
      if (r.b.length) out.set(adds[k], r.b);
    }
  }
  return out;
}

/** CSS class put on the changed parts of a line. */
export const WORD_CHANGE_CLASS = 'wd-change';

/**
 * Splits `segs` (syntax tokens; plain text when null) so the given ranges carry the
 * word-change class on top of their own class.
 */
export function applyWordRanges(text: string, segs: Seg[] | null | undefined, ranges: Range[] | undefined): Seg[] | null {
  if (!ranges || !ranges.length) return segs ?? null;
  const base: Seg[] = segs && segs.length ? segs : [{ text }];
  const out: Seg[] = [];
  let pos = 0;
  let ri = 0;
  for (const seg of base) {
    const segEnd = pos + seg.text.length;
    let cur = pos;
    while (cur < segEnd) {
      while (ri < ranges.length && ranges[ri][1] <= cur) ri++;
      const r = ranges[ri];
      if (!r || r[0] >= segEnd) {
        out.push({ text: seg.text.slice(cur - pos), cls: seg.cls });
        cur = segEnd;
      } else if (r[0] > cur) {
        out.push({ text: seg.text.slice(cur - pos, r[0] - pos), cls: seg.cls });
        cur = r[0];
      } else {
        const end = Math.min(r[1], segEnd);
        out.push({ text: seg.text.slice(cur - pos, end - pos), cls: seg.cls ? `${seg.cls} ${WORD_CHANGE_CLASS}` : WORD_CHANGE_CLASS });
        cur = end;
      }
    }
    pos = segEnd;
  }
  return out;
}
