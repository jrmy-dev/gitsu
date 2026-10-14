import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { invoke } from '@tauri-apps/api/core';
import { runFetch, runPull, runPush } from '../gitActions';
import type { ManagedRepo } from '../stores/repoStore';
import { setActiveRepoId, setOpenRepos } from '../stores/repoStore';

const gone: ManagedRepo = {
  id: 'gone', path: '/repos/gone', name: 'gone', branch: 'main', is_dirty: false, staged_count: 0, unstaged_count: 0,
  ahead: 0, behind: 0, last_fetch: null, opened_at: 0, last_accessed_at: 0, missing: true,
};

describe('sync on a repository whose folder is gone', () => {
  it('does not run fetch, pull or push', async () => {
    setOpenRepos([gone]);
    setActiveRepoId('gone');
    expect(await runFetch()).toBe(false);
    expect(await runPull()).toBe(false);
    expect(await runPush(gone)).toBe(false);
    const calls = vi.mocked(invoke).mock.calls.map(c => c[0]);
    expect(calls).not.toContain('cmd_fetch');
    expect(calls).not.toContain('cmd_pull');
    expect(calls).not.toContain('cmd_push');
  });
});
