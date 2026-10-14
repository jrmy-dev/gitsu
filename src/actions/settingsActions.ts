// Palette actions opening settings (appearance, repository, signing), release notes, the update
// check and the desktop notifications switch.
import type { AppAction } from './registry';
import { appSettings, flashAction, openModal, updateAppSettings } from '../stores/appStore';
import { activeRepoId, getActiveRepo } from '../stores/repoStore';
import { checkForUpdates } from '../stores/updateStore';
import { requestNotificationPermission } from '../utils/notifications';
import { showToast } from '../components/Toast';
import { toastError } from '../utils/errorHandler';

/** Turns the notifications of long background operations on or off, asking the OS for permission when turned on. */
export async function setBackgroundNotifications(on: boolean): Promise<void> {
  await updateAppSettings({ notify_background_ops: on });
  if (on && (await requestNotificationPermission()) !== 'granted') {
    showToast('Notifications are blocked', 'warn', 'Allow notifications for Gitsu in the system settings.');
  }
}

/** Manual update check, reported in a toast (the update bar offers the install). */
export async function checkForUpdatesNow(): Promise<void> {
  try {
    const found = await checkForUpdates(true);
    if (found) showToast(`Gitsu ${found.version} is available`, 'info', 'See the bar at the bottom of the window.');
    else showToast('Gitsu is up to date', 'success');
  } catch (e) {
    toastError(e, 'Could not check for updates');
  }
}

function repoReady(): true | string {
  const r = getActiveRepo();
  if (!r) return 'Open a repository first';
  return r.missing ? 'The repository folder was not found' : true;
}

export const SETTINGS_ACTIONS: AppAction[] = [
  { id: 'settings.appearance', title: 'UI preferences…', category: 'Application', keywords: ['appearance', 'interface', 'font', 'dates', 'avatars', 'layout'],
    run: () => openModal('settings', 'appearance') },
  { id: 'repoSettings', title: 'Repository settings…', category: 'Repository', keywords: ['per repository', 'overrides', 'hooks', 'fetch', 'identity'], needsRepo: true, enabled: repoReady,
    run: () => { const id = activeRepoId(); if (id) openModal('repo-settings', id); } },
  { id: 'whatsNew', title: "What's new", category: 'Application', keywords: ['release notes', 'changelog', 'version'], run: () => openModal('whats-new', {}) },
  { id: 'checkForUpdates', title: 'Check for updates', category: 'Application', keywords: ['update', 'upgrade', 'new version', 'release'], run: () => { void checkForUpdatesNow(); } },
  { id: 'notifications.toggle', title: 'Toggle desktop notifications', category: 'Application', keywords: ['notify', 'background', 'alerts', 'os'],
    run: async () => {
      const on = !appSettings().notify_background_ops;
      await setBackgroundNotifications(on);
      flashAction(on ? 'Desktop notifications on' : 'Desktop notifications off');
    } },
  { id: 'settings.signing', title: 'Signing settings…', category: 'Application', keywords: ['gpg', 'ssh', 'x509', 'sign commits', 'verify'], run: () => openModal('settings', 'signing') },
  { id: 'signing.generateKey', title: 'Generate signing key…', category: 'Application', keywords: ['gpg', 'ssh', 'new key', 'keygen'], run: () => openModal('settings', 'signing') },
];
