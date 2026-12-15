import { describe, it, expect } from 'vitest';
import { computeLaneLayout, type LayoutInput, type GraphLayout } from '../components/graph/laneLayout';
import {
  buildGraphRows, filterByScope, groupRefs, searchMatches, stepMatch, findHeadSha, WIP_SHA,
} from '../components/graph/graphModel';
import type { CommitInfo, StashInfo } from '../types';

const row = (sha: string, ...parents: string[]): LayoutInput => ({ sha, parents });

/**
 * Re-derives which lane carries which pending parent at every row boundary and
 * checks the layout against it: rows connect without gaps, every line arriving
 * at a node targets that node, no line passes through a node, and only lines
 * towards parents outside the window stay open below the last row.
 */
function validate(input: LayoutInput[], layout: GraphLayout) {
  const present = new Set(input.map(r => r.sha));
  let carry = new Map<number, string>();
  layout.rows.forEach((r, i) => {
    const { sha, parents } = input[i];
    const topLanes = [...r.through, ...r.joins, ...(r.top ? [r.lane] : [])].sort((a, b) => a - b);
    expect([...carry.keys()].sort((a, b) => a - b), `top of row ${i} (${sha})`).toEqual(topLanes);
    for (const l of r.joins) expect(carry.get(l), `join lane ${l} at ${sha}`).toBe(sha);
    if (r.top) expect(carry.get(r.lane)).toBe(sha);
    for (const l of r.through) expect(carry.get(l), `through lane ${l} at ${sha}`).not.toBe(sha);
    expect(r.through).not.toContain(r.lane);
    expect(r.joins).not.toContain(r.lane);

    const next = new Map<number, string>();
    for (const l of r.through) next.set(l, carry.get(l)!);
    const p0 = parents[0];
    expect(r.bottom).toBe(p0 !== undefined);
    if (p0 !== undefined) {
      expect(next.has(r.lane)).toBe(false);
      next.set(r.lane, p0);
    }
    const unusedForks = r.forks.filter(l => !next.has(l));
    parents.slice(1).forEach((p, k) => {
      if (parents.indexOf(p) !== k + 1) return;
      const carrier = [...next.entries()].find(([, s]) => s === p)?.[0];
      if (carrier !== undefined) {
        if (carrier !== r.lane) expect(r.forks, `fork to existing lane for ${p}`).toContain(carrier);
        return;
      }
      const l = unusedForks.shift();
      expect(l, `new fork lane for ${p}`).toBeDefined();
      next.set(l!, p);
    });
    expect(unusedForks).toEqual([]);
    for (const l of r.forks) expect(l).not.toBe(r.lane);
    carry = next;
  });
  expect([...carry.keys()].sort((a, b) => a - b), 'dangling lanes').toEqual(layout.danglingLanes);
  for (const sha of carry.values()) expect(present.has(sha), `dangling line to loaded commit ${sha}`).toBe(false);
  const maxLane = Math.max(-1, ...layout.rows.flatMap(r => [r.lane, ...r.through, ...r.forks, ...r.joins]));
  expect(layout.laneCount).toBe(maxLane + 1);
}

function layoutOf(input: LayoutInput[], mainTip?: string) {
  const l = computeLaneLayout(input, { mainTip });
  validate(input, l);
  return l;
}

describe('computeLaneLayout', () => {
  it('handles an empty repository', () => {
    const l = computeLaneLayout([]);
    expect(l.rows).toEqual([]);
    expect(l.laneCount).toBe(0);
    expect(l.danglingLanes).toEqual([]);
  });

  it('keeps linear history on lane 0', () => {
    const input = [row('e', 'd'), row('d', 'c'), row('c', 'b'), row('b', 'a'), row('a')];
    const l = layoutOf(input, 'e');
    expect(l.rows.map(r => r.lane)).toEqual([0, 0, 0, 0, 0]);
    expect(l.rows[0].top).toBe(false);
    expect(l.rows[4].bottom).toBe(false);
    expect(l.laneCount).toBe(1);
  });

  it('draws a branch and its merge', () => {
    const input = [row('m', 'a', 'b'), row('b', 'base'), row('a', 'base'), row('base')];
    const l = layoutOf(input, 'm');
    expect(l.rows[0]).toMatchObject({ lane: 0, forks: [1] });
    expect(l.rows[1]).toMatchObject({ lane: 1, top: true, through: [0] });
    expect(l.rows[2]).toMatchObject({ lane: 0, through: [1] });
    expect(l.rows[3]).toMatchObject({ lane: 0, top: true, joins: [1] });
  });

  it('handles octopus merges', () => {
    const input = [row('m', 'a', 'b', 'c'), row('c', 'r'), row('b', 'r'), row('a', 'r'), row('r')];
    const l = layoutOf(input, 'm');
    expect(l.rows[0].forks).toEqual([1, 2]);
    expect(l.rows[4].joins.sort()).toEqual([1, 2]);
    expect(l.laneCount).toBe(3);
  });

  it('handles criss-cross merges', () => {
    const input = [
      row('x2', 'b', 'a'), row('x1', 'a', 'b'),
      row('b', 'r'), row('a', 'r'), row('r'),
    ];
    layoutOf(input, 'x1');
    layoutOf(input, 'x2');
    layoutOf(input);
  });

  it('keeps HEAD on lane 0 when a branch tip is newer than HEAD', () => {
    const input = [row('f2', 'f1'), row('f1', 'h'), row('h', 'p'), row('p')];
    const l = layoutOf(input, 'h');
    expect(l.rows[0].lane).toBe(1);
    expect(l.rows[0].through).toEqual([]);           // nothing drawn above HEAD on lane 0
    expect(l.rows[2]).toMatchObject({ lane: 0, top: false, joins: [1] });
  });

  it('places the WIP row on lane 0 above HEAD', () => {
    const input = [row(WIP_SHA, 'h'), row('h', 'p'), row('p')];
    const l = layoutOf(input, WIP_SHA);
    expect(l.rows.map(r => r.lane)).toEqual([0, 0, 0]);
    expect(l.rows[1].top).toBe(true);
  });

  it('attaches stashes to their parent commit', () => {
    const commits = [ci('h', ['p'], [{ name: 'main', kind: 'branch', is_head: true }]), ci('p', [])];
    const stashes: StashInfo[] = [{ index: 0, message: 'On main: wip', sha: 's0', parent_sha: 'p' }];
    const rows = buildGraphRows(commits, stashes);
    expect(rows.map(r => r.sha)).toEqual(['h', 's0', 'p']);
    expect(rows[1].kind).toBe('stash');
    const l = layoutOf(rows, 'h');
    expect(l.rows[1].lane).toBe(1);
    expect(l.rows[2]).toMatchObject({ lane: 0, joins: [1] });
  });

  it('keeps lanes to parents outside the loaded window open to the bottom', () => {
    const input = [row('m', 'a', 'gone2'), row('t', 'gone3'), row('a', 'gone1'), row('u')];
    const l = layoutOf(input, 'm');
    expect(l.rows[0].forks).toEqual([1]);
    expect(l.rows[2]).toMatchObject({ lane: 0, bottom: true });
    // 'u' must not reuse a lane that still leads to a missing parent
    expect(l.rows[3].lane).toBe(3);
    expect(l.danglingLanes).toEqual([0, 1, 2]);
  });

  it('reuses freed lanes', () => {
    const input = [
      row('m2', 'c', 'y'), row('y', 'c'),
      row('c', 'm1'),
      row('m1', 'a', 'x'), row('x', 'a'),
      row('a'),
    ];
    const l = layoutOf(input, 'm2');
    expect(l.rows[1].lane).toBe(1);
    expect(l.rows[4].lane).toBe(1);
    expect(l.laneCount).toBe(2);
  });

  it('only uses lane 0 for the main chain while it is pending', () => {
    const input = [row('t', 'x'), row('x', 'r'), row('h', 'r'), row('r')];
    const l = layoutOf(input, 'h');
    expect(l.rows[0].lane).toBe(1);
    expect(l.rows[1].lane).toBe(1);
    expect(l.rows[2].lane).toBe(0);
  });

  it('lays out 10k commits quickly', () => {
    const input = syntheticHistory(10_000);
    computeLaneLayout(input, { mainTip: input[0].sha }); // warm-up JIT
    // Best of several runs: a single timing is noise on a busy CI runner.
    // The bound guards against accidental quadratic behaviour (seconds), not
    // the ~20 ms typical on a dev machine.
    let best = Infinity;
    let l = computeLaneLayout(input, { mainTip: input[0].sha });
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      l = computeLaneLayout(input, { mainTip: input[0].sha });
      best = Math.min(best, performance.now() - t0);
    }
    expect(l.rows.length).toBe(input.length);
    expect(best).toBeLessThan(250);
    validate(input, l);
    // validate() runs ~100k expect() calls; that, not the layout, needs the extra time.
  }, 60_000);
});

/** Main line with overlapping feature branches merged back, newest first. */
function syntheticHistory(n: number): LayoutInput[] {
  const rows: LayoutInput[] = [];
  let main = 0;
  let feat = 0;
  // Build oldest-first, then reverse.
  const oldestFirst: LayoutInput[] = [{ sha: 'm0', parents: [] }];
  const openBranches: Array<{ name: string; tip: string; age: number }> = [];
  let mainTip = 'm0';
  while (oldestFirst.length < n) {
    const r = (oldestFirst.length * 2654435761) % 97;
    if (r < 12 && openBranches.length < 8) {
      const name = `f${feat++}`;
      openBranches.push({ name, tip: mainTip, age: 0 });
    } else if (r < 40 && openBranches.length) {
      const b = openBranches[r % openBranches.length];
      const sha = `${b.name}-${b.age++}`;
      oldestFirst.push({ sha, parents: [b.tip] });
      b.tip = sha;
    } else if (r < 52 && openBranches.length) {
      const idx = r % openBranches.length;
      const b = openBranches[idx];
      const sha = `m${++main}`;
      oldestFirst.push({ sha, parents: [mainTip, b.tip] });
      mainTip = sha;
      openBranches.splice(idx, 1);
    } else {
      const sha = `m${++main}`;
      oldestFirst.push({ sha, parents: [mainTip] });
      mainTip = sha;
    }
  }
  for (let i = oldestFirst.length - 1; i >= 0; i--) rows.push(oldestFirst[i]);
  // Make sure the head of the list is the main tip.
  const idx = rows.findIndex(r => r.sha === mainTip);
  if (idx > 0) rows.unshift(...rows.splice(idx, 1));
  return rows;
}

function ci(sha: string, parents: string[], refs: CommitInfo['refs'] = [], extra: Partial<CommitInfo> = {}): CommitInfo {
  return {
    sha, parents, refs,
    author: 'Ada Lovelace', author_email: 'ada@example.com', date: 0,
    message: `msg ${sha}`, message_short: `msg ${sha}`,
    ...extra,
  };
}

describe('graphModel', () => {
  const commits = [
    ci('o2', ['o1'], [{ name: 'origin/feature', kind: 'remote', is_head: false }]),
    ci('o1', ['h']),
    ci('h', ['l1'], [
      { name: 'main', kind: 'branch', is_head: true },
      { name: 'origin/main', kind: 'remote', is_head: false },
      { name: 'origin/HEAD', kind: 'remote', is_head: false },
    ]),
    ci('t', ['l1'], [{ name: 'local-only', kind: 'branch', is_head: false }]),
    ci('l1', ['root'], [{ name: 'v1.0', kind: 'tag', is_head: false }]),
    ci('root', []),
  ];
  const rows = buildGraphRows(commits, []);

  it('finds HEAD from refs, WIP or fallback', () => {
    expect(findHeadSha(commits)).toBe('h');
    expect(findHeadSha([ci(WIP_SHA, ['x']), ci('x', [])])).toBe('x');
    expect(findHeadSha([ci('x', [])], 'x')).toBe('x');
    expect(findHeadSha([])).toBe(null);
  });

  it('filters by scope', () => {
    expect(filterByScope(rows, 'all', 'h').length).toBe(6);
    expect(filterByScope(rows, 'local', 'h').map(r => r.sha)).toEqual(['h', 't', 'l1', 'root']);
    expect(filterByScope(rows, 'current', 'h').map(r => r.sha)).toEqual(['h', 'l1', 'root']);
  });

  it('merges local and remote refs on the same commit into one pill', () => {
    const groups = groupRefs(commits[2].refs);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ kind: 'branch', label: 'main', local: 'main', remotes: ['origin/main'], isHead: true });
    const remoteOnly = groupRefs(commits[0].refs);
    expect(remoteOnly[0]).toMatchObject({ kind: 'remote', label: 'origin/feature', remotes: ['origin/feature'] });
  });

  it('matches message, author, sha prefix and ref names', () => {
    expect(searchMatches(rows, '')).toBe(null);
    expect(searchMatches(rows, 'msg t')).toEqual([3]);
    expect(searchMatches(rows, 'v1.0')).toEqual([4]);
    expect(searchMatches(rows, 'roo')).toEqual([5]);
    expect(searchMatches(rows, 'ada')?.length).toBe(6);
    expect(searchMatches(rows, 'origin/feat')).toEqual([0]);
  });

  it('steps between matches with wrap-around', () => {
    expect(stepMatch([2, 5, 9], 2, 1)).toBe(5);
    expect(stepMatch([2, 5, 9], 9, 1)).toBe(2);
    expect(stepMatch([2, 5, 9], 2, -1)).toBe(9);
    expect(stepMatch([2, 5, 9], -1, 1)).toBe(2);
    expect(stepMatch([], 0, 1)).toBe(null);
  });
});
