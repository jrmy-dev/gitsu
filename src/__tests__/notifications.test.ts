import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { MIN_BACKGROUND_MS, shouldNotify, withBackgroundNotice } from '../utils/notifications';
import { setAppSettings, appSettings } from '../stores/appStore';

describe('notification gating', () => {
  const base = { enabled: true, focused: false, durationMs: 5000, permission: 'granted' as const };

  it('notifies a long operation that ended in the background', () => {
    expect(shouldNotify(base)).toBe(true);
  });

  it('stays quiet when disabled, focused, short or not permitted', () => {
    expect(shouldNotify({ ...base, enabled: false })).toBe(false);
    expect(shouldNotify({ ...base, focused: true })).toBe(false);
    expect(shouldNotify({ ...base, durationMs: MIN_BACKGROUND_MS - 1 })).toBe(false);
    expect(shouldNotify({ ...base, permission: 'denied' })).toBe(false);
    expect(shouldNotify({ ...base, permission: 'prompt' })).toBe(false);
  });
});

describe('notification permission', () => {
  it('does not remember a failed call as denied', async () => {
    vi.resetModules();
    const fresh = await import('../utils/notifications');
    invoke.mockReset();
    invoke.mockRejectedValueOnce('ipc not ready').mockResolvedValue('granted');
    await expect(fresh.notificationPermission()).resolves.toBe('denied');
    await expect(fresh.notificationPermission()).resolves.toBe('granted');
    await expect(fresh.notificationPermission()).resolves.toBe('granted');
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});

describe('withBackgroundNotice', () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation(async (cmd: string) => (cmd === 'cmd_notification_permission' ? 'granted' : undefined));
    setAppSettings({ ...appSettings(), notify_background_ops: true });
  });

  it('passes results and errors through and notifies in the background', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValueOnce(0).mockReturnValue(10_000);
    await expect(withBackgroundNotice('Pull', 'repo', async () => 42)).resolves.toBe(42);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('cmd_notify', { title: 'Pull finished', body: 'repo' }));

    now.mockReturnValueOnce(0).mockReturnValue(10_000);
    await expect(withBackgroundNotice('Push', 'repo', async () => { throw 'rejected'; })).rejects.toBe('rejected');
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('cmd_notify', { title: 'Push failed', body: 'repo — rejected' }));
    now.mockRestore();
  });

  it('does nothing while the window has the focus', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValueOnce(0).mockReturnValue(10_000);
    await withBackgroundNotice('Fetch', 'repo', async () => undefined);
    await new Promise(r => setTimeout(r, 0));
    expect(invoke).not.toHaveBeenCalledWith('cmd_notify', expect.anything());
    now.mockRestore();
  });
});
