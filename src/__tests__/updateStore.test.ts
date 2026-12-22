import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));

import { availableUpdate, checkForUpdates, PENDING_RETRY_MS, remindLater, setAvailableUpdate, skipUpdate } from '../stores/updateStore';

const update = { version: '0.3.0', current: '0.2.0', notes: null, url: 'https://github.com/jrmy-dev/gitsu/releases/tag/v0.3.0', date: null, can_install: false, installer_pending: false };

describe('update checks', () => {
  beforeEach(() => { invoke.mockReset(); setAvailableUpdate(null); });

  it('shows a found update and keeps automatic failures quiet', async () => {
    invoke.mockResolvedValueOnce(update);
    await checkForUpdates(false);
    expect(invoke).toHaveBeenCalledWith('cmd_check_for_update', { manual: false });
    expect(availableUpdate()).toEqual(update);

    invoke.mockRejectedValueOnce('offline');
    await expect(checkForUpdates(false)).resolves.toBeNull();
    // An automatic failure keeps the bar.
    expect(availableUpdate()).toEqual(update);
    invoke.mockRejectedValueOnce('offline');
    await expect(checkForUpdates(true)).rejects.toBe('offline');
  });

  it('a manual check with nothing new clears the bar', async () => {
    setAvailableUpdate(update);
    invoke.mockResolvedValueOnce(null);
    await checkForUpdates(true);
    expect(availableUpdate()).toBeNull();
  });

  it('checks again sooner while the signed installer is still uploading', async () => {
    vi.useFakeTimers();
    try {
      invoke.mockResolvedValueOnce({ ...update, installer_pending: true });
      await checkForUpdates(false);
      expect(invoke).toHaveBeenCalledTimes(1);

      const installable = { ...update, can_install: true };
      invoke.mockResolvedValueOnce(installable);
      await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS);
      expect(invoke).toHaveBeenCalledTimes(2);
      expect(availableUpdate()).toEqual(installable);

      // Installable now: no further early check.
      await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS);
      expect(invoke).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skip and remind later hide the bar and tell the backend', async () => {
    setAvailableUpdate(update);
    invoke.mockResolvedValue(undefined);
    await skipUpdate();
    expect(availableUpdate()).toBeNull();
    expect(invoke).toHaveBeenCalledWith('cmd_skip_update', { version: '0.3.0' });
    setAvailableUpdate(update);
    await remindLater();
    expect(availableUpdate()).toBeNull();
    expect(invoke).toHaveBeenCalledWith('cmd_remind_update_later');
  });
});
