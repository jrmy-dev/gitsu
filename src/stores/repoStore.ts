import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';

export interface ManagedRepo {
  id: string;
  path: string;
  name: string;
  branch: string;
  is_dirty: boolean;
  opened_at: number;
  last_accessed_at: number;
}

const RECENT_REPOS_KEY = 'gitsu_recent_repos';
const MAX_RECENT = 10;

export const [openRepos, setOpenRepos] = createSignal<ManagedRepo[]>([]);
export const [activeRepoId, setActiveRepoId] = createSignal<string | null>(null);

export function getActiveRepo(): ManagedRepo | null {
  const id = activeRepoId();
  return openRepos().find(r => r.id === id) ?? null;
}

export function loadRecentRepos(): Array<{ path: string; name: string }> {
  try {
    const stored = localStorage.getItem(RECENT_REPOS_KEY);
    return stored ? JSON.parse(stored) : [];
  } catch {
    return [];
  }
}

function saveRecentRepo(repo: ManagedRepo): void {
  try {
    const recent = loadRecentRepos();
    const filtered = recent.filter(r => r.path !== repo.path);
    const updated = [{ path: repo.path, name: repo.name }, ...filtered].slice(0, MAX_RECENT);
    localStorage.setItem(RECENT_REPOS_KEY, JSON.stringify(updated));
  } catch {
    // localStorage unavailable — ignore
  }
}

export async function initRepos(): Promise<void> {
  try {
    const repos = await invoke<ManagedRepo[]>('cmd_list_open_repos');
    setOpenRepos(repos);
    if (repos.length > 0) {
      try {
        const active = await invoke<ManagedRepo>('cmd_get_active_repo');
        setActiveRepoId(active.id);
      } catch {
        setActiveRepoId(repos[0].id);
      }
    }
  } catch {
    // no repos open yet — normal on first launch
  }
}

export async function openRepo(path: string): Promise<ManagedRepo> {
  const repo = await invoke<ManagedRepo>('cmd_register_repo', { path });
  setOpenRepos(prev => {
    const exists = prev.find(r => r.id === repo.id);
    return exists ? prev.map(r => r.id === repo.id ? repo : r) : [...prev, repo];
  });
  setActiveRepoId(repo.id);
  saveRecentRepo(repo);
  return repo;
}

export async function closeRepo(repoId: string): Promise<void> {
  await invoke('cmd_close_repo', { repoId });
  const remaining = openRepos().filter(r => r.id !== repoId);
  // Update activeRepoId BEFORE openRepos so getActiveRepo() never transiently returns null
  if (activeRepoId() === repoId) {
    setActiveRepoId(remaining.length > 0 ? remaining[0].id : null);
  }
  setOpenRepos(remaining);
}

export async function switchRepo(repoId: string): Promise<void> {
  await invoke('cmd_set_active_repo', { repoId });
  setActiveRepoId(repoId);
}

export async function refreshRepoStatus(repoId: string): Promise<void> {
  const updated = await invoke<ManagedRepo>('cmd_refresh_repo_status', { repoId });
  setOpenRepos(prev => prev.map(r => r.id === repoId ? updated : r));
}
