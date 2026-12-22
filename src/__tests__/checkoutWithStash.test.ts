import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
const confirmChoice = vi.fn();
const showToast = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('../components/ConfirmDialog', () => ({ confirm: vi.fn(), confirmChoice: (...a: unknown[]) => confirmChoice(...a), promptText: vi.fn() }));
vi.mock('../components/Toast', () => ({ showToast: (...a: unknown[]) => showToast(...a) }));

import { checkoutWithStashOffer, isCheckoutBlockedByChanges } from '../gitActions';

const BLOCKED = 'Your local changes to the following files would be overwritten by checkout: a.txt. Commit or stash them first.';
const calls = (cmd: string) => invoke.mock.calls.filter(c => c[0] === cmd);

beforeEach(() => { invoke.mockReset(); confirmChoice.mockReset(); showToast.mockReset(); });

describe('checkoutWithStashOffer', () => {
  it('recognises only the overwrite refusal', () => {
    expect(isCheckoutBlockedByChanges(BLOCKED)).toBe(true);
    expect(isCheckoutBlockedByChanges('Unknown branch or revision \'x\'')).toBe(false);
  });

  it('checks out directly when nothing blocks it', async () => {
    invoke.mockResolvedValue(null);
    expect(await checkoutWithStashOffer('r1', 'feature')).toBe(true);
    expect(confirmChoice).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('Checked out feature', 'success');
  });

  it('does not offer a stash for other errors', async () => {
    invoke.mockRejectedValue('Unknown branch or revision \'feature\'');
    expect(await checkoutWithStashOffer('r1', 'feature')).toBe(false);
    expect(confirmChoice).not.toHaveBeenCalled();
    expect(calls('cmd_checkout_with_stash')).toHaveLength(0);
  });

  it('brings the changes along or leaves them stashed, as chosen', async () => {
    invoke.mockImplementation(async (cmd: string) => { if (cmd === 'cmd_checkout') throw BLOCKED; return null; });
    confirmChoice.mockResolvedValueOnce('confirm').mockResolvedValueOnce('extra');
    expect(await checkoutWithStashOffer('r1', 'feature')).toBe(true);
    expect(await checkoutWithStashOffer('r1', 'feature')).toBe(true);
    expect(calls('cmd_checkout_with_stash').map(c => c[1])).toEqual([
      { repoId: 'r1', refName: 'feature', bringChanges: true },
      { repoId: 'r1', refName: 'feature', bringChanges: false },
    ]);
  });

  it('stops when the offer is cancelled', async () => {
    invoke.mockRejectedValue(BLOCKED);
    confirmChoice.mockResolvedValue('cancel');
    expect(await checkoutWithStashOffer('r1', 'feature')).toBe(false);
    expect(calls('cmd_checkout_with_stash')).toHaveLength(0);
  });

  it('reports changes left in the stash after a conflicting pop', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'cmd_checkout') throw BLOCKED;
      return 'Conflicts while applying stash in a.txt; the stash was kept.';
    });
    confirmChoice.mockResolvedValue('confirm');
    expect(await checkoutWithStashOffer('r1', 'feature')).toBe(true);
    expect(showToast).toHaveBeenCalledWith('Checked out feature; your changes stay stashed', 'info', 'Conflicts while applying stash in a.txt; the stash was kept.');
  });
});
