// Repository management view state: favorites and project folders (UI preferences, kept in
// localStorage like the recent list), scan results, workspaces and lazily computed summaries.
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { dedupeByPath, pathKey } from '../utils/shellUtils';
import type { LibraryRepo, RepoSummary } from '../utils/repoManagement';

const FAVORITES_KEY = 'gitsu_favorite_repos';
const FOLDERS_KEY = 'gitsu_project_folders';
const SCANS_KEY = 'gitsu_project_scans';

export interface FolderScan {
  folder: string;
  repos: LibraryRepo[];
  truncated: boolean;
  error: string | null;
  scanned_at: number;
}

export interface WorkspaceRepo { path: string; name: string; color: string; added_at: number }
export interface Workspace {
  id: string;
  name: string;
  repos: WorkspaceRepo[];
  color: string | null;
  icon: string | null;
  created_at: number;
  updated_at: number;
}

function load<T>(key: string, fallback: T, valid: (v: unknown) => boolean): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null');
    return valid(v) ? (v as T) : fallback;
  } catch { return fallback; }
}

function save(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

const isRepoList = (v: unknown) => Array.isArray(v) && v.every(r => r && typeof r.path === 'string' && typeof r.name === 'string');

// ── Favorites ────────────────────────────────────────────────────────────────

const [favorites, setFavorites] = createSignal<LibraryRepo[]>(load(FAVORITES_KEY, [], isRepoList));
export { favorites };

export function isFavorite(path: string): boolean {
  return favorites().some(f => pathKey(f.path) === pathKey(path));
}

export function toggleFavorite(repo: LibraryRepo): void {
  const next = isFavorite(repo.path)
    ? favorites().filter(f => pathKey(f.path) !== pathKey(repo.path))
    : dedupeByPath([...favorites(), { path: repo.path, name: repo.name }]);
  setFavorites(next);
  save(FAVORITES_KEY, next);
}

// ── Project folders ──────────────────────────────────────────────────────────

const [projectFolders, setProjectFolders] = createSignal<string[]>(
  load(FOLDERS_KEY, [], v => Array.isArray(v) && v.every(f => typeof f === 'string')),
);
const [folderScans, setFolderScans] = createSignal<FolderScan[]>(load(SCANS_KEY, [], v => Array.isArray(v)));
const [scanning, setScanning] = createSignal<string | null>(null);
export { projectFolders, folderScans, scanning };

export function addProjectFolder(folder: string): void {
  const f = folder.trim();
  if (!f || projectFolders().some(p => pathKey(p) === pathKey(f))) return;
  const next = [...projectFolders(), f];
  setProjectFolders(next);
  save(FOLDERS_KEY, next);
}

export function removeProjectFolder(folder: string): void {
  const next = projectFolders().filter(p => pathKey(p) !== pathKey(folder));
  setProjectFolders(next);
  save(FOLDERS_KEY, next);
  const scans = folderScans().filter(s => pathKey(s.folder) !== pathKey(folder));
  setFolderScans(scans);
  save(SCANS_KEY, scans);
}

/** A scan asked for while one runs (a folder added meanwhile): run once it ends; true = refresh. */
let pendingScan: boolean | null = null;

/**
 * Scans the project folders (backend cache unless `refresh`); one scan at a time, a request
 * during a scan runs right after it (the folders may have changed).
 */
export async function scanProjectFolders(refresh: boolean): Promise<void> {
  if (projectFolders().length === 0) return;
  if (scanning()) {
    pendingScan = (pendingScan ?? false) || refresh;
    return;
  }
  const id = crypto.randomUUID();
  setScanning(id);
  try {
    const scans = await invoke<FolderScan[]>('cmd_scan_project_folders', { folders: projectFolders(), refresh, scanId: id });
    // Keep only folders still configured (one may have been removed during the scan).
    const keep = scans.filter(s => projectFolders().some(p => pathKey(p) === pathKey(s.folder)));
    setFolderScans(keep);
    save(SCANS_KEY, keep);
  } finally {
    setScanning(null);
  }
  if (pendingScan !== null) {
    const next = pendingScan;
    pendingScan = null;
    await scanProjectFolders(next);
  }
}

export function cancelScan(): void {
  pendingScan = null;
  const id = scanning();
  if (id) invoke('cmd_cancel_scan', { scanId: id }).catch(() => {});
}

// ── Workspaces ───────────────────────────────────────────────────────────────

const [workspaces, setWorkspaces] = createSignal<Workspace[]>([]);
export { workspaces };

export async function loadWorkspaces(): Promise<void> {
  setWorkspaces(await invoke<Workspace[]>('cmd_list_workspaces'));
}

/** Set by "New workspace…" outside the management view, which then opens its editor. */
export const [workspaceEditorRequested, setWorkspaceEditorRequested] = createSignal(false);

// ── Summaries (lazy, bounded concurrency) ────────────────────────────────────

const MAX_CONCURRENT = 3;
const [summaries, setSummaries] = createSignal<Record<string, RepoSummary | undefined>>({});
export { summaries };
const queued = new Set<string>();
const queue: string[] = [];
let active = 0;

function pump(): void {
  while (active < MAX_CONCURRENT && queue.length) {
    const path = queue.shift()!;
    active++;
    invoke<RepoSummary>('cmd_repo_summary', { path })
      .then(s => setSummaries(prev => ({ ...prev, [pathKey(path)]: s })))
      // A moved or deleted folder is recorded as unavailable, so nothing waits for it forever.
      .catch(() => setSummaries(prev => ({ ...prev, [pathKey(path)]: { path, available: false, branch: '', dirty: false, changes: 0, ahead: 0, behind: 0, last_fetch: null } })))
      .finally(() => {
        active--;
        queued.delete(pathKey(path));
        pump();
      });
  }
}

/** Computes the summary of `path` unless known (or `force`); at most 3 run at once. */
export function requestSummary(path: string, force = false): void {
  const key = pathKey(path);
  if (queued.has(key) || (!force && summaries()[key])) return;
  queued.add(key);
  queue.push(path);
  pump();
}

export function summaryOf(path: string): RepoSummary | undefined {
  return summaries()[pathKey(path)];
}

// ── View ─────────────────────────────────────────────────────────────────────

/** The full-screen repository management view is shown instead of the repository. */
export const [managementOpen, setManagementOpen] = createSignal(false);
