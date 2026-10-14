import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { exportChanges, exportCommits, patchFileName, pickPatchToApply } from '../patches';
import { activeModal, closeModal } from '../stores/appStore';

const mockInvoke = invoke as unknown as ReturnType<typeof vi.fn>;
const mockSave = save as unknown as ReturnType<typeof vi.fn>;
const mockOpen = open as unknown as ReturnType<typeof vi.fn>;

describe('patches', () => {
  beforeEach(() => { mockInvoke.mockReset(); mockSave.mockReset(); mockOpen.mockReset(); closeModal(); });

  it('names patch files like format-patch', () => {
    expect(patchFileName('Fix: the thing (again)!')).toBe('0001-fix-the-thing-again.patch');
    expect(patchFileName('', 12)).toBe('0012-patch.patch');
  });

  it('exports commits to one file or a folder series', async () => {
    mockSave.mockResolvedValue('C:/out/x.patch');
    mockInvoke.mockResolvedValue(['C:/out/x.patch']);
    await exportCommits('r', ['a', 'b'], [], 'file');
    expect(mockInvoke).toHaveBeenCalledWith('cmd_export_commit_patches', { repoId: 'r', shas: ['a', 'b'], dest: 'C:/out/x.patch', mbox: true });

    mockOpen.mockResolvedValue('C:/out/series');
    await exportCommits('r', ['a', 'b'], [], 'folder');
    expect(mockInvoke).toHaveBeenLastCalledWith('cmd_export_commit_patches', { repoId: 'r', shas: ['a', 'b'], dest: 'C:/out/series', mbox: false });

    mockSave.mockResolvedValue(null);
    mockInvoke.mockClear();
    await exportCommits('r', ['a'], ['msg'], 'file');
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('exports working changes and stashes, opens the preview to apply', async () => {
    mockSave.mockResolvedValue('C:/out/w.patch');
    mockInvoke.mockResolvedValue(null);
    await exportChanges('r', { scope: 'staged' });
    expect(mockInvoke).toHaveBeenCalledWith('cmd_export_changes_patch', { repoId: 'r', dest: 'C:/out/w.patch', scope: 'staged', stashIndex: null });
    await exportChanges('r', { stashIndex: 2 });
    expect(mockInvoke).toHaveBeenLastCalledWith('cmd_export_changes_patch', { repoId: 'r', dest: 'C:/out/w.patch', scope: null, stashIndex: 2 });

    mockOpen.mockResolvedValue('C:/in/fix.patch');
    await pickPatchToApply();
    expect(activeModal()).toEqual({ name: 'apply-patch', props: { path: 'C:/in/fix.patch' } });
  });
});
