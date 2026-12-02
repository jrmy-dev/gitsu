import { describe, it, expect } from 'vitest';
import { launchCounts, launchCountsLabel, snoozeUntil, wipLabel, wipRepos } from '../utils/launchpadExtras';
import { launchKey, type AccountItem } from '../utils/hosting';

const item = (over: Partial<AccountItem>): AccountItem => ({
  kind: 'pr', repo: 'o/r', number: 1, title: 't', url: '', author: 'a', updated_at: 0, draft: false,
  groups: [], checks: null, review: null, labels: [], head_branch: null, provider: 'github', host: null, ...over,
});

describe('snoozeUntil', () => {
  it('adds fixed durations', () => {
    expect(snoozeUntil('1h', 1000)).toBe(4600);
    expect(snoozeUntil('4h', 1000)).toBe(15400);
    expect(snoozeUntil('1w', 0)).toBe(604800);
  });
  it('tomorrow is 08:00 local on the next day', () => {
    const now = new Date(2026, 5, 10, 15, 30).getTime() / 1000;
    const d = new Date(snoozeUntil('tomorrow', now) * 1000);
    expect([d.getDate(), d.getHours(), d.getMinutes()]).toEqual([11, 8, 0]);
  });
});

describe('wipRepos', () => {
  const sums: Record<string, any> = {
    '/a': { available: true, dirty: true, changes: 2, ahead: 0, behind: 0, branch: 'main' },
    '/b': { available: true, dirty: false, changes: 0, ahead: 3, behind: 1, branch: 'dev' },
    '/c': { available: true, dirty: false, changes: 0, ahead: 0, behind: 5, branch: 'main' },
    '/d': { available: false, dirty: true, changes: 9, ahead: 0, behind: 0, branch: '' },
  };
  it('keeps repos with changes or unpushed commits, once each, most work first', () => {
    const rows = wipRepos(['/a', '/b', '/c', '/d', '/b/', '/e'], p => sums[p.replace(/\/$/, '')]);
    expect(rows.map(r => r.name)).toEqual(['b', 'a']);
    expect(wipLabel(rows[0])).toBe('3 unpushed commits');
    expect(wipLabel(rows[1])).toBe('2 uncommitted changes');
  });
});

describe('launchCounts', () => {
  const a = item({ number: 1, groups: ['review'] });
  const b = item({ number: 2, groups: ['review', 'assigned'] });
  const c = item({ number: 3, kind: 'issue', groups: ['assigned'] });
  it('counts review and assigned, ignoring snoozed items', () => {
    expect(launchCounts([a, b, c], { pinned: [], snoozed: {} }, 100)).toEqual({ review: 2, assigned: 2 });
    expect(launchCounts([a, b, c], { pinned: [], snoozed: { [launchKey(b)]: 200 } }, 100)).toEqual({ review: 1, assigned: 1 });
    expect(launchCounts([a, b, c], { pinned: [launchKey(b)], snoozed: { [launchKey(b)]: 200 } }, 100)).toEqual({ review: 2, assigned: 2 });
  });
  it('builds the status label', () => {
    expect(launchCountsLabel({ review: 2, assigned: 0 })).toBe('2 to review');
    expect(launchCountsLabel({ review: 0, assigned: 0 })).toBe('');
    expect(launchCountsLabel({ review: 1, assigned: 4 })).toBe('1 to review · 4 assigned');
  });
});
