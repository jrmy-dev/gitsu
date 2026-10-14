// Signature marks of the graph rows: the statuses of the visible commits are asked for in one
// call once the scrolling settles (see `requestSignatures`).
import type { GraphRow } from './graphModel';

/** Quiet time after the last scroll or reload before the visible commits are asked for. */
export const SIGNATURE_SETTLE_MS = 150;

/** Commit ids of the rows `start..end` (inclusive); WIP, worktree and stash rows show no signature. */
export function commitShasIn(rows: readonly GraphRow[], start: number, end: number): string[] {
  const shas: string[] = [];
  for (let i = Math.max(0, start); i <= end && i < rows.length; i++) {
    if (rows[i].kind === 'commit') shas.push(rows[i].sha);
  }
  return shas;
}
