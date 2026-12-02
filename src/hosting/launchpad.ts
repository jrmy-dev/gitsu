// Launchpad data: items of every connected account, the repositories the user works on
// (open tabs and workspaces), and the local pin / snooze state.
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { openRepos } from '../stores/repoStore';
import { ensureProviderHosts, findHostedRemote } from '../stores/hostingStore';
import { parseRemoteUrl, type HostedProvider, type RemoteRepoRef } from '../utils/shellUtils';
import { pruneSnoozed, repoKey, type AccountItem, type LaunchItem, type LaunchState } from '../utils/hosting';

export interface LaunchAccount { provider: HostedProvider; host: string | null }

/** Accounts with a stored token: the public services and the self-hosted servers. */
export async function connectedAccounts(): Promise<LaunchAccount[]> {
  const hosts = await ensureProviderHosts();
  const all: LaunchAccount[] = [
    { provider: 'github', host: null }, { provider: 'gitlab', host: null }, { provider: 'bitbucket', host: null },
    ...hosts.map(h => ({ provider: h.provider, host: h.host })),
  ];
  const authed = await Promise.all(all.map(a => invoke<boolean>('cmd_is_provider_authenticated', { ...a }).catch(() => false)));
  return all.filter((_, i) => authed[i]);
}

export interface LaunchLoad {
  items: AccountItem[];
  errors: { account: LaunchAccount; message: string }[];
}

export async function loadLaunchpad(): Promise<LaunchLoad> {
  const accounts = await connectedAccounts();
  const results = await Promise.allSettled(accounts.map(a => invoke<{ items: LaunchItem[]; warnings: string[] }>('cmd_launchpad', { ...a })));
  const items: AccountItem[] = [];
  const errors: LaunchLoad['errors'] = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      items.push(...r.value.items.map(v => ({ ...v, ...accounts[i] })));
      // Some lists failed: the rest is shown, with what is missing.
      errors.push(...r.value.warnings.map(message => ({ account: accounts[i], message })));
    }
    else errors.push({ account: accounts[i], message: String(r.reason) });
  });
  return { items, errors };
}

/** A repository the user has locally: an open tab (`repoId`), or only a folder of a workspace. */
export interface LocalRepo { remote: RemoteRepoRef; repoId: string | null; path: string }

/** Hosted remotes of the open tabs and of the workspaces' repositories, by `repoKey`. */
export async function localRepos(workspacePaths: string[]): Promise<Map<string, LocalRepo>> {
  const out = new Map<string, LocalRepo>();
  for (const repo of openRepos()) {
    const remote = await findHostedRemote(repo.id).catch(() => null);
    if (remote) out.set(repoKey(remote.provider, remote.host, `${remote.owner}/${remote.name}`), { remote, repoId: repo.id, path: repo.path });
  }
  const others = workspacePaths.filter(p => !openRepos().some(r => r.path === p));
  if (others.length) {
    await ensureProviderHosts();
    const found = await invoke<{ path: string; remotes: [string, string][] }[]>('cmd_remotes_by_path', { paths: others }).catch(() => []);
    for (const f of found) {
      const ordered = [...f.remotes].sort(([a], [b]) => (a === 'origin' ? -1 : b === 'origin' ? 1 : 0));
      for (const [name, url] of ordered) {
        const remote = parseRemoteUrl(url);
        if (!remote) continue;
        const key = repoKey(remote.provider, remote.host, `${remote.owner}/${remote.name}`);
        if (!out.has(key)) out.set(key, { remote: { ...remote, remoteName: name }, repoId: null, path: f.path });
        break;
      }
    }
  }
  return out;
}

const STORE_KEY = 'gitsu.launchpad';

export function loadLaunchState(): LaunchState {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as Partial<LaunchState>;
    return {
      pinned: Array.isArray(raw.pinned) ? raw.pinned.filter(k => typeof k === 'string') : [],
      snoozed: pruneSnoozed(raw.snoozed && typeof raw.snoozed === 'object' ? raw.snoozed : {}, Date.now() / 1000),
    };
  } catch {
    return { pinned: [], snoozed: {} };
  }
}

export function saveLaunchState(state: LaunchState): void {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* storage unavailable: pins last for the session */ }
}

// Shared by the Launchpad dialog and the status bar chip.
export const [launchState, setLaunchState] = createSignal<LaunchState>(loadLaunchState());
export const [launchItems, setLaunchItems] = createSignal<AccountItem[] | null>(null);

export function updateLaunchState(fn: (s: LaunchState) => LaunchState): void {
  const next = fn(launchState());
  setLaunchState(next);
  saveLaunchState(next);
}

const SUMMARY_REFRESH_MS = 10 * 60_000;
let summaryStarted = false;

/** Loads the items once shortly after startup, then every ten minutes (status bar summary). */
export function startLaunchSummary(): void {
  if (summaryStarted) return;
  summaryStarted = true;
  const refresh = () => { loadLaunchpad().then(d => setLaunchItems(d.items)).catch(() => {}); };
  setTimeout(refresh, 4000);
  setInterval(refresh, SUMMARY_REFRESH_MS);
}
