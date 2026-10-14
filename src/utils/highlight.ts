// Syntax highlighting for diffs, file and blame views. The whole text is parsed once (so
// multi-line strings and comments stay correct) and the tokens are then cut per line. The
// CodeMirror / Lezer code and the language grammars load lazily, from the app bundle only.

/** A run of text with an optional `tok-*` class (from @lezer/highlight's classHighlighter). */
export interface Seg { text: string; cls?: string }
export interface Span { from: number; to: number; cls: string }

/** Above this many characters the text is shown without highlighting. */
export const MAX_HIGHLIGHT_CHARS = 1_000_000;

/**
 * Cuts sorted, non-overlapping token spans of `text` into per-line segments (lines split on
 * '\n', a trailing '\r' dropped). A span crossing line ends (block comment, template string)
 * is split so each line keeps its class.
 */
export function tokensToLines(text: string, spans: readonly Span[]): Seg[][] {
  const lines: Seg[][] = [];
  let lineStart = 0;
  let si = 0;
  for (;;) {
    const nl = text.indexOf('\n', lineStart);
    const end = nl < 0 ? text.length : nl;
    const contentEnd = end > lineStart && text[end - 1] === '\r' ? end - 1 : end;
    while (si < spans.length && spans[si].to <= lineStart) si++;
    const segs: Seg[] = [];
    let pos = lineStart;
    let k = si;
    while (k < spans.length && spans[k].from < contentEnd) {
      const s = spans[k];
      const from = Math.max(s.from, pos);
      const to = Math.min(s.to, contentEnd);
      if (from > pos) segs.push({ text: text.slice(pos, from) });
      if (to > from) segs.push({ text: text.slice(from, to), cls: s.cls });
      pos = Math.max(pos, to);
      if (s.to > contentEnd) break;
      k++;
    }
    if (pos < contentEnd) segs.push({ text: text.slice(pos, contentEnd) });
    lines.push(segs);
    si = k;
    if (nl < 0) break;
    lineStart = nl + 1;
  }
  return lines;
}

/** Plain text of a segment list (used to check a highlighted line still matches). */
export function segText(segs: readonly Seg[]): string {
  let s = '';
  for (const x of segs) s += x.text;
  return s;
}

/**
 * Text of one side of a diff rebuilt from its hunks, when the full file is not available:
 * lines keep their real numbers (gaps between hunks are empty lines), so the result maps
 * by line number like a full file would.
 */
export function sideText(hunks: readonly { lines: readonly { kind: string; content: string; oldNo: number | null; newNo: number | null }[] }[], side: 'old' | 'new'): string {
  const out: string[] = [];
  for (const h of hunks) {
    for (const l of h.lines) {
      const n = side === 'old' ? l.oldNo : l.newNo;
      if (n == null || (side === 'old' ? l.kind === 'add' : l.kind === 'del')) continue;
      while (out.length < n - 1) out.push('');
      out[n - 1] = l.content;
    }
  }
  return out.join('\n');
}

function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

const MAX_CACHE = 24;
const cache = new Map<string, Promise<Seg[][] | null>>();

/**
 * Per-line tokens of `text` for the language of `path`, or null when the language is
 * unknown, the text too large, or the grammar failed to load.
 */
export function highlightText(path: string, text: string): Promise<Seg[][] | null> {
  if (!text || text.length > MAX_HIGHLIGHT_CHARS) return Promise.resolve(null);
  const key = `${path}\0${text.length}\0${hash(text)}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const promise = import('./highlightEngine')
    .then(m => m.highlight(path, text))
    .catch(() => null);
  cache.set(key, promise);
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value as string);
  return promise;
}
