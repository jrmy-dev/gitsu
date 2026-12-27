import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import { activityTitle, addEntry, entryText, filterActivity, formatDuration, type ActivityEntry } from '../stores/activityStore';
import { formatActivityOutput } from '../components/ActivityPanel';

const entry = (id: number, extra: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id, repo_path: 'C:\\repos\\app', repo_key: 'c:\\repos\\app', kind: 'operation', name: 'stage_file', command: '',
  started: 0, duration_ms: 12, success: true, exit_code: null, output: '', ...extra,
});

describe('activity log', () => {
  const all = [
    entry(5, { kind: 'git', name: 'push', command: 'git push origin main', success: false, exit_code: 1, output: 'rejected' }),
    entry(4, { kind: 'hook', name: 'pre-commit', output: 'lint ok' }),
    entry(3, { repo_path: '/home/me/other/' }),
    entry(2),
  ];
  const base = { repoPath: null, kinds: ['operation', 'git', 'hook'] as const, text: '', failedOnly: false };

  it('filters by repository, kind, text and failures', () => {
    expect(filterActivity(all, { ...base, repoPath: 'C:/Repos/app/' }).map(e => e.id)).toEqual([5, 4, 2]);
    expect(filterActivity(all, { ...base, repoPath: '/home/me/other' }).map(e => e.id)).toEqual([3]);
    expect(filterActivity(all, { ...base, kinds: ['hook'] }).map(e => e.id)).toEqual([4]);
    expect(filterActivity(all, { ...base, text: 'ORIGIN' }).map(e => e.id)).toEqual([5]);
    expect(filterActivity(all, { ...base, failedOnly: true }).map(e => e.id)).toEqual([5]);
  });

  it('keeps the newest entries first, without duplicates, bounded', () => {
    const list = addEntry(addEntry([entry(1)], entry(2)), entry(2));
    expect(list.map(e => e.id)).toEqual([2, 1]);
    expect(addEntry(list, entry(3), 2).map(e => e.id)).toEqual([3, 2]);
  });

  it('titles, durations and copied text', () => {
    expect(activityTitle(entry(1))).toBe('Stage file');
    expect(activityTitle({ kind: 'git', name: 'rebase' })).toBe('git rebase');
    expect(activityTitle({ kind: 'operation', name: 'fetch_path' })).toBe('Fetch');
    expect(formatDuration(850)).toBe('850 ms');
    expect(formatDuration(2500)).toBe('2.5 s');
    expect(formatDuration(125_000)).toBe('2 min 5 s');
    const text = entryText(all[0]);
    expect(text).toContain('git push  failed (exit 1)');
    expect(text).toContain('$ git push origin main');
    expect(text.endsWith('rejected')).toBe(true);
  });
});

describe('activity output', () => {
  it('turns Git record, unit and NUL separators into readable text and drops other control bytes', () => {
    expect(formatActivityOutput('a\x1fb\x1ec\0')).toBe('a · b\nc\n');
    expect(formatActivityOutput('x\x07y\tz')).toBe('xy\tz');
    expect(formatActivityOutput('a\0\nb\n\n\nc')).toBe('a\nb\nc');
  });
});
