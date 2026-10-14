import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
const confirm = vi.fn();
const openModal = vi.fn();
const showToast = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('../components/ConfirmDialog', () => ({ confirm: (...a: unknown[]) => confirm(...a), promptText: vi.fn() }));
vi.mock('../components/Toast', () => ({ showToast: (...a: unknown[]) => showToast(...a) }));
vi.mock('../stores/appStore', async (orig) => ({ ...(await orig<object>()), openModal: (...a: unknown[]) => openModal(...a) }));

import { mergeIntoCurrent } from '../utils/refActions';

beforeEach(() => { invoke.mockReset().mockResolvedValue(null); confirm.mockReset(); openModal.mockReset(); showToast.mockReset(); });

describe('mergeIntoCurrent', () => {
  it('does nothing when the confirmation is cancelled', async () => {
    confirm.mockResolvedValue(false);
    expect(await mergeIntoCurrent('r1', 'feature', 'main')).toBe(false);
    expect(invoke.mock.calls.some(c => c[0] === 'cmd_merge')).toBe(false);
  });

  it('merges and reports success', async () => {
    confirm.mockResolvedValue(true);
    invoke.mockImplementation(async (cmd: string) => (cmd === 'cmd_merge' ? { success: true, conflicts: [] } : null));
    expect(await mergeIntoCurrent('r1', 'feature', 'main')).toBe(true);
    expect(invoke).toHaveBeenCalledWith('cmd_merge', { repoId: 'r1', fromBranch: 'feature', commitMessage: null });
    expect(showToast).toHaveBeenCalledWith('Merged feature into main', 'success', undefined);
  });

  it('opens the resolver when the merge stops on conflicts', async () => {
    confirm.mockResolvedValue(true);
    invoke.mockImplementation(async (cmd: string) => (cmd === 'cmd_merge' ? { success: false, conflicts: [{ path: 'a' }] } : null));
    expect(await mergeIntoCurrent('r1', 'feature', 'main')).toBe(false);
    expect(openModal).toHaveBeenCalledWith('conflicts');
  });
});
