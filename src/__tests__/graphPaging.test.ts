import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createRoot } from 'solid-js';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { computeLaneLayout, LaneAllocator, type LayoutInput } from '../components/graph/laneLayout';
import { createGraphData, historyCount, reloadCount, type CommitPage } from '../components/graph/graphData';
import {
  ALL_TAGS, existingRefNames, filterKey, graphFilterOf, pruneMissingRefs, graphPrefsFor, groupPinTarget, groupRefNames, hiddenCount, hiddenEntryFor,
  isHiddenBy, parsePrefs, refDisplayName, refFullName, refTipSha, showAllRefs, updateGraphPrefs, withHidden, withSolo,
  DEFAULT_PREFS,
} from '../components/graph/graphPrefs';
import type { CommitInfo } from '../types';

const mockInvoke = invoke as unknown as ReturnType<typeof vi.fn>;
const row = (sha: string, ...parents: string[]): LayoutInput => ({ sha, parents });

/** Deterministic history in display order: branches forking and merging back. */
function synthetic(n: number, seed = 7): LayoutInput[] {
  let s = seed;
  const rand = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  // Built oldest first, then reversed (children before parents).
  const out: LayoutInput[] = [];
  const tips: string[] = [];
  for (let i = 0; i < n; i++) {
    const sha = `c${i}`;
    if (!tips.length) { out.push(row(sha)); tips.push(sha); continue; }
    const t = Math.floor(rand() * tips.length);
    const parents = [tips[t]];
    if (tips.length > 1 && rand() < 0.15) {
      const o = (t + 1 + Math.floor(rand() * (tips.length - 1))) % tips.length;
      parents.push(tips[o]);
      tips.splice(Math.max(t, o), 1);
      tips.splice(Math.min(t, o), 1);
      tips.push(sha);
    } else if (rand() < 0.2 && tips.length < 12) {
      tips.push(sha);
    } else {
      tips[t] = sha;
    }
    out.push(row(sha, ...parents));
  }
  return out.reverse();
}

describe('lane layout with a pinned branch', () => {
  it('puts the pinned first-parent chain on lane 0 instead of HEAD', () => {
    // HEAD: h2 - h1 - base ; feature (pinned): f2 - f1 - base
    const input = [row('h2', 'h1'), row('f2', 'f1'), row('h1', 'base'), row('f1', 'base'), row('base')];
    const pinned = computeLaneLayout(input, { mainTip: 'f2' });
    expect(pinned.rows.map(r => r.lane)).toEqual([1, 0, 1, 0, 0]);
    const head = computeLaneLayout(input, { mainTip: 'h2' });
    expect(head.rows.map(r => r.lane)).toEqual([0, 1, 0, 1, 0]);
  });

  it('reserves lane 0 above a pinned tip that is not the first row', () => {
    const input = [row('x2', 'x1'), row('x1', 'p1'), row('p2', 'p1'), row('p1')];
    const l = computeLaneLayout(input, { mainTip: 'p2' });
    expect(l.rows[0].lane).toBe(1);
    expect(l.rows[2].lane).toBe(0);
    expect(l.rows[3].lane).toBe(0);
    expect(l.rows[3].joins).toEqual([1]);
  });
});

describe('lane layout across pages', () => {
  it('appending pages never changes the rows already laid out', () => {
    const all = synthetic(1200);
    for (const tip of [all[0].sha, all[40].sha, null]) {
      const full = computeLaneLayout(all, { mainTip: tip });
      for (const k of [100, 333, 700, 1000]) {
        const part = computeLaneLayout(all.slice(0, k), { mainTip: tip });
        expect(part.rows, `prefix ${k}, tip ${tip}`).toEqual(full.rows.slice(0, k));
      }
    }
  });

  it('incremental allocation page by page equals one pass', () => {
    const all = synthetic(1500, 3);
    for (const tip of [all[0].sha, all[25].sha]) {
      const full = computeLaneLayout(all, { mainTip: tip });
      const a = new LaneAllocator(tip);
      for (let k = 0; k < all.length; k += 400) {
        const page = all.slice(0, k + 400);
        expect(a.extends(page)).toBe(true);
        a.append(page.slice(a.shas.length));
      }
      expect(a.layout()).toEqual(full);
    }
    // A tip further down is not known on the first page: lane 0 is not reserved yet.
    const deep = new LaneAllocator(all[900].sha);
    deep.append(all.slice(0, 400));
    expect(deep.tipPending).toBe(true);
    const a = new LaneAllocator(null);
    a.append(all.slice(0, 10));
    expect(a.tipPending).toBe(false);
    expect(a.extends([row('other'), ...all.slice(1, 20)])).toBe(false);
    expect(a.extends(all.slice(0, 5))).toBe(false);
  });

  it('does not reuse a layout whose rows kept their SHAs but changed parents', () => {
    // Dirty tree on main, then `checkout topic`: the WIP row (same SHA) now sits on topic.
    const before = [row('wip', 'm2'), row('m2', 'm1'), row('t1', 'm1'), row('m1')];
    const after = [row('wip', 't1'), row('m2', 'm1'), row('t1', 'm1'), row('m1')];
    const a = new LaneAllocator('wip');
    a.append(before);
    expect(a.extends(before)).toBe(true);
    expect(a.extends(after)).toBe(false);
    const fresh = computeLaneLayout(after, { mainTip: 'wip' });
    expect(fresh.rows[2].lane).toBe(0);
    expect(fresh.rows[1].lane).not.toBe(0);
  });

  it('only the real end of the history leaves lanes dangling', () => {
    const all = synthetic(600);
    expect(computeLaneLayout(all, { mainTip: all[0].sha }).danglingLanes).toEqual([]);
    expect(computeLaneLayout(all.slice(0, 300), { mainTip: all[0].sha }).danglingLanes.length).toBeGreaterThan(0);
  });
});

describe('graph ref visibility prefs', () => {
  it('hides refs exactly or by namespace', () => {
    const hidden = ['refs/heads/topic', 'refs/remotes/origin/', ALL_TAGS];
    expect(isHiddenBy(hidden, 'refs/heads/topic')).toBe(true);
    expect(isHiddenBy(hidden, 'refs/heads/topic2')).toBe(false);
    expect(isHiddenBy(hidden, 'refs/remotes/origin/main')).toBe(true);
    expect(isHiddenBy(hidden, 'refs/remotes/upstream/main')).toBe(false);
    expect(isHiddenBy(hidden, 'refs/tags/v1')).toBe(true);
    expect(hiddenEntryFor(hidden, 'refs/remotes/origin/x')).toBe('refs/remotes/origin/');
  });

  it('hide, show, solo and pin interact', () => {
    let p = withSolo(DEFAULT_PREFS, 'refs/heads/a', true);
    p = { ...p, pinned: 'refs/remotes/origin/a' };
    p = withHidden(p, 'refs/remotes/origin/', true);
    expect(p.hidden).toEqual(['refs/remotes/origin/']);
    expect(p.pinned).toBeNull();                 // hiding the pinned ref unpins it
    expect(p.solo).toEqual(['refs/heads/a']);
    p = withHidden(p, 'refs/heads/a', true);
    expect(p.solo).toEqual([]);                  // hiding a soloed ref ends its solo
    p = withSolo(p, 'refs/heads/a', true);
    expect(p.hidden).toEqual(['refs/remotes/origin/']); // soloing shows it again
    // Showing one branch of a hidden remote shows the remote.
    p = withHidden(p, 'refs/remotes/origin/b', false);
    expect(p.hidden).toEqual([]);
    expect(hiddenCount({ ...p, hideStashes: true })).toBe(2);
    expect(showAllRefs({ ...p, hideStashes: true, pinned: 'refs/heads/a' })).toEqual({ hidden: [], solo: [], hideStashes: false, pinned: 'refs/heads/a', smart: false });
  });

  it('builds the backend filter and a stable reload key', () => {
    expect(graphFilterOf(DEFAULT_PREFS)).toBeNull();
    const a = { ...DEFAULT_PREFS, hidden: ['refs/tags/', 'refs/heads/x'] };
    const b = { ...DEFAULT_PREFS, hidden: ['refs/heads/x', 'refs/tags/'], pinned: 'refs/heads/y' };
    expect(graphFilterOf(a)).toEqual({ hidden: ['refs/tags/', 'refs/heads/x'], solo: [] });
    expect(filterKey(a)).toBe(filterKey(b)); // pin and order do not reload the history
  });

  it('maps pills and labels to full ref names', () => {
    expect(refFullName({ name: 'main', kind: 'branch' })).toBe('refs/heads/main');
    expect(refFullName({ name: 'origin/main', kind: 'remote' })).toBe('refs/remotes/origin/main');
    expect(refFullName({ name: 'v1', kind: 'tag' })).toBe('refs/tags/v1');
    const g = { kind: 'branch' as const, label: 'main', local: 'main', remotes: ['origin/main'], isHead: true };
    expect(groupRefNames(g)).toEqual(['refs/heads/main', 'refs/remotes/origin/main']);
    expect(groupPinTarget(g)).toBe('refs/heads/main');
    expect(groupPinTarget({ kind: 'remote', label: 'up/x', remotes: ['up/x'], isHead: false })).toBe('refs/remotes/up/x');
    expect(groupRefNames({ kind: 'stash', label: 'stash@{0}', remotes: [], isHead: false })).toEqual([]);
    expect(refDisplayName('refs/remotes/origin/')).toBe('Remote origin (all branches)');
    expect(refDisplayName('refs/heads/feature/x')).toBe('feature/x');
    const rows = [
      { sha: 's1', commit: { refs: [{ name: 'main', kind: 'branch' as const, is_head: true }] } },
      { sha: 's2', commit: { refs: [{ name: 'origin/dev', kind: 'remote' as const, is_head: false }] } },
    ];
    expect(refTipSha(rows, 'refs/remotes/origin/dev')).toBe('s2');
    expect(refTipSha(rows, 'refs/heads/dev')).toBeNull();
  });

  it('parses stored prefs defensively and persists per repository folder', () => {
    expect(parsePrefs({ hidden: ['a', 3, 'a', ''], solo: 'x', hideStashes: 'yes', pinned: '' }))
      .toEqual({ hidden: ['a'], solo: [], hideStashes: false, pinned: null, smart: false });
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    updateGraphPrefs('C:\\Repos\\One', p => withHidden(p, ALL_TAGS, true));
    expect(graphPrefsFor('c:/repos/one/').hidden).toEqual([ALL_TAGS]);
    expect(JSON.parse(localStorage.getItem('gitsu_graph_refs') ?? '{}')).toMatchObject({});
    updateGraphPrefs('C:\\Repos\\One', showAllRefs);
    expect(graphPrefsFor('C:\\Repos\\One')).toEqual(DEFAULT_PREFS);
    expect(Object.keys(JSON.parse(localStorage.getItem('gitsu_graph_refs') ?? '{}'))).toEqual([]);
  });
});

describe('pruning prefs of deleted refs', () => {
  const existing = existingRefNames(
    [{ name: 'main', is_local: true }, { name: 'origin/main', is_local: false }],
    [{ name: 'v1' }],
  );

  it('forgets hidden, soloed and pinned refs that no longer exist', () => {
    const p = { hidden: ['refs/heads/gone', 'refs/tags/v1', 'refs/remotes/origin/', 'HEAD', ALL_TAGS], solo: ['refs/heads/deleted', 'refs/heads/main'], hideStashes: false, pinned: 'refs/heads/old', smart: false };
    const { prefs, vanishedSolo } = pruneMissingRefs(p, existing);
    expect(prefs.hidden).toEqual(['refs/tags/v1', 'refs/remotes/origin/', 'HEAD', ALL_TAGS]);
    expect(prefs.solo).toEqual(['refs/heads/main']);
    expect(prefs.pinned).toBeNull();
    expect(vanishedSolo).toEqual(['refs/heads/deleted']);
  });

  it('returns the same prefs when every ref still exists', () => {
    const p = { hidden: ['refs/remotes/origin/main'], solo: [], hideStashes: true, pinned: 'refs/heads/main', smart: false };
    expect(pruneMissingRefs(p, existing).prefs).toBe(p);
  });
});

describe('graph history paging', () => {
  const commit = (sha: string, parents: string[] = []): CommitInfo =>
    ({ sha, parents, author: 'A', author_email: 'a@x', date: 0, message: sha, message_short: sha, refs: [] });
  const history = Array.from({ length: 10 }, (_, i) => commit(`c${i}`, i < 9 ? [`c${i + 1}`] : []));

  beforeEach(() => mockInvoke.mockReset());

  it('counts and reload sizes', () => {
    expect(historyCount([commit('WIP'), commit('a')])).toBe(1);
    expect(historyCount([])).toBe(0);
    expect(reloadCount(2000, 500, false)).toBe(2000);
    expect(reloadCount(2000, 4500, false)).toBe(4500);
    expect(reloadCount(2000, 4500, true)).toBeNull();
  });

  it('appends pages of one walk and reloads when the walk changed', async () => {
    let walk = 'w1';
    const calls: Array<{ skip: number; limit: number | null }> = [];
    mockInvoke.mockImplementation((cmd: string, args: { skip: number; limit: number | null }) => {
      if (cmd !== 'cmd_graph_commits') return Promise.resolve([]);
      calls.push({ skip: args.skip, limit: args.limit });
      const end = args.limit === null ? history.length : Math.min(history.length, args.skip + args.limit);
      const page: CommitPage = { commits: history.slice(args.skip, end), total: history.length, walk_id: walk };
      return Promise.resolve(page);
    });
    await createRoot(async (dispose) => {
      const d = createGraphData();
      await d.reload({ repoId: 'r', filter: null, count: 4, withStashes: false }, { switching: true });
      expect(d.commits().map(c => c.sha)).toEqual(['c0', 'c1', 'c2', 'c3']);
      expect(d.hasMore()).toBe(true);
      expect(d.headSha()).toBeNull();

      await d.loadMore(3);
      expect(d.commits().map(c => c.sha)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6']);
      expect(calls.at(-1)).toEqual({ skip: 4, limit: 3 });

      // Refs moved: the next page belongs to another walk, so everything is reloaded.
      walk = 'w2';
      await d.loadMore(2);
      expect(calls.at(-1)).toEqual({ skip: 0, limit: 9 });
      expect(d.loaded()).toBe(9);

      await d.ensureLoaded(9);
      expect(d.loaded()).toBe(10);
      expect(d.hasMore()).toBe(false);
      expect(await d.loadMore(5)).toBe(false);
      dispose();
    });
  });

  it('keeps the loaded rows when a refresh finds the same walk', async () => {
    const calls: Array<{ skip: number; knownWalk: string | null }> = [];
    let wip = false;
    mockInvoke.mockImplementation((cmd: string, args: { skip: number; limit: number | null; knownWalk: string | null }) => {
      if (cmd !== 'cmd_graph_commits') return Promise.resolve([]);
      calls.push({ skip: args.skip, knownWalk: args.knownWalk });
      const head = wip ? [commit('WIP', ['c0'])] : [];
      if (args.knownWalk === 'w') return Promise.resolve({ commits: head, total: 10, walk_id: 'w', unchanged: true } as CommitPage);
      const end = args.limit === null ? history.length : Math.min(history.length, args.skip + args.limit);
      return Promise.resolve({ commits: [...head, ...history.slice(args.skip, end)], total: 10, walk_id: 'w' } as CommitPage);
    });
    await createRoot(async (dispose) => {
      const d = createGraphData();
      const req = { repoId: 'r', filter: null, count: 3, withStashes: false };
      await d.reload(req, { switching: true });
      expect(calls.at(-1)).toEqual({ skip: 0, knownWalk: null });
      await d.loadMore(4);
      expect(d.loaded()).toBe(7);

      wip = true;
      await d.reload({ ...req, count: 7 }, { switching: false });
      expect(calls.at(-1)).toEqual({ skip: 0, knownWalk: 'w' });
      expect(d.commits().map(c => c.sha)).toEqual(['WIP', 'c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6']);
      expect(d.headSha()).toBeNull();

      wip = false;
      await d.reload({ ...req, count: 7 }, { switching: false });
      expect(d.commits().map(c => c.sha)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6']);

      // Another filter is another view: everything is loaded again.
      await d.reload({ ...req, count: 7, filter: { hidden: ['refs/tags/'], solo: [] } }, { switching: false });
      expect(calls.at(-1)).toEqual({ skip: 0, knownWalk: null });
      dispose();
    });
  });

  it('ensureLoaded waits for a running lazy load, then loads the rest', async () => {
    let releaseLazy: () => void = () => {};
    mockInvoke.mockImplementation((cmd: string, args: { skip: number; limit: number | null }) => {
      if (cmd !== 'cmd_graph_commits') return Promise.resolve([]);
      const end = args.limit === null ? history.length : Math.min(history.length, args.skip + args.limit);
      const page = { commits: history.slice(args.skip, end), total: history.length, walk_id: 'w' } as CommitPage;
      // The lazy page (skip 2, 1 row) is slow.
      if (args.skip === 2 && args.limit === 1) return new Promise<CommitPage>(r => { releaseLazy = () => r(page); });
      return Promise.resolve(page);
    });
    await createRoot(async (dispose) => {
      const d = createGraphData();
      await d.reload({ repoId: 'r', filter: null, count: 2, withStashes: false }, { switching: true });
      const lazy = d.loadMore(1);
      const target = d.ensureLoaded(8);
      releaseLazy();
      await lazy;
      expect(await target).toBe(true);
      expect(d.loaded()).toBeGreaterThan(8);
      expect(await d.ensureLoaded(42)).toBe(false);
      dispose();
    });
  });

  it('drops a page that arrives after a newer reload', async () => {
    let release: (v: CommitPage) => void = () => {};
    mockInvoke.mockImplementation((cmd: string, args: { skip: number }) => {
      if (cmd !== 'cmd_graph_commits') return Promise.resolve([]);
      if (args.skip > 0) return new Promise<CommitPage>(r => { release = r; });
      return Promise.resolve({ commits: history.slice(0, 2), total: 10, walk_id: 'w' } as CommitPage);
    });
    await createRoot(async (dispose) => {
      const d = createGraphData();
      await d.reload({ repoId: 'r', filter: null, count: 2, withStashes: false }, { switching: true });
      const pending = d.loadMore(2);
      await d.reload({ repoId: 'r2', filter: null, count: 2, withStashes: false }, { switching: true });
      release({ commits: history.slice(2, 4), total: 10, walk_id: 'w' });
      expect(await pending).toBe(false);
      expect(d.loaded()).toBe(2);
      expect(d.loadingMore()).toBe(false);
      dispose();
    });
  });
});
