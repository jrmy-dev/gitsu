// Fuzzy matching for the command palette and its pickers: the query characters must appear
// in order; matches at word starts and consecutive runs score higher, gaps cost a little.

export interface FuzzyMatch {
  score: number;
  /** Matched character positions in the text, ascending. */
  indices: number[];
}

const SEPARATORS = new Set([' ', '/', '\\', '-', '_', '.', ':', '(', '[', '@']);

const MATCH = 16;
const CONSECUTIVE = 12;
const BOUNDARY = 10;
const FIRST_CHAR = 14;
const GAP = 1;

function boundaryBonus(text: string, j: number): number {
  if (j === 0) return FIRST_CHAR;
  const prev = text[j - 1];
  if (SEPARATORS.has(prev)) return BOUNDARY;
  const cur = text[j];
  // camelCase hump: "sB" in "stageBranch".
  if (prev === prev.toLowerCase() && prev !== prev.toUpperCase() && cur !== cur.toLowerCase()) return BOUNDARY - 2;
  return 0;
}

/**
 * Best-scoring alignment of `query` inside `text` (case-insensitive), or null when the
 * query is not a subsequence. Whitespace in the query is ignored. O(query × text).
 */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const q = query.replace(/\s+/g, '').toLowerCase();
  if (!q) return { score: 0, indices: [] };
  const t = text.toLowerCase();
  const m = q.length, n = t.length;
  if (m > n) return null;

  // Cheap subsequence test first: most candidates of a large list are rejected here.
  for (let i = 0, j = 0; i < m; j++) {
    if (j >= n) return null;
    if (q[i] === t[j]) i++;
  }

  const NEG = -1e9;
  // score[i*n + j]: best score with q[i] matched at text position j; from[] for backtracking.
  const score = new Float64Array(m * n).fill(NEG);
  const from = new Int32Array(m * n).fill(-1);
  for (let j = 0; j < n; j++) {
    if (t[j] === q[0]) score[j] = MATCH + boundaryBonus(text, j) - j * 0.2;
  }
  for (let i = 1; i < m; i++) {
    let best = NEG, bestK = -1;
    const row = i * n, prevRow = (i - 1) * n;
    for (let j = i; j < n; j++) {
      // Best previous match strictly before j, gap cost growing with the distance.
      const cand = score[prevRow + j - 1];
      if (best !== NEG) best -= GAP;
      if (cand > NEG && cand >= best) { best = cand; bestK = j - 1; }
      if (t[j] !== q[i] || best === NEG) continue;
      const consecutive = score[prevRow + j - 1];
      const viaRun = consecutive > NEG ? consecutive + CONSECUTIVE : NEG;
      const base = MATCH + boundaryBonus(text, j);
      if (viaRun >= best) { score[row + j] = viaRun + base; from[row + j] = j - 1; }
      else { score[row + j] = best + base; from[row + j] = bestK; }
    }
  }

  let end = -1, top = NEG;
  const last = (m - 1) * n;
  for (let j = m - 1; j < n; j++) {
    if (score[last + j] > top) { top = score[last + j]; end = j; }
  }
  if (end < 0) return null;
  const indices = new Array<number>(m);
  for (let i = m - 1, j = end; i >= 0; i--) {
    indices[i] = j;
    j = from[i * n + j];
  }
  // Shorter texts win ties: "Push" before "Push tags" for "push".
  return { score: top - n * 0.05, indices };
}

/** Splits `text` into runs for rendering, `hit` marking matched characters. */
export function highlightSegments(text: string, indices: number[]): { text: string; hit: boolean }[] {
  if (!indices.length) return text ? [{ text, hit: false }] : [];
  const hits = new Set(indices);
  const out: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const hit = hits.has(i);
    const last = out[out.length - 1];
    if (last && last.hit === hit) last.text += text[i];
    else out.push({ text: text[i], hit });
  }
  return out;
}

export interface Ranked<T> {
  item: T;
  score: number;
  /** Matched positions in the primary text; empty when only a secondary field matched. */
  indices: number[];
}

/** Every query token starts a word of `text` ("gitflow" does not hide inside "Git LFS … check out … flow"). */
function wordPrefixMatch(query: string, text: string): boolean {
  const words = text.toLowerCase().split(/[\s/\\\-_.:()[\]@]+/).filter(Boolean);
  return query.toLowerCase().split(/\s+/).filter(Boolean).every(t => words.some(w => w.startsWith(t)));
}

/**
 * Filters and sorts `items` by fuzzy score. `primary` is highlighted; `secondary` (keywords,
 * path...) can also match, with a penalty so primary matches come first. Stable for ties.
 * `secondaryWordPrefix`: the secondary text matches only on word prefixes, not as a subsequence
 * (categories and keywords are words, where a scattered match lists unrelated commands).
 */
export function rankFuzzy<T>(
  items: readonly T[],
  query: string,
  primary: (item: T) => string,
  secondary?: (item: T) => string,
  limit = Infinity,
  opts: { secondaryWordPrefix?: boolean } = {},
): Ranked<T>[] {
  const out: (Ranked<T> & { order: number })[] = [];
  items.forEach((item, order) => {
    const p = fuzzyMatch(query, primary(item));
    if (p) { out.push({ item, score: p.score, indices: p.indices, order }); return; }
    const extra = secondary?.(item);
    const s = extra && (!opts.secondaryWordPrefix || wordPrefixMatch(query, extra)) ? fuzzyMatch(query, extra) : null;
    if (s) out.push({ item, score: s.score - 40, indices: [], order });
  });
  out.sort((a, b) => b.score - a.score || a.order - b.order);
  return out.slice(0, limit).map(({ item, score, indices }) => ({ item, score, indices }));
}
