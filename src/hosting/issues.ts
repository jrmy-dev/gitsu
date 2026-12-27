// Opening the issues of the active repository's hosted remote.
import { invoke } from '@tauri-apps/api/core';
import { openModal, setPrPanelOpen } from '../stores/appStore';
import { activeRepoId } from '../stores/repoStore';
import { activeRemotes } from '../stores/remotesStore';
import { linkUnavailableReason } from '../utils/remotes';
import { findHostedRemote } from '../stores/hostingStore';
import { showToast } from '../components/Toast';
import { accountArgs, type RemoteRepoRef } from '../utils/shellUtils';
import { PROVIDER_LABEL } from '../utils/hosting';

export interface IssuesViewProps {
  repoId: string;
  remote: RemoteRepoRef;
  /** Issue shown first. */
  number?: number;
  /** Opens on the new issue form. */
  create?: boolean;
}

/** The hosted remote of `repoId` when its account is connected, else a toast saying why not. */
export async function connectedRemote(repoId: string): Promise<RemoteRepoRef | null> {
  const remote = await findHostedRemote(repoId);
  if (!remote) {
    // The same wording as the disabled palette rows and menu notes ("origin is not on GitHub, GitLab or Bitbucket").
    const remotes = repoId === activeRepoId() ? activeRemotes() : null;
    if (remotes?.length === 0) showToast('This repository has no remote', 'info', 'Add a remote on a hosting service.');
    else showToast((remotes && linkUnavailableReason(remotes, null)) || 'No GitHub, GitLab or Bitbucket remote', 'info', 'Connect a self-hosted server in Settings › Accounts.');
    return null;
  }
  const authed = await invoke<boolean>('cmd_is_provider_authenticated', accountArgs(remote)).catch(() => false);
  if (!authed) {
    showToast(`Connect ${PROVIDER_LABEL[remote.provider]} first`, 'info', 'Opening Settings › Accounts');
    setPrPanelOpen(false);
    openModal('settings', 'accounts');
    return null;
  }
  return remote;
}

export async function openIssues(opts: { number?: number; create?: boolean } = {}): Promise<void> {
  const repoId = activeRepoId();
  if (!repoId) return;
  const remote = await connectedRemote(repoId);
  if (!remote) return;
  setPrPanelOpen(false);
  openModal('issues', { repoId, remote, ...opts } satisfies IssuesViewProps);
}
