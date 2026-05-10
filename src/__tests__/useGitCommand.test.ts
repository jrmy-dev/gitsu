import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock @tauri-apps/api/core before importing the hook
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import { useGitCommand } from '../hooks/useGitCommand';
import { invoke } from '@tauri-apps/api/core';

const mockInvoke = vi.mocked(invoke);

describe('useGitCommand', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it('initialises with null data and not loading', () => {
    const { data, loading, error } = useGitCommand('cmd_open_repo');
    expect(data()).toBe(null);
    expect(loading()).toBe(false);
    expect(error()).toBe(null);
  });

  it('sets data on successful invoke', async () => {
    const payload = { path: '/repo', name: 'repo', branch: 'main' };
    mockInvoke.mockResolvedValueOnce(payload);

    const { data, execute } = useGitCommand('cmd_open_repo');
    await execute({ path: '/repo' });

    expect(data()).toEqual(payload);
  });

  it('sets error on failed invoke', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('Repo not found'));

    const { error, execute } = useGitCommand('cmd_open_repo');
    await execute({ path: '/bad' });

    expect(error()).toContain('Repo not found');
  });

  it('returns result from execute', async () => {
    const payload = ['branch-a'];
    mockInvoke.mockResolvedValueOnce(payload);

    const { execute } = useGitCommand('cmd_list_branches');
    const result = await execute({ repo_path: '/repo' });

    expect(result).toEqual(payload);
  });
});
