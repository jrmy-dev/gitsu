import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';

export interface ManagedRepo {
  id:               string;
  path:             string;
  name:             string;
  branch:           string;
  is_dirty:         boolean;
  staged_count:     number;
  unstaged_count:   number;
  ahead:            number;
  behind:           number;
  last_fetch:       number | null;
  opened_at:        number;
  last_accessed_at: number;
}

export type DiffMode      = 'inline' | 'split';
export type CommitScope   = 'all' | 'local' | 'current';
export type CommitTemplate = 'conventional' | 'gitmoji' | 'freeform';

export interface CommitDraft {
  template: CommitTemplate;
  type:     string;
  scope:    string;
  emoji:    string;
  subject:  string;
  body:     string;
  push:     boolean;
}

export interface BisectState {
  active:    boolean;
  good:      string;
  bad:       string;
  current:   string;
  total:     number;
  remaining: number;
}

export interface SidebarSections {
  local:      boolean;
  remotes:    boolean;
  prs:        boolean;
  tags:       boolean;
  stash:      boolean;
  worktrees:  boolean;
  submodules: boolean;
}

const RECENT_KEY   = 'gitsu_recent_repos';
const SECTIONS_KEY = 'gitsu_sidebar_sections';
const MAX_RECENT   = 10;

export const [openRepos,         setOpenRepos]         = createSignal<ManagedRepo[]>([]);
export const [activeRepoId,      setActiveRepoId]      = createSignal<string | null>(null);
export const [selectedCommitSha, setSelectedCommitSha] = createSignal<string | null>(null);
export const [selectedFilePath,  setSelectedFilePath]  = createSignal<string | null>(null);
export const [diffMode,          setDiffMode]          = createSignal<DiffMode>('inline');
export const [blameOn,           setBlameOn]           = createSignal(false);
export const [commitFilter,      setCommitFilter]      = createSignal('');
export const [commitScope,       setCommitScope]       = createSignal<CommitScope>('all');
export const [commitCount,       setCommitCount]       = createSignal(0);
export const [sidebarSections,   setSidebarSections]   = createSignal<SidebarSections>({
  local: true, remotes: true, prs: false, tags: false,
  stash: false, worktrees: false, submodules: false,
});
export const [commitDraft,       setCommitDraft]       = createSignal<CommitDraft>({
  template: 'conventional', type: 'feat', scope: '',
  emoji: '✨', subject: '', body: '', push: false,
});
export const [bisect,            setBisect]            = createSignal<BisectState>({
  active: false, good: '', bad: '', current: '', total: 0, remaining: 0,
});

export const getActiveRepo = (): ManagedRepo | null => {
  const id = activeRepoId();
  return openRepos().find(r => r.id === id) ?? null;
};

export function toggleSidebarSection(key: keyof SidebarSections) {
  const next = { ...sidebarSections(), [key]: !sidebarSections()[key] };
  setSidebarSections(next);
  try { localStorage.setItem(SECTIONS_KEY, JSON.stringify(next)); } catch {}
}

export function loadRecentRepos(): Array<{ path: string; name: string }> {
  try {
    const stored = localStorage.getItem(RECENT_KEY);
    return stored ? JSON.parse(stored) : [];
  } catch { return []; }
}

function saveRecentRepo(repo: ManagedRepo) {
  try {
    const filtered = loadRecentRepos().filter(r => r.path !== repo.path);
    localStorage.setItem(RECENT_KEY, JSON.stringify(
      [{ path: repo.path, name: repo.name }, ...filtered].slice(0, MAX_RECENT)
    ));
  } catch {}
}

export async function initRepos(): Promise<void> {
  try {
    const repos = await invoke<ManagedRepo[]>('cmd_list_open_repos');
    setOpenRepos(repos);
    if (repos.length > 0) {
      try {
        const active = await invoke<ManagedRepo>('cmd_get_active_repo');
        setActiveRepoId(active.id);
      } catch { setActiveRepoId(repos[0].id); }
    }
  } catch {}
  try {
    const saved = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '{}');
    setSidebarSections(prev => ({ ...prev, ...saved }));
  } catch {}
}

export async function openRepo(path: string): Promise<ManagedRepo> {
  let repo: ManagedRepo;
  try {
    repo = await invoke<ManagedRepo>('cmd_register_repo', { path });
  } catch (e: any) {
    const msg = typeof e === 'string' ? e : (e?.message ?? String(e));
    throw new Error(msg || 'Failed to open repository');
  }
  setOpenRepos(prev => {
    const exists = prev.find(r => r.id === repo.id);
    return exists ? prev.map(r => r.id === repo.id ? repo : r) : [...prev, repo];
  });
  setActiveRepoId(repo.id);
  setSelectedCommitSha(null);
  setSelectedFilePath(null);
  saveRecentRepo(repo);
  return repo;
}

export async function closeRepo(repoId: string): Promise<void> {
  await invoke('cmd_close_repo', { repoId });
  const remaining = openRepos().filter(r => r.id !== repoId);
  if (activeRepoId() === repoId) {
    setActiveRepoId(remaining[0]?.id ?? null);
    setSelectedCommitSha(null);
    setSelectedFilePath(null);
  }
  setOpenRepos(remaining);
}

export function switchRepo(repoId: string): void {
  setActiveRepoId(repoId);
  setSelectedCommitSha(null);
  setSelectedFilePath(null);
  setCommitFilter('');
  invoke('cmd_set_active_repo', { repoId }).catch(() => {});
}

export async function refreshRepoStatus(repoId: string): Promise<void> {
  const updated = await invoke<ManagedRepo>('cmd_refresh_repo_status', { repoId });
  setOpenRepos(prev => prev.map(r => r.id === repoId ? updated : r));
}
