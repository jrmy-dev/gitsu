import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot, createSignal } from 'solid-js';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { createGraphData } from '../components/graph/graphData';
import { snapshotSummary, changeSummary } from '../components/graph/graphModel';
import { setUnreadableRepoId, trackUnreadableRepo, unreadableRepoId } from '../stores/repoStore';
import type { CommitInfo } from '../types';

const mockInvoke = invoke as unknown as ReturnType<typeof vi.fn>;
const commit = (sha: string): CommitInfo =>
  ({ sha, parents: [], author: 'A', author_email: 'a@x', date: 0, message: sha, message_short: sha, refs: [] });
const page = (n: number, total = n) => ({ commits: Array.from({ length: n }, (_, i) => commit(`c${i}`)), total, walk_id: 'w' });
const req = (repoId: string) => ({ repoId, filter: null, count: 1, withStashes: false });

afterEach(() => { mockInvoke.mockReset(); setUnreadableRepoId(null); });

describe('unreadable repository signal', () => {
  it('is set by a failed initial load and cleared by a successful retry', async () => {
    await createRoot(async (dispose) => {
      const data = createGraphData();
      trackUnreadableRepo(() => 'r1', data.initialFailed);
      mockInvoke.mockRejectedValueOnce('boom');
      await data.reload(req('r1'), { switching: true });
      expect(unreadableRepoId()).toBe('r1');
      mockInvoke.mockResolvedValue(page(1));
      await data.reload(req('r1'), { switching: true });
      expect(unreadableRepoId()).toBeNull();
      dispose();
    });
  });

  it('is not set by failed refreshes or failed loadMore while history is shown', async () => {
    await createRoot(async (dispose) => {
      const data = createGraphData();
      trackUnreadableRepo(() => 'r1', data.initialFailed);
      mockInvoke.mockResolvedValue(page(1, 5));
      await data.reload(req('r1'), { switching: true });
      mockInvoke.mockRejectedValue('offline');
      await data.loadMore(10);
      expect(data.loadErr()).not.toBeNull();
      await data.reload(req('r1'), { switching: false });
      expect(unreadableRepoId()).toBeNull();
      dispose();
    });
  });

  it('follows the repository switch and is cleared on unmount only when still its own', async () => {
    await createRoot(async (dispose) => {
      const [id, setId] = createSignal<string | null>('r1');
      const [failed, setFailed] = createSignal(true);
      trackUnreadableRepo(id, failed);
      await Promise.resolve();
      expect(unreadableRepoId()).toBe('r1');
      setFailed(false);
      expect(unreadableRepoId()).toBeNull();
      setFailed(true);
      setId('r2');
      expect(unreadableRepoId()).toBe('r2');
      dispose();
      expect(unreadableRepoId()).toBeNull();
    });
    await createRoot(async (dispose) => {
      trackUnreadableRepo(() => 'a', () => true);
      await Promise.resolve();
      setUnreadableRepoId('b');
      dispose();
      expect(unreadableRepoId()).toBe('b');
    });
  });
});

describe('working-tree wording', () => {
  const e = (status: string) => ({ status: status as never });
  it('counts untracked apart from modified, with conflicts listed separately', () => {
    expect(snapshotSummary({ staged: [{}], unstaged: [e('Modified'), e('Untracked'), e('Untracked')], conflicted: [{}] }))
      .toBe('1 staged · 1 modified · 2 untracked · 1 conflicted');
    expect(snapshotSummary({ staged: [], unstaged: [e('Untracked')], conflicted: [] })).toBe('1 untracked');
    expect(snapshotSummary({ staged: [], unstaged: [], conflicted: [] })).toBe('');
  });
  it('matches the status bar wording and skips zero counts', () => {
    expect(changeSummary({ staged: 1, unstaged: 2, untracked: 1 })).toBe('1 staged · 2 modified · 1 untracked');
    expect(changeSummary({ staged: 0, unstaged: 0, untracked: undefined })).toBe('');
  });
});
