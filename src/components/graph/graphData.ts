// Loading of the graph history: a first page sized by the settings, more pages on demand
// (lazy scrolling, "Load more", "Show all", search hits and parents outside the loaded rows)
// and full reloads when the repository, its refs or the visible refs change.
import { createSignal, untrack } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import type { CommitInfo, ReflogEntry, StashInfo } from '../../types';
import { errorMessage } from '../../utils/errorHandler';
import { findHeadSha, WIP_SHA } from './graphModel';

export const PAGE_SIZE = 1000;

export interface CommitPage {
  commits: CommitInfo[];
  total:   number;
  walk_id: string;
  /** The `knownWalk` sent is still current: `commits` only holds the WIP row, if any. */
  unchanged?: boolean;
}

export interface GraphFilterArg { hidden: string[]; solo: string[] }

export interface LoadRequest {
  repoId:      string;
  filter:      GraphFilterArg | null;
  /** Commits to load; null loads everything. */
  count:       number | null;
  withStashes: boolean;
}

/** Number of history commits in a commit list (the WIP pseudo-commit excluded). */
export function historyCount(commits: readonly CommitInfo[]): number {
  return commits.length - (commits[0]?.sha === WIP_SHA ? 1 : 0);
}

/**
 * Rows to request on a reload: at least the initial count, and as many as are loaded already
 * so a refresh never shrinks the history under the user (null = everything).
 */
export function reloadCount(initial: number, loaded: number, showAll: boolean): number | null {
  if (showAll) return null;
  return Math.max(initial, loaded);
}

export function createGraphData() {
  const [commits,     setCommits]     = createSignal<CommitInfo[]>([]);
  const [stashes,     setStashes]     = createSignal<StashInfo[]>([]);
  const [total,       setTotal]       = createSignal(0);
  const [headSha,     setHeadSha]     = createSignal<string | null>(null);
  const [loading,     setLoading]     = createSignal(false);
  const [loadingMore, setLoadingMore] = createSignal(false);
  const [loadErr,     setLoadErr]     = createSignal<string | null>(null);
  const [loadedId,    setLoadedId]    = createSignal<string | null>(null);
  // The history never loaded (no rows to show): unlike loadErr, a failed refresh or loadMore does not set it.
  const [initialFailed, setInitialFailed] = createSignal(false);
  const [showAll,     setShowAll]     = createSignal(false);

  let seq = 0;
  let walkId = '';
  let current: LoadRequest | null = null;
  let more: Promise<boolean> | null = null;

  const loaded = () => historyCount(commits());
  const hasMore = () => loaded() < total();

  function clear() {
    seq++;
    current = null;
    walkId = '';
    setCommits([]); setStashes([]); setTotal(0); setHeadSha(null); setLoadedId(null); setLoadErr(null); setInitialFailed(false);
  }

  /**
   * Full load; a repository switch clears the rows first, a refresh keeps them meanwhile.
   * A refresh of the same walk only refreshes the WIP row (the backend answers "unchanged").
   */
  async function reload(req: LoadRequest, opts: { switching: boolean }): Promise<void> {
    const id = ++seq;
    const prev = current;
    const sameView = !opts.switching && !!prev && prev.repoId === req.repoId
      && JSON.stringify(prev.filter) === JSON.stringify(req.filter) && untrack(loaded) > 0
      && (req.count === null ? untrack(showAll) && !untrack(hasMore) : untrack(loaded) >= Math.min(req.count, untrack(total)));
    const knownWalk = sameView ? walkId : null;
    current = req;
    more = null;
    setLoadingMore(false);
    if (opts.switching) { setInitialFailed(false); setLoading(true); setCommits([]); setStashes([]); setTotal(0); setShowAll(false); }
    try {
      const [page, st] = await Promise.all([
        invoke<CommitPage>('cmd_graph_commits', { repoId: req.repoId, filter: req.filter, skip: 0, limit: req.count, knownWalk }),
        req.withStashes
          ? invoke<StashInfo[]>('cmd_list_stashes', { repoId: req.repoId }).catch(() => [] as StashInfo[])
          : Promise.resolve([] as StashInfo[]),
      ]);
      if (page.unchanged && knownWalk === page.walk_id) {
        if (id !== seq) return;
        setCommits(prevRows => [...page.commits, ...prevRows.filter(c => c.sha !== WIP_SHA)]);
        setStashes(st);
        setTotal(page.total);
        setLoadErr(null);
        setInitialFailed(false);
        setLoadedId(req.repoId);
        return;
      }
      let head = findHeadSha(page.commits);
      if (!head && page.commits.length) {
        // Detached HEAD without local changes: the reflog's newest entry is HEAD.
        const reflog = await invoke<ReflogEntry[]>('cmd_get_reflog', { repoId: req.repoId, limit: 1 }).catch(() => [] as ReflogEntry[]);
        head = reflog[0]?.sha ?? null;
      }
      if (id !== seq) return;
      walkId = page.walk_id;
      setCommits(page.commits);
      setStashes(st);
      setTotal(page.total);
      setHeadSha(head);
      setLoadErr(null);
      setInitialFailed(false);
      setLoadedId(req.repoId);
    } catch (e) {
      if (id !== seq) return;
      setLoadErr(errorMessage(e, 'Could not load history'));
      if (opts.switching) setCommits([]);
      setInitialFailed(untrack(commits).length === 0);
    } finally {
      if (id === seq) setLoading(false);
    }
  }

  /**
   * Appends `count` more commits (null: all the rest). When the refs moved since the last
   * load (another walk), reloads everything up to the new size instead of mixing walks.
   * Resolves true when rows were added.
   */
  function loadMore(count: number | null): Promise<boolean> {
    if (more) return more;
    const req = current;
    if (!req || !untrack(hasMore)) return Promise.resolve(false);
    const id = seq;
    const skip = untrack(loaded);
    setLoadingMore(true);
    let p: Promise<boolean> | null = null;
    p = (async () => {
      try {
        const page = await invoke<CommitPage>('cmd_graph_commits', { repoId: req.repoId, filter: req.filter, skip, limit: count });
        if (id !== seq) return false;
        if (page.walk_id !== walkId) {
          await reload({ ...req, count: count === null ? null : skip + count }, { switching: false });
          return true;
        }
        // The first page alone carries the WIP row.
        const added = page.commits.filter(c => c.sha !== WIP_SHA);
        setCommits(prev => [...prev, ...added]);
        setTotal(page.total);
        return added.length > 0;
      } catch (e) {
        if (id === seq) setLoadErr(errorMessage(e, 'Could not load more history'));
        return false;
      } finally {
        if (more === p) { more = null; setLoadingMore(false); }
      }
    })();
    more = p;
    return p;
  }

  /**
   * Loads at least up to walk position `index` (0-based, WIP excluded). A lazy load already
   * running (with its own, smaller count) is awaited, then the rest is requested.
   */
  async function ensureLoaded(index: number): Promise<boolean> {
    for (;;) {
      const before = untrack(loaded);
      const missing = index + 1 - before;
      if (missing <= 0) return true;
      if (!untrack(hasMore)) return false;
      // Some margin so the target is not the faded last row.
      await loadMore(missing + Math.min(PAGE_SIZE, 200));
      if (untrack(loaded) <= before) return untrack(loaded) > index;
    }
  }

  async function loadAll(): Promise<void> {
    setShowAll(true);
    await loadMore(null);
  }

  return {
    commits, stashes, total, headSha, loading, loadingMore, loadErr, initialFailed, loadedId, showAll,
    loaded, hasMore, clear, reload, loadMore, ensureLoaded, loadAll,
  };
}

export type GraphData = ReturnType<typeof createGraphData>;
