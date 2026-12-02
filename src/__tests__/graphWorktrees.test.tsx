import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'solid-js/web';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { invoke } from '@tauri-apps/api/core';
import { computeLaneLayout } from '../components/graph/laneLayout';
import {
  buildGraphRows, isWorktreeWipSha, changeSummary, worktreeLabel, worktreeSummary, WIP_SHA, type WorktreeWip,
} from '../components/graph/graphModel';
import { asCommitSha } from '../components/graph/graphStore';
import { compareTarget, oldestFirst } from '../components/graph/selection';
import { WorktreeWipPanel } from '../components/graph/WorktreeWipPanel';
import type { CommitInfo } from '../types';

const mockInvoke = invoke as unknown as ReturnType<typeof vi.fn>;
const commit = (sha: string, parents: string[] = []): CommitInfo =>
  ({ sha, parents, author: 'A', author_email: 'a@x', date: 0, message: sha, message_short: sha, refs: [] });
const wip = (path: string, head: string, extra: Partial<WorktreeWip> = {}): WorktreeWip =>
  ({ path, branch: 'feature', head_sha: head, staged: 1, unstaged: 2, untracked: 0, conflicted: 0, ...extra });

describe('worktree WIP rows', () => {
  it('sit right above their HEAD commit, or at the top when it is not loaded', () => {
    const commits = [commit(WIP_SHA, ['c1']), commit('c1', ['c2']), commit('c2', ['c3']), commit('c3')];
    const rows = buildGraphRows(commits, [], [wip('C:/w/feat', 'c2'), wip('/w/old', 'zz', { branch: '' })]);
    expect(rows.map(r => r.sha)).toEqual([WIP_SHA, 'WT:/w/old', 'c1', 'WT:C:/w/feat', 'c2', 'c3']);
    const wt = rows[3];
    expect(wt.kind).toBe('worktree');
    expect(wt.parents).toEqual(['c2']);
    expect(wt.worktree?.path).toBe('C:/w/feat');
    // The lane of the WIP row is one row long, into its HEAD commit.
    const layout = computeLaneLayout(rows, { mainTip: WIP_SHA });
    expect(layout.rows[3].lane).not.toBe(0);
    expect(layout.rows[4].joins).toContain(layout.rows[3].lane);
  });

  it('drop the link to a parent outside the walk once the whole history is loaded', () => {
    const commits = [commit('c1', ['c2']), commit('c2')];
    const stash = { index: 0, message: 'On topic: s', sha: 's0', parent_sha: 'gone' };
    const partial = buildGraphRows(commits, [stash], [wip('/w/x', 'zz')], false);
    expect(partial.filter(r => r.kind !== 'commit').every(r => r.parents.length === 1)).toBe(true);
    const full = buildGraphRows(commits, [stash], [wip('/w/x', 'zz')], true);
    expect(full.map(r => r.sha)).toEqual(['WT:/w/x', 's0', 'c1', 'c2']);
    expect(full.filter(r => r.kind !== 'commit').every(r => r.parents.length === 0)).toBe(true);
    const layout = computeLaneLayout(full, { mainTip: 'c1' });
    expect(layout.danglingLanes).toEqual([]);
    expect(layout.laneCount).toBeLessThanOrEqual(2);
  });

  it('labels, summary and ids', () => {
    expect(worktreeLabel(wip('C:\\repos\\gitsu-laneb\\', 'x'))).toBe('gitsu-laneb (feature)');
    expect(worktreeLabel(wip('/r/wt', 'x', { branch: '' }))).toBe('wt (detached)');
    expect(changeSummary({ staged: 1, unstaged: 2 })).toBe('1 staged · 2 modified');
    expect(changeSummary({})).toBe('');
    expect(worktreeSummary(wip('/r', 'x', { untracked: 3, conflicted: 1 }))).toBe('1 staged · 2 modified · 3 untracked · 1 conflicted');
    expect(isWorktreeWipSha('WT:/r')).toBe(true);
    expect(asCommitSha('WT:/r')).toBeNull();
    expect(compareTarget(['WT:/r', 'c1'], ['WT:/r', 'c1'])).toBeNull();
    expect(oldestFirst(['WT:/r', 'c1'], ['WT:/r', 'c1'])).toEqual(['c1']);
  });
});

describe('worktree WIP panel', () => {
  let host: HTMLDivElement;
  let dispose: (() => void) | undefined;
  beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); mockInvoke.mockReset(); });
  afterEach(() => { dispose?.(); host.remove(); });

  it('opens the worktree as a tab', async () => {
    mockInvoke.mockImplementation((cmd: string, args: { path: string }) =>
      cmd === 'cmd_register_repo'
        ? Promise.resolve({ id: 'w1', path: args.path, name: 'feat', branch: 'feature', is_dirty: true, staged_count: 1, unstaged_count: 2, ahead: 0, behind: 0, last_fetch: null, opened_at: 0, last_accessed_at: 0 })
        : Promise.resolve(null));
    dispose = render(() => <WorktreeWipPanel wip={wip('C:/w/feat', 'c2')} />, host);
    expect(host.textContent).toContain('feat (feature)');
    expect(host.textContent).toContain('1 staged · 2 modified');
    [...host.querySelectorAll('button')].find(b => b.textContent === 'Open worktree')!.click();
    await new Promise(r => setTimeout(r, 0));
    expect(mockInvoke).toHaveBeenCalledWith('cmd_register_repo', { path: 'C:/w/feat' });
  });
});
