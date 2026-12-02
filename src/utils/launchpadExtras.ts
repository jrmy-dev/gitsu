import { launchKey, type AccountItem, type LaunchState } from './hosting';
import type { RepoSummary } from './repoManagement';

export type SnoozePreset = '1h' | '4h' | 'tomorrow' | '1w';

export const SNOOZE_PRESETS: { id: SnoozePreset; label: string }[] = [
  { id: '1h', label: '1 hour' },
  { id: '4h', label: '4 hours' },
  { id: 'tomorrow', label: 'Until tomorrow' },
  { id: '1w', label: '1 week' },
];

/** Unix seconds until which an item stays hidden. "Tomorrow" is 08:00 local time the next day. */
export function snoozeUntil(preset: SnoozePreset, nowSecs: number): number {
  switch (preset) {
    case '1h': return nowSecs + 3600;
    case '4h': return nowSecs + 4 * 3600;
    case '1w': return nowSecs + 7 * 86400;
    case 'tomorrow': {
      const d = new Date(nowSecs * 1000);
      d.setDate(d.getDate() + 1);
      d.setHours(8, 0, 0, 0);
      return d.getTime() / 1000;
    }
  }
}

export interface WipRepo {
  path: string;
  name: string;
  branch: string;
  changes: number;
  ahead: number;
  behind: number;
}

const folderName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path;

/** Repositories with uncommitted changes or unpushed commits, most to do first. */
export function wipRepos(paths: string[], summaryOf: (path: string) => RepoSummary | undefined): WipRepo[] {
  const seen = new Set<string>();
  const out: WipRepo[] = [];
  for (const path of paths) {
    const key = path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const s = summaryOf(path);
    if (!s || !s.available || (!s.dirty && s.ahead === 0)) continue;
    out.push({ path, name: folderName(path), branch: s.branch, changes: s.changes, ahead: s.ahead, behind: s.behind });
  }
  return out.sort((a, b) => (b.changes + b.ahead) - (a.changes + a.ahead) || a.name.localeCompare(b.name));
}

export function wipLabel(r: WipRepo): string {
  const parts: string[] = [];
  if (r.changes > 0) parts.push(`${r.changes} uncommitted change${r.changes === 1 ? '' : 's'}`);
  if (r.ahead > 0) parts.push(`${r.ahead} unpushed commit${r.ahead === 1 ? '' : 's'}`);
  return parts.join(', ');
}

export interface LaunchCounts { review: number; assigned: number }

/** Items waiting on the user, snoozed ones left out (pinned items are always counted). */
export function launchCounts(items: AccountItem[], state: LaunchState, now: number): LaunchCounts {
  const visible = items.filter(i => {
    const key = launchKey(i);
    return state.pinned.includes(key) || (state.snoozed[key] ?? 0) <= now;
  });
  return {
    review: visible.filter(i => i.kind === 'pr' && i.groups.includes('review')).length,
    assigned: visible.filter(i => i.groups.includes('assigned')).length,
  };
}

export function launchCountsLabel(c: LaunchCounts): string {
  const parts: string[] = [];
  if (c.review > 0) parts.push(`${c.review} to review`);
  if (c.assigned > 0) parts.push(`${c.assigned} assigned`);
  return parts.join(' · ');
}
