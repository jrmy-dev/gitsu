// Palette actions opening settings (appearance, repository, signing), release notes, the update
// check and the desktop notifications switch.
import { invoke } from '@tauri-apps/api/core';
import type { AppAction } from './registry';
import { appSettings, flashAction, openModal, updateAppSettings } from '../stores/appStore';
import { activeRepoId, getActiveRepo } from '../stores/repoStore';
import { copyGitsuLink } from '../stores/tabStore';
import { checkForUpdates } from '../stores/updateStore';
import { requestNotificationPermission } from '../utils/notifications';
import { showToast } from '../components/Toast';
import { toastError } from '../utils/errorHandler';
import { confirm } from '../components/ConfirmDialog';
import { forgetCredentialsPrompt, forgetCredentialsResult } from '../utils/dialogCopy';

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

/** Settings > "Forget saved credentials": asks first, then drops the credential-helper logins and provider tokens. */
export async function forgetSavedCredentials(): Promise<void> {
  try {
    const [hosts, accounts] = await invoke<[number, number]>('cmd_count_saved_credentials');
    if (!hosts && !accounts) {
      showToast('No saved credentials', 'info', 'Gitsu has not stored any login or account token.');
      return;
    }
    if (!(await confirm({ ...forgetCredentialsPrompt(hosts, accounts), dangerConfirm: true }))) return;
    const result = forgetCredentialsResult(await invoke('cmd_forget_credentials'));
    showToast(result.title, result.detail && result.title.startsWith('Some') ? 'warn' : 'success', result.detail);
  } catch (e) {
    toastError(e, 'Could not forget the saved credentials');
  }
}

function repoReady(): true | string {
  const r = getActiveRepo();
  if (!r) return 'Open a repository first';
  return r.missing ? 'The repository folder was not found' : true;
}

export const SETTINGS_ACTIONS: AppAction[] = [
  { id: 'settings.appearance', title: 'Appearance settings…', category: 'Application', keywords: ['ui preferences', 'appearance', 'interface', 'font', 'dates', 'avatars', 'layout'],
    run: () => openModal('settings', 'appearance') },
  { id: 'repoSettings', title: 'Repository settings…', category: 'Repository', keywords: ['per repository', 'overrides', 'hooks', 'fetch', 'identity'], needsRepo: true, enabled: repoReady,
    run: () => { const id = activeRepoId(); if (id) openModal('repo-settings', id); } },
  { id: 'repo.copyGitsuLink', title: 'Copy Gitsu link', category: 'Repository', keywords: ['deep link', 'url', 'share', 'gitsu://'], needsRepo: true, enabled: repoReady,
    run: () => { const id = activeRepoId(); if (id) copyGitsuLink(id); } },
  { id: 'logs.view', title: 'View logs', category: 'Application', keywords: ['log file', 'errors', 'diagnostics', 'debug', 'warnings'], run: () => openModal('logs') },
  { id: 'commitTemplate.edit', title: 'Edit commit template…', category: 'Repository', keywords: ['commit.template', 'message', 'gitmessage'], needsRepo: true, enabled: repoReady,
    run: () => { const id = activeRepoId(); if (id) openModal('commit-template', id); } },
  { id: 'sidebar.sections', title: 'Sidebar sections…', category: 'Application', keywords: ['show', 'hide', 'left panel', 'branches', 'tags', 'stashes'],
    run: () => openModal('sidebar-sections') },
  { id: 'whatsNew', title: "What's new", category: 'Application', keywords: ['release notes', 'changelog', 'version'], run: () => openModal('whats-new', {}) },
  { id: 'checkForUpdates', title: 'Check for updates', category: 'Application', keywords: ['update', 'upgrade', 'new version', 'release'], run: () => { void checkForUpdatesNow(); } },
  { id: 'notifications.toggle', title: 'Desktop notifications', category: 'Application', keywords: ['notify', 'background', 'alerts', 'os', 'toggle'],
    checked: () => appSettings().notify_background_ops,
    run: async () => {
      const on = !appSettings().notify_background_ops;
      await setBackgroundNotifications(on);
      flashAction(on ? 'Desktop notifications on' : 'Desktop notifications off');
    } },
  { id: 'credentials.forget', title: 'Forget saved credentials…', category: 'Application', keywords: ['password', 'token', 'logout', 'credential helper', 'keychain', 'sign out'],
    run: () => { void forgetSavedCredentials(); } },
  // The key generator is a section of this tab, which takes no scroll target: one entry, found by "generate" too.
  { id: 'settings.signing', title: 'Signing settings…', category: 'Application', keywords: ['gpg', 'ssh', 'x509', 'sign commits', 'verify', 'generate', 'new key', 'keygen'], run: () => openModal('settings', 'signing') },
];
