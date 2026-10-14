// OS notifications when a long operation (fetch, pull, push, clone, rebase, Git LFS) ends while
// Gitsu is in the background (Settings › General › Desktop notifications).

import { invoke } from '@tauri-apps/api/core';
import { appSettings } from '../stores/appStore';
import { errorMessage } from './errorHandler';

export type NotificationPermission = 'granted' | 'denied' | 'prompt';

/** Shorter operations finish before anyone switches away: no notification. */
export const MIN_BACKGROUND_MS = 2000;

export interface NotifyGate {
  enabled: boolean;
  /** The window had the focus when the operation ended. */
  focused: boolean;
  durationMs: number;
  permission: NotificationPermission;
}

export function shouldNotify(g: NotifyGate): boolean {
  return g.enabled && !g.focused && g.permission === 'granted' && g.durationMs >= MIN_BACKGROUND_MS;
}

let permission: NotificationPermission | null = null;

/** A failed call counts as denied this time only: the next notification asks again. */
export async function notificationPermission(): Promise<NotificationPermission> {
  if (permission) return permission;
  try {
    permission = await invoke<NotificationPermission>('cmd_notification_permission');
    return permission;
  } catch {
    return 'denied';
  }
}

/** Asks the OS when it has not decided yet; returns the outcome. */
export async function requestNotificationPermission(): Promise<NotificationPermission> {
  const current = await notificationPermission();
  if (current !== 'prompt') return current;
  try {
    permission = await invoke<NotificationPermission>('cmd_request_notification_permission');
    return permission;
  } catch {
    return 'denied';
  }
}

export async function sendNotification(title: string, body?: string): Promise<void> {
  await invoke('cmd_notify', { title, body: body ?? null });
}

async function notifyIfBackground(title: string, body: string | undefined, startedAt: number): Promise<void> {
  const enabled = appSettings().notify_background_ops;
  const focused = typeof document !== 'undefined' && document.hasFocus();
  const durationMs = Date.now() - startedAt;
  // Cheap checks first: the permission is only asked for when a notification would be shown.
  if (!shouldNotify({ enabled, focused, durationMs, permission: 'granted' })) return;
  const granted = (await requestNotificationPermission()) === 'granted';
  if (!granted) return;
  await sendNotification(title, body).catch(() => {});
}

/**
 * Runs a long operation; when it ends (or fails) while Gitsu is in the background, an OS
 * notification tells how it went. `what`: "Pull", "Clone"…; `where`: the repository.
 */
export async function withBackgroundNotice<T>(what: string, where: string | undefined, run: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  try {
    const value = await run();
    void notifyIfBackground(`${what} finished`, where, startedAt);
    return value;
  } catch (e) {
    void notifyIfBackground(`${what} failed`, [where, errorMessage(e)].filter(Boolean).join(' — '), startedAt);
    throw e;
  }
}
