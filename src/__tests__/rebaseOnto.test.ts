import { describe, expect, it, vi, beforeEach } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { REPLAY_LIMIT, loadRebaseOntoState, rebaseOntoCommitReason, replayCountLabel } from '../utils/rebaseOnto';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const base = { current: 'feature', isHead: false, contained: false, replay: 3 };

describe('rebaseOntoCommitReason', () => {
  it('is allowed when the branch has commits the target lacks', () => {
    expect(rebaseOntoCommitReason(base)).toBe(true);
  });
  it('explains why it is not available', () => {
    expect(rebaseOntoCommitReason({ ...base, current: null })).toMatch(/No branch is checked out/);
    expect(rebaseOntoCommitReason({ ...base, isHead: true })).toMatch(/current commit/);
    expect(rebaseOntoCommitReason({ ...base, contained: true })).toBe('feature already contains this commit');
    expect(rebaseOntoCommitReason({ ...base, replay: 0 })).toMatch(/no commits of its own/);
  });
});

describe('replayCountLabel', () => {
  it('pluralizes and marks the capped count', () => {
    expect(replayCountLabel(1)).toBe('1 commit');
    expect(replayCountLabel(3)).toBe('3 commits');
    expect(replayCountLabel(REPLAY_LIMIT)).toBe(`${REPLAY_LIMIT}+ commits`);
  });
});

describe('loadRebaseOntoState', () => {
  beforeEach(() => { vi.mocked(invoke).mockReset(); });

  it('does not count commits on a detached HEAD', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === 'cmd_list_branches' ? [{ name: 'main', is_local: true, is_head: false }] : [{}]);
    const s = await loadRebaseOntoState('r', 'abc', false);
    expect(s).toEqual({ current: null, isHead: false, contained: false, replay: 0 });
    expect(rebaseOntoCommitReason(s!)).toBe('No branch is checked out');
    expect(invoke).not.toHaveBeenCalledWith('cmd_commits_between', expect.objectContaining({ base: 'abc' }));
  });

  it('marks an ancestor of a detached HEAD as contained', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === 'cmd_list_branches' ? [{ name: 'main', is_local: true, is_head: false }] : []);
    expect(await loadRebaseOntoState('r', 'abc', false)).toEqual({ current: null, isHead: false, contained: true, replay: 0 });
    expect(invoke).toHaveBeenCalledWith('cmd_commits_between', { repoId: 'r', base: 'HEAD', head: 'abc', limit: 1 });
  });

  it('skips the counts when the target is HEAD', async () => {
    vi.mocked(invoke).mockResolvedValue([{ name: 'main', is_local: true, is_head: true }]);
    expect(await loadRebaseOntoState('r', 'abc', true)).toEqual({ current: 'main', isHead: true, contained: false, replay: 0 });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('counts commits on a branch', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: any) =>
      cmd === 'cmd_list_branches' ? [{ name: 'main', is_local: true, is_head: true }] : args.limit === 1 ? [{}] : [{}, {}]);
    expect(await loadRebaseOntoState('r', 'abc', false)).toEqual({ current: 'main', isHead: false, contained: false, replay: 2 });
    expect(invoke).toHaveBeenCalledWith('cmd_commits_between', { repoId: 'r', base: 'abc', head: 'HEAD', limit: REPLAY_LIMIT });
    expect(invoke).toHaveBeenCalledWith('cmd_commits_between', { repoId: 'r', base: 'HEAD', head: 'abc', limit: 1 });
  });
});

describe('replayedHint', () => {
  it('says the commits are replayed, like the drop menu', async () => {
    const { replayedHint } = await import('../utils/rebaseOnto');
    expect(replayedHint(2)).toBe('2 commits replayed');
    expect(replayedHint(1)).toBe('1 commit replayed');
  });
});
