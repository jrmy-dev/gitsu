import { createResource, createRoot } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { getActiveRepo, repoVersion } from './repoStore';
import type { RemoteInfo } from '../utils/remotes';
import { parseRemoteUrl } from '../utils/shellUtils';
import { ensureProviderHosts, providerHosts } from './hostingStore';

/**
 * Remotes of the active repository, shared by the toolbar, the status bar, the palette and the
 * sidebar so they agree on "no remote". Tagged with the repository id: after a tab switch the
 * previous repository's list is ignored until the new one has loaded, and it is kept through
 * refetches so buttons do not flicker on every status refresh.
 */
const remotesOfActive = createRoot(() => {
  const [list] = createResource(
    () => {
      const r = getActiveRepo();
      return r && !r.missing ? { id: r.id, v: repoVersion() } : undefined;
    },
    ({ id }) => invoke<RemoteInfo[] | null>('cmd_get_remotes', { repoId: id })
      .then(l => ({ id, list: Array.isArray(l) ? l : null }), () => ({ id, list: null })),
  );
  return () => {
    const r = list.latest;
    return r && r.id === getActiveRepo()?.id ? r.list : null;
  };
});

/** Remotes of the active repository; null while unknown (loading, failed or no repository). */
export const activeRemotes = (): RemoteInfo[] | null => remotesOfActive();

/** Why an action that needs a remote cannot run, or null when there is one (or it is not known yet). */
export const noRemoteReason = (): string | null => (activeRemotes()?.length === 0 ? 'This repository has no remote' : null);

/**
 * True when the remote list is known and no remote talks to a hosting API (GitHub, GitLab, Bitbucket or a
 * connected server): Issues, Pipelines, Fork and the Pull requests section are hidden then. An unknown list
 * (loading, failed) hides nothing, so they do not flicker. `api` is the backend's verdict when it sends one.
 */
export const noApiRemote = (): boolean => {
  const list = activeRemotes();
  if (!list) return false;
  // parseRemoteUrl knows connected servers once their list is loaded: reading the signal re-runs this then.
  void ensureProviderHosts();
  providerHosts();
  return !list.some(r => (r as { api?: boolean }).api ?? !!parseRemoteUrl(r.url));
};
