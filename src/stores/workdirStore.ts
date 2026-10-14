import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import type { FileChange, StatusInfo } from '../types';
import { parseUnifiedDiff, type FileDiff } from '../utils/diffParser';
import type { WorkdirStatus } from '../utils/fileStatus';
import { setSelectedCommitSha, setSelectedFilePath } from './repoStore';

export type WorkdirSide = 'staged' | 'unstaged' | 'conflicted';

export interface WorkdirEntry {
  path:   string;
  side:   WorkdirSide;
  status: WorkdirStatus;
  /** Stored through Git LFS. */
  lfs?:   boolean;
  /** Executable-bit change on this side: old and new mode (octal 100644 / 100755). */
  mode?:  { old: number; new: number };
}

export interface WorkdirSnapshot {
  staged:     WorkdirEntry[];
  /** Tracked modifications followed by untracked files. */
  unstaged:   WorkdirEntry[];
  conflicted: WorkdirEntry[];
  /** Mode changes listed on Windows with core.fileMode on: probably spurious. */
  filemodeWarning?: boolean;
}

/** Which list the selected working-tree file was picked from (drives stage vs unstage actions). */
export const [selectedFileSide, setSelectedFileSide] = createSignal<WorkdirSide>('unstaged');

export const WIP_SHA = 'WIP';

export function selectWorkdirFile(path: string, side: WorkdirSide): void {
  setSelectedFileSide(side);
  setSelectedCommitSha(WIP_SHA);
  setSelectedFilePath(path);
}

export function toSnapshot(status: StatusInfo): WorkdirSnapshot {
  const conflictedPaths = (status.conflicted ?? [])
    .map(c => (typeof c === 'string' ? c : c?.path))
    .filter((p): p is string => !!p);
  const conflictSet = new Set(conflictedPaths);
  const lfs = new Set(status.lfs ?? []);
  const modes = new Map((status.mode_changes ?? []).map(m => [`${m.staged ? 'staged' : 'unstaged'}:${m.path}`, { old: m.old_mode, new: m.new_mode }]));
  const tracked = (list: FileChange[] | undefined, side: WorkdirSide): WorkdirEntry[] =>
    (list ?? [])
      .filter(f => !conflictSet.has(f.path))
      .map(f => {
        const mode = modes.get(`${side}:${f.path}`);
        return { path: f.path, side, status: f.status, lfs: lfs.has(f.path), ...(mode ? { mode } : {}) };
      });
  return {
    staged: tracked(status.staged, 'staged'),
    unstaged: [
      ...tracked(status.unstaged, 'unstaged'),
      ...(status.untracked ?? [])
        .filter(p => !conflictSet.has(p))
        .map(p => ({ path: p, side: 'unstaged' as const, status: 'Untracked' as const, lfs: lfs.has(p) })),
    ],
    conflicted: conflictedPaths.map(p => ({ path: p, side: 'conflicted' as const, status: 'Conflicted' as const, lfs: lfs.has(p) })),
    ...(status.filemode_warning ? { filemodeWarning: true } : {}),
  };
}

// Staging and Diff both need the same status/diff for a given repo version; share
// one in-flight request instead of hitting git twice per refresh.
let statusCache: { key: string; promise: Promise<WorkdirSnapshot> } | null = null;
let diffCache:   { key: string; promise: Promise<Map<string, FileDiff>> } | null = null;

export function fetchWorkdirStatus(repoId: string, version: number): Promise<WorkdirSnapshot> {
  const key = `${repoId}:${version}`;
  if (statusCache?.key === key) return statusCache.promise;
  const promise = invoke<StatusInfo>('cmd_get_status', { repoId }).then(toSnapshot);
  statusCache = { key, promise };
  promise.catch(() => { if (statusCache?.promise === promise) statusCache = null; });
  return promise;
}

export function fetchWorkdirDiff(repoId: string, version: number): Promise<Map<string, FileDiff>> {
  const key = `${repoId}:${version}`;
  if (diffCache?.key === key) return diffCache.promise;
  const promise = invoke<string>('cmd_get_workdir_diff', { repoId }).then(text => {
    const map = new Map<string, FileDiff>();
    for (const f of parseUnifiedDiff(text)) {
      map.set(f.path, f);
      if (f.oldPath && f.oldPath !== f.path && !map.has(f.oldPath)) map.set(f.oldPath, f);
    }
    return map;
  });
  diffCache = { key, promise };
  promise.catch(() => { if (diffCache?.promise === promise) diffCache = null; });
  return promise;
}
