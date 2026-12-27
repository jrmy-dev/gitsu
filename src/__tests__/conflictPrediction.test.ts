import { beforeEach, describe, expect, it } from 'vitest';
import {
  conflictDetail, indicatorLabel, loadIgnored, pairKey, parseTargets, predictionNote, rangesLabel, saveIgnored, summarize, withIgnored,
  type ConflictPrediction,
} from '../utils/conflictPrediction';

const pred = (target: string, status: ConflictPrediction['status'], paths: string[] = [], head = 'h1'): ConflictPrediction => ({
  target,
  role: target.includes('/') ? 'upstream' : 'target',
  head_oid: head,
  target_oid: `t-${target}`,
  status,
  conflicts: paths.map(path => ({ path, their_path: null, kind: 'content', ranges: [{ start: 3, end: 4 }] })),
  cached: false,
});

describe('conflict prediction summary', () => {
  it('counts conflicting files over the targets that are not ignored', () => {
    const list = [pred('origin/feature', 'conflicts', ['a.ts']), pred('main', 'conflicts', ['a.ts', 'b.ts']), pred('develop', 'clean')];
    const all = summarize(list, new Set());
    expect(all.conflicting.map(p => p.target)).toEqual(['origin/feature', 'main']);
    expect(all.files).toBe(2);
    expect(indicatorLabel(all)).toBe('2 conflicting files with origin/feature and main');
    const one = summarize(list, new Set([pairKey(list[0])]));
    expect(indicatorLabel(one)).toBe('2 conflicting files with main');
    expect(indicatorLabel(summarize([pred('main', 'clean')], new Set()))).toBe('');
    expect(summarize([pred('main', 'timeout')], new Set()).pending).toBe(true);
  });

  it('forgets an ignored pair once either side has a new commit', () => {
    const before = pred('main', 'conflicts', ['a.ts']);
    const ignored = withIgnored(new Set(), pairKey(before));
    expect(summarize([before], ignored).conflicting).toHaveLength(0);
    const newHead = pred('main', 'conflicts', ['a.ts'], 'h2');
    expect(summarize([newHead], ignored).conflicting).toHaveLength(1);
  });

  it('bounds and persists the ignored pairs', () => {
    let s = new Set<string>();
    for (let i = 0; i < 250; i++) s = withIgnored(s, `k${i}`);
    expect(s.size).toBe(200);
    expect(s.has('k249') && !s.has('k0')).toBe(true);
    saveIgnored(new Set(['x:y']));
    expect(loadIgnored()).toEqual(new Set(['x:y']));
    localStorage.setItem('gitsu.conflictPrediction.ignored', '{bad');
    expect(loadIgnored()).toEqual(new Set());
  });
});

describe('conflict prediction texts', () => {
  beforeEach(() => localStorage.clear());

  it('parses the target setting', () => {
    expect(parseTargets(' main, develop  origin/release ')).toEqual(['main', 'develop', 'origin/release']);
    expect(parseTargets('')).toEqual([]);
  });

  it('describes lines and conflict kinds', () => {
    expect(rangesLabel([{ start: 4, end: 4 }])).toBe('line 4');
    expect(rangesLabel([{ start: 4, end: 6 }, { start: 9, end: 9 }])).toBe('lines 4–6, 9');
    expect(conflictDetail({ path: 'a', their_path: null, kind: 'modify/delete', ranges: [] })).toBe('deleted on the other branch');
    expect(conflictDetail({ path: 'a', their_path: 'b', kind: 'rename', ranges: [] })).toBe('→ b · renamed differently');
  });

  it('writes the dialog notes', () => {
    expect(predictionNote(pred('main', 'clean'), 'merge')).toBe('No conflicts expected.');
    expect(predictionNote(pred('main', 'conflicts', ['a', 'b', 'c', 'd']), 'merge')).toBe('Likely conflicts in 4 files: a, b, c and 1 more');
    expect(predictionNote(pred('main', 'conflicts', ['a']), 'rebase')).toBe('Likely conflicts in 1 file (estimated from the branch tips): a');
    expect(predictionNote(pred('main', 'fast_forward'), 'merge')).toBeNull();
    expect(predictionNote(null, 'merge')).toBeNull();
  });
});

describe('background results', () => {
  it('retries a bounded number of times and ignores failed predictions', async () => {
    const { MAX_RETRIES, shouldRetry } = await import('../utils/conflictPrediction');
    const pending = summarize([pred('main', 'timeout')], new Set());
    expect(shouldRetry(pending, 0)).toBe(true);
    expect(shouldRetry(pending, MAX_RETRIES)).toBe(false);
    const failed = summarize([pred('main', 'error')], new Set());
    expect(failed.pending).toBe(false);
    expect(failed.conflicting).toHaveLength(0);
    expect(predictionNote(pred('main', 'error'), 'merge')).toBeNull();
  });
});
