// Self-hosted servers connected in Settings › Accounts. Remote URLs on those hosts are only
// recognized once the list is loaded, so every lookup of a hosted remote awaits it first.
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { parseRemoteUrl, setCustomHosts, type HostedProvider, type RemoteRepoRef } from '../utils/shellUtils';
import type { ProviderType } from '../types';

export interface ProviderHost {
  provider: HostedProvider;
  host: string;
}

export const [providerHosts, setProviderHosts] = createSignal<ProviderHost[]>([]);

let loading: Promise<ProviderHost[]> | null = null;

export function toHostedProvider(p: ProviderType | string): HostedProvider {
  return p.toLowerCase() as HostedProvider;
}

export function reloadProviderHosts(): Promise<ProviderHost[]> {
  loading = invoke<{ provider: ProviderType; host: string }[]>('cmd_list_provider_hosts')
    .then(list => list.map(h => ({ provider: toHostedProvider(h.provider), host: h.host })))
    .catch(() => [] as ProviderHost[])
    .then(list => {
      setCustomHosts(list);
      setProviderHosts(list);
      return list;
    });
  return loading;
}

export function ensureProviderHosts(): Promise<ProviderHost[]> {
  return loading ?? reloadProviderHosts();
}

/** Finds the hosted remote (origin first) of a repo. */
export async function findHostedRemote(repoId: string): Promise<RemoteRepoRef | null> {
  await ensureProviderHosts();
  const remotes = (await invoke<[string, string][] | null>('cmd_list_remotes', { repoId }).catch(() => null)) ?? [];
  const ordered = [...remotes].sort(([a], [b]) => (a === 'origin' ? -1 : b === 'origin' ? 1 : 0));
  for (const [remoteName, url] of ordered) {
    const parsed = parseRemoteUrl(url);
    if (parsed) return { ...parsed, remoteName };
  }
  return null;
}

const logins = new Map<string, Promise<string | null>>();

/** Login of the connected account a remote belongs to (cached for the session). */
export function currentLogin(remote: { provider: HostedProvider; host?: string }): Promise<string | null> {
  const key = `${remote.provider}|${remote.host ?? ''}`;
  let p = logins.get(key);
  if (!p) {
    p = invoke<{ login: string } | null>('cmd_get_provider_user', { provider: remote.provider, host: remote.host ?? null })
      .then(u => u?.login ?? null)
      .catch(() => { logins.delete(key); return null; });
    logins.set(key, p);
  }
  return p;
}
