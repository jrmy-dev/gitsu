// Merge preview computed from the already-available commit list (no dedicated backend call).

export interface MergePreview {
  /** Commits reachable from the source but not from the target. */
  incoming: number;
  /** The target is an ancestor of the source: the merge only moves the branch pointer. */
  fastForward: boolean;
}

interface CommitNode { sha: string; parents: string[] }

const FROM_SOURCE = 1;
const FROM_TARGET = 2;

/**
 * `commits` must be topologically ordered (children before parents), as cmd_list_commits
 * returns them. Paints reachability from both tips in one pass and stops as soon as no
 * source-only commit is left, so a long (possibly truncated) history is not walked to the end.
 * Returns null when the answer is unknown: a tip is not loaded, or a source-only commit has a
 * parent outside the loaded window.
 */
export function mergePreview(commits: CommitNode[], targetSha: string, sourceSha: string): MergePreview | null {
  const loaded = new Set(commits.map(c => c.sha));
  if (!loaded.has(targetSha) || !loaded.has(sourceSha)) return null;

  const flags = new Map<string, number>([[sourceSha, FROM_SOURCE]]);
  flags.set(targetSha, (flags.get(targetSha) ?? 0) | FROM_TARGET);
  const pendingSourceOnly = new Set<string>(flags.get(sourceSha) === FROM_SOURCE ? [sourceSha] : []);
  let incoming = 0;

  for (const c of commits) {
    if (pendingSourceOnly.size === 0) break;
    const f = flags.get(c.sha);
    if (!f) continue;
    pendingSourceOnly.delete(c.sha);
    if (f === FROM_SOURCE) incoming++;
    for (const p of c.parents) {
      if (!loaded.has(p)) {
        if (f === FROM_SOURCE) return null;
        continue;
      }
      const next = (flags.get(p) ?? 0) | f;
      flags.set(p, next);
      if (next === FROM_SOURCE) pendingSourceOnly.add(p);
      else pendingSourceOnly.delete(p);
    }
  }
  const fastForward = ((flags.get(targetSha) ?? 0) & FROM_SOURCE) !== 0 && incoming > 0;
  return { incoming, fastForward };
}
