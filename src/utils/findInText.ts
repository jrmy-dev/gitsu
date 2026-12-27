// Plain-text search used by the find bar of the read-only views.

/** Hard cap so a one-letter query in a huge file stays responsive. */
export const MAX_FIND_MATCHES = 5000;

/** Start offsets of the non-overlapping occurrences of `query` in `text`. */
export function findMatches(text: string, query: string, caseSensitive: boolean, limit = MAX_FIND_MATCHES): number[] {
  if (!query) return [];
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const out: number[] = [];
  let from = 0;
  while (out.length < limit) {
    const i = hay.indexOf(needle, from);
    if (i < 0) break;
    out.push(i);
    from = i + needle.length;
  }
  return out;
}

/** Index of the match after / before `current` (wrapping); -1 when there is none. */
export function stepMatch(count: number, current: number, dir: 1 | -1): number {
  if (count <= 0) return -1;
  if (current < 0) return dir === 1 ? 0 : count - 1;
  return (current + dir + count) % count;
}

/** "3 of 12", "12 matches" before one is selected, "No matches", or "" when nothing is searched (same wording as the graph filter). */
export function matchLabel(query: string, count: number, current: number, capped = false): string {
  if (!query) return '';
  if (count === 0) return 'No matches';
  if (current < 0) return `${count}${capped ? '+' : ''} match${count === 1 && !capped ? '' : 'es'}`;
  return `${current + 1} of ${count}${capped ? '+' : ''}`;
}
