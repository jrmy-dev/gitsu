// Lines added / removed and files changed per commit, for the graph's Changes column:
// requested for the visible rows only, batched, and cached by SHA (a commit never changes,
// so entries never go stale, whatever the repository).
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';

export interface CommitStats { additions: number; deletions: number; files: number }

const MAX_CACHED = 50_000;
const BATCH_DELAY_MS = 60;

const [stats, setStats] = createSignal<ReadonlyMap<string, CommitStats>>(new Map());
const pending = new Set<string>();
let queued = new Set<string>();
let queuedRepo: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

export function commitStatsOf(sha: string): CommitStats | undefined {
  return stats().get(sha);
}

/** Asks for the stats of `shas` not known yet (one backend call per short burst). */
export function requestCommitStats(repoId: string, shas: readonly string[]): void {
  if (queuedRepo !== repoId) { queued = new Set(); queuedRepo = repoId; }
  const known = stats();
  for (const s of shas) if (!known.has(s) && !pending.has(s)) queued.add(s);
  if (!queued.size || timer) return;
  timer = setTimeout(flush, BATCH_DELAY_MS);
}

function flush(): void {
  timer = null;
  const repoId = queuedRepo;
  const batch = [...queued];
  queued = new Set();
  if (!repoId || !batch.length) return;
  for (const s of batch) pending.add(s);
  invoke<{ sha: string; stats: CommitStats }[]>('cmd_commit_stats', { repoId, shas: batch })
    .then(list => {
      setStats(prev => {
        const next = new Map(prev.size > MAX_CACHED ? [] : prev);
        for (const e of list) next.set(e.sha, e.stats);
        return next;
      });
    })
    .catch(() => {})
    .finally(() => { for (const s of batch) pending.delete(s); });
}
