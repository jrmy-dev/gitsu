import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { invoke } from '@tauri-apps/api/core';
import { actionState, getAction, getPicker } from '../actions/registry';
import '../actions/appActions';
import { activeModal, closeModal } from '../stores/appStore';
import { activeRepoId, openRepos, setActiveRepoId, setOpenRepos, type ManagedRepo } from '../stores/repoStore';
import { managementOpen, setManagementOpen, setWorkspaceEditorRequested, workspaceEditorRequested } from '../stores/repoLibrary';

const mockInvoke = vi.mocked(invoke);

function repo(id: string, path: string): ManagedRepo {
  return {
    id, path, name: path.split('/').pop()!, branch: 'main', is_dirty: false, staged_count: 0, unstaged_count: 0,
    ahead: 0, behind: 0, last_fetch: null, opened_at: 0, last_accessed_at: 0,
  };
}

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue(null);
  closeModal();
  setManagementOpen(false);
  setWorkspaceEditorRequested(false);
  setOpenRepos([]);
  setActiveRepoId(null);
});

describe('repository lifecycle actions', () => {
  it('open the new repository dialog, the management view and Settings › Git config', () => {
    getAction('initRepo')!.run();
    expect(activeModal()?.name).toBe('init-repo');

    getAction('gitConfig')!.run();
    expect(activeModal()).toEqual(expect.objectContaining({ name: 'settings', props: 'gitconfig' }));

    getAction('repoManagement')!.run();
    expect(managementOpen()).toBe(true);
  });

  it('opens the workspace editor through the management view', () => {
    getAction('newWorkspace')!.run();
    expect(managementOpen()).toBe(true);
    expect(workspaceEditorRequested()).toBe(true);
  });

  it('needs a repository for maintenance and LFS actions', () => {
    for (const id of ['maintenance', 'lfs.pull', 'lfs.push', 'lfs.fetch', 'lfs.prune', 'lfs.checkout', 'lfs.install', 'lfs.track', 'lfs.untrack']) {
      expect(actionState(getAction(id)!, false)).toEqual({ enabled: false, reason: 'Open a repository first' });
    }
    expect(actionState(getAction('lfs.cancel')!, true).reason).toBe('No Git LFS operation is running');
  });

  it('runs an LFS action on the active repository', async () => {
    setOpenRepos([repo('r1', 'C:/src/app')]);
    setActiveRepoId('r1');
    mockInvoke.mockResolvedValue(undefined);
    getAction('lfs.pull')!.run();
    await vi.waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('cmd_lfs_run', { repoId: 'r1', action: 'pull' }));
  });

  it('lists tracked LFS patterns and untracks the picked one', async () => {
    setOpenRepos([repo('r1', 'C:/src/app')]);
    setActiveRepoId('r1');
    mockInvoke.mockImplementation(async (cmd: string) => cmd === 'cmd_lfs_info'
      ? { version: '3', initialized: true, used: true, patterns: [{ pattern: '*.psd', source: '.gitattributes' }], missing: [] }
      : undefined);
    const picker = getPicker('lfs-untrack')!;
    const items = await picker.load();
    expect(items).toEqual([{ id: '*.psd', label: '*.psd', detail: '.gitattributes', mono: true }]);
    await picker.pick((items as { id: string; label: string }[])[0]);
    expect(mockInvoke).toHaveBeenCalledWith('cmd_lfs_untrack', { repoId: 'r1', pattern: '*.psd' });
  });

  it('opens every repository of a picked workspace and shows its first one', async () => {
    setOpenRepos([repo('r1', 'C:/src/app')]);
    setActiveRepoId('r1');
    const ws = {
      id: 'w1', name: 'Team', color: null, icon: null, created_at: 0, updated_at: 0,
      repos: [
        { path: 'C:/src/lib', name: 'lib', color: '', added_at: 0 },
        { path: 'C:/src/app', name: 'app', color: '', added_at: 0 },
      ],
    };
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'cmd_list_workspaces') return [ws];
      if (cmd === 'cmd_register_repo') return repo('r2', (args as { path: string }).path);
      return undefined;
    });
    const picker = getPicker('workspace')!;
    const items = await picker.load();
    expect(items).toEqual([expect.objectContaining({ id: 'w1', label: 'Team', detail: '2 repositories' })]);
    await picker.pick((items as { id: string; label: string }[])[0]);
    expect(mockInvoke).toHaveBeenCalledWith('cmd_register_repo', { path: 'C:/src/lib' });
    expect(mockInvoke).not.toHaveBeenCalledWith('cmd_register_repo', { path: 'C:/src/app' });
    expect(openRepos().map(r => r.id).sort()).toEqual(['r1', 'r2']);
    expect(activeRepoId()).toBe('r2');
  });
});
