// Next / previous change in a rendered diff: a "change" is a run of added or removed rows.

/** Indices of the rows that start a run of changed rows ('add' / 'del'). */
export function changeStarts(kinds: readonly string[]): number[] {
  const starts: number[] = [];
  let inChange = false;
  kinds.forEach((k, i) => {
    const changed = k === 'add' || k === 'del';
    if (changed && !inChange) starts.push(i);
    inChange = changed;
  });
  return starts;
}

/**
 * Row to scroll to from `current` (the first visible row): the next run strictly below it,
 * or the previous run strictly above it. Null at either end.
 */
export function nextChange(starts: readonly number[], current: number, dir: 1 | -1): number | null {
  if (dir > 0) return starts.find(s => s > current) ?? null;
  for (let i = starts.length - 1; i >= 0; i--) if (starts[i] < current) return starts[i];
  return null;
}
