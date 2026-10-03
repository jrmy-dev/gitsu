import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { errorMessage } from '../utils/errorHandler';
import { dedupeByPath, pathKey } from '../utils/shellUtils';

export interface ManagedRepo {
  id:               string;
  path:             string;
  name:             string;
  branch:           string;
  is_dirty:         boolean;
  staged_count:     number;
  unstaged_count:   number;
  /** Untracked files (not part of unstaged_count). */
  untracked_count?: number;
  /** Conflicted files (not part of unstaged_count). */
  conflicted_count?: number;
  ahead:            number;
  behind:           number;
  last_fetch:       number | null;
  opened_at:        number;
  last_accessed_at: number;
  /** The folder was unavailable (deleted, unmounted, no longer a repo) at the last check. */
  missing?:         boolean;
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
  /** Conventional "type!:" marker. */
  breaking?: boolean;
}

export interface BisectState {
  active:    boolean;
  good:      string;
  bad:       string;
  current:   string;
  total:     number;
  remaining: number;
  /** First bad commit once the bisect has converged (banner shows it until dismissed). */
  result?:   string | null;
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

// Bumped after any operation that mutates the repo (commit, checkout, stash...)
// or when the window regains focus — every view that shows repo data tracks it.
export const [repoVersion, setRepoVersion] = createSignal(0);

export function notifyRepoChanged(): void {
  setRepoVersion(v => v + 1);
  const id = activeRepoId();
  if (id) refreshRepoStatus(id).catch(() => {});
}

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
    const list: Array<{ path: string; name: string }> = stored ? JSON.parse(stored) : [];
    if (!Array.isArray(list)) return [];
    // Older versions stored the same folder with different separators (C:/ vs C:\).
    const unique = dedupeByPath(list.filter(r => r && typeof r.path === 'string'));
    if (unique.length !== list.length) localStorage.setItem(RECENT_KEY, JSON.stringify(unique));
    return unique;
  } catch { return []; }
}

function saveRecentRepo(repo: ManagedRepo) {
  try {
    const filtered = loadRecentRepos().filter(r => pathKey(r.path) !== pathKey(repo.path));
    localStorage.setItem(RECENT_KEY, JSON.stringify(
      [{ path: repo.path, name: repo.name }, ...filtered].slice(0, MAX_RECENT)
    ));
  } catch {}
}

const SESSION_KEY = 'gitsu_session_repos';

/** Remembers which repos are open (and which is active) so a restart can restore them. */
function saveSession() {
  try {
    const active = getActiveRepo()?.path ?? null;
    localStorage.setItem(SESSION_KEY, JSON.stringify({ paths: openRepos().map(r => r.path), active }));
  } catch {}
}

function loadSession(): { paths: string[]; active: string | null } {
  try {
    const raw = JSON.parse(localStorage.getItem(SESSION_KEY) ?? '{}');
    return {
      paths: Array.isArray(raw.paths) ? raw.paths.filter((p: unknown) => typeof p === 'string') : [],
      active: typeof raw.active === 'string' ? raw.active : null,
    };
  } catch { return { paths: [], active: null }; }
}

export function removeRecentRepo(path: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(loadRecentRepos().filter(r => pathKey(r.path) !== pathKey(path))));
  } catch {}
}

export async function initRepos(): Promise<void> {
  try {
    const saved = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '{}');
    setSidebarSections(prev => ({ ...prev, ...saved }));
  } catch {}

  // The backend restores the repos that were open last session; if it doesn't (older
  // backend, or its state file was lost) fall back to the paths remembered locally.
  let repos: ManagedRepo[] = [];
  try {
    repos = await invoke<ManagedRepo[]>('cmd_list_open_repos');
  } catch {}

  const session = loadSession();
  if (repos.length === 0 && session.paths.length > 0) {
    for (const path of session.paths) {
      try {
        const repo = await invoke<ManagedRepo>('cmd_register_repo', { path });
        if (!repos.some(r => r.id === repo.id)) repos.push(repo);
      } catch {
        // Moved or deleted since last session — skip silently.
      }
    }
  }
  setOpenRepos(repos);
  if (repos.length === 0) return;

  let activeId: string | null = null;
  try {
    const active = await invoke<ManagedRepo>('cmd_get_active_repo');
    if (repos.some(r => r.id === active.id)) activeId = active.id;
  } catch {}
  if (!activeId && session.active) activeId = repos.find(r => r.path === session.active)?.id ?? null;
  activeId ??= repos[0].id;
  setActiveRepoId(activeId);
  invoke('cmd_set_active_repo', { repoId: activeId }).catch(() => {});
  saveSession();
}

export async function openRepo(path: string): Promise<ManagedRepo> {
  let repo: ManagedRepo;
  try {
    repo = await invoke<ManagedRepo>('cmd_register_repo', { path });
  } catch (e) {
    throw new Error(errorMessage(e, 'Failed to open repository'));
  }
  setOpenRepos(prev => {
    const exists = prev.find(r => r.id === repo.id);
    return exists ? prev.map(r => r.id === repo.id ? repo : r) : [...prev, repo];
  });
  setActiveRepoId(repo.id);
  setSelectedCommitSha(null);
  setSelectedFilePath(null);
  saveRecentRepo(repo);
  saveSession();
  return repo;
}

export async function closeRepo(repoId: string): Promise<void> {
  await invoke('cmd_close_repo', { repoId });
  const remaining = openRepos().filter(r => r.id !== repoId);
  if (activeRepoId() === repoId) {
    const next = remaining[0]?.id ?? null;
    setActiveRepoId(next);
    setSelectedCommitSha(null);
    setSelectedFilePath(null);
    if (next) invoke('cmd_set_active_repo', { repoId: next }).catch(() => {});
  }
  setOpenRepos(remaining);
  saveSession();
}

export function switchRepo(repoId: string): void {
  setActiveRepoId(repoId);
  setSelectedCommitSha(null);
  setSelectedFilePath(null);
  setCommitFilter('');
  invoke('cmd_set_active_repo', { repoId }).catch(() => {});
  saveSession();
}

export async function refreshRepoStatus(repoId: string): Promise<void> {
  const updated = await invoke<ManagedRepo>('cmd_refresh_repo_status', { repoId });
  setOpenRepos(prev => prev.map(r => r.id === repoId ? updated : r));
}
