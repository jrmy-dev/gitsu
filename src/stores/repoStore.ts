import { createEffect, createSignal, onCleanup, untrack } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { errorMessage } from '../utils/errorHandler';
import { dedupeByPath, pathKey } from '../utils/shellUtils';
import type { AuthorInfo } from '../types';
import { confirm } from '../components/ConfirmDialog';
import { maximizedState, parseHiddenSections, toggleHiddenSection, type SidebarSectionKey } from '../utils/sidebarSections';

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
  /** Changes when changed files are edited, swapped or restaged (see `repoStatusChanged`). */
  content_key?:     string;
  /** User-chosen tab label (persisted by the backend), shown instead of `name`. */
  alias?:           string | null;
  /** Shared git dir: equal for a repository and its linked worktrees ('' until checked). */
  common_dir?:      string;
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
  /** Appended as `Co-authored-by:` trailers. */
  coAuthors?: AuthorInfo[];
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
  lfs:        boolean;
  gitflow?:   boolean;
}

const RECENT_KEY   = 'gitsu_recent_repos';
const SECTIONS_KEY = 'gitsu_sidebar_sections';
const HIDDEN_SECTIONS_KEY = 'gitsu_sidebar_hidden_sections';
const MAX_RECENT   = 10;

export const [openRepos,         setOpenRepos]         = createSignal<ManagedRepo[]>([]);
export const [activeRepoId,      setActiveRepoId]      = createSignal<string | null>(null);
export const [selectedCommitSha, setSelectedCommitSha] = createSignal<string | null>(null);
export const [selectedFilePath,  setSelectedFilePath]  = createSignal<string | null>(null);
export const [diffMode,          setDiffMode]          = createSignal<DiffMode>('inline');
export const [blameOn,           setBlameOn]           = createSignal(false);
export const [commitFilter,      setCommitFilter]      = createSignal('');
export const [commitScope,       setCommitScope]       = createSignal<CommitScope>('all');
export const [commitCount,       setCommitCount]       = createSignal<number | null>(0);
export const [sidebarSections,   setSidebarSections]   = createSignal<SidebarSections>({
  local: true, remotes: true, prs: false, tags: false,
  stash: false, worktrees: false, submodules: false, lfs: false,
});
export const [commitDraft,       setCommitDraft]       = createSignal<CommitDraft>({
  template: 'conventional', type: 'feat', scope: '',
  emoji: '✨', subject: '', body: '', push: false,
});
export const [bisect,            setBisect]            = createSignal<BisectState>({
  active: false, good: '', bad: '', current: '', total: 0, remaining: 0,
});

/** Id of the repository whose history failed to load, so other panels can say why they are inert. */
export const [unreadableRepoId, setUnreadableRepoId] = createSignal<string | null>(null);

/** Publishes `failed` as the unreadable state of `repoId` while the calling component lives. */
export function trackUnreadableRepo(repoId: () => string | null, failed: () => boolean): void {
  createEffect(() => {
    const id = repoId();
    setUnreadableRepoId(id && failed() ? id : null);
  });
  onCleanup(() => {
    // Another graph may have taken over the signal for a different repository.
    if (unreadableRepoId() === untrack(repoId)) setUnreadableRepoId(null);
  });
}

// Bumped after any operation that mutates the repo (commit, checkout, stash...)
// or when the window regains focus — every view that shows repo data tracks it.
export const [repoVersion, setRepoVersion] = createSignal(0);

export function notifyRepoChanged(): void {
  setRepoVersion(v => v + 1);
  const id = activeRepoId();
  if (id) refreshRepoStatus(id).catch(() => {});
}

/**
 * Views with unsaved work in the active repository (the file editor) answer whether it may be
 * left: true / false right away, or a promise when the user has to confirm.
 */
let repoLeaveGuard: (() => boolean | Promise<boolean>) | null = null;

export function setRepoLeaveGuard(fn: (() => boolean | Promise<boolean>) | null): void {
  repoLeaveGuard = fn;
}

/** Runs `then` once the active repository may be left (at once when nothing is unsaved). */
function whenRepoLeft(then: () => void): Promise<boolean> {
  const ok = repoLeaveGuard ? repoLeaveGuard() : true;
  if (ok === true) { then(); return Promise.resolve(true); }
  if (ok === false) return Promise.resolve(false);
  return ok.then(yes => { if (yes) then(); return yes; }, () => false);
}

export async function mayLeaveActiveRepo(): Promise<boolean> {
  return repoLeaveGuard ? repoLeaveGuard() : true;
}

/** What `guardWindowClose` needs from the Tauri window. */
export interface CloseRequestSource {
  onCloseRequested(handler: (e: { preventDefault(): void }) => void | Promise<void>): Promise<() => void>;
}

/** Closing the window asks before discarding unsaved editor changes, like leaving the repository. */
export function guardWindowClose(win: CloseRequestSource): Promise<() => void> {
  return win.onCloseRequested(async (e) => {
    if (!(await mayLeaveActiveRepo().catch(() => true))) e.preventDefault();
  });
}

export const getActiveRepo = (): ManagedRepo | null => {
  const id = activeRepoId();
  return openRepos().find(r => r.id === id) ?? null;
};

function saveSections(next: SidebarSections) {
  try { localStorage.setItem(SECTIONS_KEY, JSON.stringify(next)); } catch {}
}

export function toggleSidebarSection(key: keyof SidebarSections) {
  const maximized = maximizedSection();
  const next = { ...sidebarSections(), [key]: !sidebarSections()[key] };
  setSidebarSections(next);
  if (maximized === null) {
    saveSections(next);
  } else if (key !== maximized) {
    // Another section was opened by hand: the maximize is over and this layout is the user's.
    sectionsBeforeMaximize = null;
    setMaximizedSection(null);
    saveSections(next);
  }
  // The maximized header itself is clicked twice by a double-click: nothing to keep, nothing saved.
}

export const [hiddenSections, setHiddenSections] = createSignal<SidebarSectionKey[]>([]);
/** The section shown alone after a double-click on its header; null when none. Not persisted. */
export const [maximizedSection, setMaximizedSection] = createSignal<SidebarSectionKey | null>(null);
// A double-click is two clicks first: those toggle the section twice, so the saved layout stays valid.
let sectionsBeforeMaximize: SidebarSections | null = null;

export function toggleSectionVisibility(key: SidebarSectionKey) {
  const next = toggleHiddenSection(hiddenSections(), key);
  setHiddenSections(next);
  try { localStorage.setItem(HIDDEN_SECTIONS_KEY, JSON.stringify(next)); } catch {}
}

/** Double-click on a section header: that section alone is open; again, the previous layout is back. */
export function toggleMaximizeSection(key: SidebarSectionKey) {
  if (maximizedSection() === key && sectionsBeforeMaximize) {
    setSidebarSections(sectionsBeforeMaximize);
    saveSections(sectionsBeforeMaximize);
    sectionsBeforeMaximize = null;
    setMaximizedSection(null);
    return;
  }
  sectionsBeforeMaximize ??= sidebarSections();
  setSidebarSections(maximizedState(sidebarSections(), key) as SidebarSections);
  setMaximizedSection(key);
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

export function removeRecentRepo(path: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(loadRecentRepos().filter(r => pathKey(r.path) !== pathKey(path))));
  } catch {}
}

/** Replaces the checked tab in place (tab order never changes); unknown ids are ignored. */
export function applyCheckedRepo(list: readonly ManagedRepo[], checked: ManagedRepo): ManagedRepo[] {
  return list.map(r => (r.id === checked.id ? checked : r));
}

export async function initRepos(): Promise<void> {
  try {
    const saved = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '{}');
    setSidebarSections(prev => ({ ...prev, ...saved }));
  } catch {}
  try { setHiddenSections(parseHiddenSections(JSON.parse(localStorage.getItem(HIDDEN_SECTIONS_KEY) ?? '[]'))); } catch {}

  // Restored tabs start unchecked (no branch, no common git dir for worktree grouping); the
  // backend checks them in the background and emits each result. Listen before listing so
  // no result is missed, and keep results that arrive before the list over its older copy.
  const checked = new Map<string, ManagedRepo>();
  let listed = false;
  try {
    await listen<ManagedRepo>('repo-checked', ({ payload }) => {
      if (listed) setOpenRepos(prev => applyCheckedRepo(prev, payload));
      else checked.set(payload.id, payload);
    });
  } catch {}

  // The backend persists open tabs (open_repos.json) and restores them at startup;
  // it is the single source of truth, so closed tabs never come back.
  let repos: ManagedRepo[] = [];
  try {
    repos = await invoke<ManagedRepo[]>('cmd_list_open_repos');
  } catch {}
  repos = repos.map(r => checked.get(r.id) ?? r);
  listed = true;
  setOpenRepos(repos);
  if (repos.length === 0) return;

  let activeId: string | null = null;
  try {
    const active = await invoke<ManagedRepo>('cmd_get_active_repo');
    if (repos.some(r => r.id === active.id)) activeId = active.id;
  } catch {}
  activeId ??= repos[0].id;
  setActiveRepoId(activeId);
  invoke('cmd_set_active_repo', { repoId: activeId }).catch(() => {});
}

/** `\\wsl$\<distro>\…` or `\\wsl.localhost\<distro>\…` (either slash, optional `\\?\UNC\`). */
export function isWslPath(path: string): boolean {
  return /^(\\\\|\/\/)(\?[\\/]UNC[\\/])?wsl(\$|\.localhost)[\\/]/i.test(path.trim());
}

/** libgit2 refused the folder because another user owns it (WSL, shared drives). */
export function isOwnershipError(message: string): boolean {
  return /not owned by current user/i.test(message);
}

/** Asks whether to trust a repository owned by another user, and records it (safe.directory). */
async function trustAndRetry(path: string, message: string): Promise<ManagedRepo | null> {
  const wsl = isWslPath(path);
  const ok = await confirm({
    title: 'Trust this repository?',
    // What happens, then the risk as a second, quieter paragraph.
    message: `${wsl ? 'This repository is inside a WSL distribution and belongs to its Linux user' : 'This folder belongs to another user'}, so Git refuses to open it until you trust it. Trusting adds this folder to safe.directory in your global Git config.\nOnly trust repositories whose content you trust: their configuration can run commands.`,
    detail: path,
    confirmLabel: 'Trust and open',
    warn: true,
  });
  if (!ok) return null;
  await invoke('cmd_trust_repo_path', { path });
  return invoke<ManagedRepo>('cmd_register_repo', { path });
}

export async function openRepo(path: string): Promise<ManagedRepo> {
  let repo: ManagedRepo;
  try {
    repo = await invoke<ManagedRepo>('cmd_register_repo', { path });
  } catch (e) {
    const message = errorMessage(e, 'Failed to open repository');
    if (!isOwnershipError(message)) throw new Error(message);
    let trusted: ManagedRepo | null;
    try {
      trusted = await trustAndRetry(path, message);
    } catch (err) {
      throw new Error(errorMessage(err, 'Could not trust the repository'));
    }
    if (!trusted) throw new Error(message);
    repo = trusted;
  }
  setOpenRepos(prev => {
    const exists = prev.find(r => r.id === repo.id);
    return exists ? prev.map(r => r.id === repo.id ? repo : r) : [...prev, repo];
  });
  saveRecentRepo(repo);
  // Kept unsaved edits: the repository is open in a background tab.
  if (repo.id !== activeRepoId()) {
    await whenRepoLeft(() => {
      setActiveRepoId(repo.id);
      setSelectedCommitSha(null);
      setSelectedFilePath(null);
    });
  }
  return repo;
}

/** Shows a repository the backend already registered (clone, command line) as the active tab. */
export function adoptRepo(repo: ManagedRepo): void {
  setOpenRepos(prev => (prev.some(r => r.id === repo.id) ? prev.map(r => (r.id === repo.id ? repo : r)) : [...prev, repo]));
  setActiveRepoId(repo.id);
  setSelectedCommitSha(null);
  setSelectedFilePath(null);
  saveRecentRepo(repo);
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
}

/** Activates a tab; false when the user kept unsaved edits of the current one instead. */
export function switchRepo(repoId: string): Promise<boolean> {
  if (repoId === activeRepoId()) return Promise.resolve(true);
  return whenRepoLeft(() => {
    setActiveRepoId(repoId);
    setSelectedCommitSha(null);
    setSelectedFilePath(null);
    setCommitFilter('');
    invoke('cmd_set_active_repo', { repoId }).catch(() => {});
  });
}

export async function refreshRepoStatus(repoId: string): Promise<void> {
  const updated = await invoke<ManagedRepo>('cmd_refresh_repo_status', { repoId });
  setOpenRepos(prev => prev.map(r => r.id === repoId ? updated : r));
}
