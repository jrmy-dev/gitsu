// Update checks (Settings › About › Check for updates, and automatically): a non-intrusive
// banner offers the new version. With a signed build it downloads and installs it; without the
// release signing key it points at the release page (see updates.rs).

import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { appSettings } from './appStore';

export interface AvailableUpdate {
  version: string;
  current: string;
  notes: string | null;
  url: string;
  /** Unix seconds. */
  date: number | null;
  /** Signed build: the update can be downloaded and installed from Gitsu. */
  can_install: boolean;
  /** Signed build, but this platform's installer is not published yet: checked again sooner. */
  installer_pending: boolean;
}

export type InstallPhase = 'idle' | 'downloading' | 'ready' | 'error';

export const STARTUP_DELAY_MS = 30_000;
export const CHECK_EVERY_MS = 6 * 3600_000;
/** Installers finish uploading about half an hour after the release is published. */
export const PENDING_RETRY_MS = 10 * 60_000;

let pendingRetry: ReturnType<typeof setTimeout> | undefined;

function retryWhilePending(found: AvailableUpdate | null) {
  if (!found?.installer_pending || pendingRetry) return;
  pendingRetry = setTimeout(() => {
    pendingRetry = undefined;
    if (appSettings().check_for_updates) void checkForUpdates(false);
  }, PENDING_RETRY_MS);
}

export const [availableUpdate, setAvailableUpdate] = createSignal<AvailableUpdate | null>(null);
export const [installPhase, setInstallPhase] = createSignal<InstallPhase>('idle');
/** 0–1, or null while the size is unknown. */
export const [installProgress, setInstallProgress] = createSignal<number | null>(null);
export const [installError, setInstallError] = createSignal<string | null>(null);

/** `manual`: the user asked (a skipped or postponed version is shown anyway, errors are thrown). */
export async function checkForUpdates(manual: boolean): Promise<AvailableUpdate | null> {
  try {
    const found = await invoke<AvailableUpdate | null>('cmd_check_for_update', { manual });
    if (found || manual) setAvailableUpdate(found);
    retryWhilePending(found);
    return found;
  } catch (e) {
    if (manual) throw e;
    return null;
  }
}

export async function skipUpdate(): Promise<void> {
  const u = availableUpdate();
  setAvailableUpdate(null);
  if (u) await invoke('cmd_skip_update', { version: u.version }).catch(() => {});
}

export async function remindLater(): Promise<void> {
  setAvailableUpdate(null);
  await invoke('cmd_remind_update_later').catch(() => {});
}

interface ProgressEvent { downloaded: number; total: number | null }

export async function installUpdate(): Promise<void> {
  if (installPhase() === 'downloading') return;
  setInstallPhase('downloading');
  setInstallProgress(null);
  setInstallError(null);
  let unlisten: (() => void) | undefined;
  try {
    unlisten = await listen<ProgressEvent>('update-progress', (e) => {
      const { downloaded, total } = e.payload;
      setInstallProgress(total ? Math.min(1, downloaded / total) : null);
    });
    await invoke('cmd_install_update');
    setInstallPhase('ready');
  } catch (e) {
    setInstallPhase('error');
    setInstallError(typeof e === 'string' ? e : String(e));
  } finally {
    unlisten?.();
  }
}

export function restartApp(): Promise<void> {
  return invoke('cmd_restart_app');
}

/** Automatic checks: once shortly after startup, then every 6 hours, while the setting is on. */
export function scheduleUpdateChecks(): () => void {
  const run = () => { if (appSettings().check_for_updates) void checkForUpdates(false); };
  const first = setTimeout(run, STARTUP_DELAY_MS);
  const every = setInterval(run, CHECK_EVERY_MS);
  return () => {
    clearTimeout(first);
    clearInterval(every);
    clearTimeout(pendingRetry);
    pendingRetry = undefined;
  };
}
