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
}

export interface WorkdirSnapshot {
  staged:     WorkdirEntry[];
  /** Tracked modifications followed by untracked files. */
  unstaged:   WorkdirEntry[];
  conflicted: WorkdirEntry[];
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
  const tracked = (list: FileChange[] | undefined, side: WorkdirSide): WorkdirEntry[] =>
    (list ?? [])
      .filter(f => !conflictSet.has(f.path))
      .map(f => ({ path: f.path, side, status: f.status }));
  return {
    staged: tracked(status.staged, 'staged'),
    unstaged: [
      ...tracked(status.unstaged, 'unstaged'),
      ...(status.untracked ?? [])
        .filter(p => !conflictSet.has(p))
        .map(p => ({ path: p, side: 'unstaged' as const, status: 'Untracked' as const })),
    ],
    conflicted: conflictedPaths.map(p => ({ path: p, side: 'conflicted' as const, status: 'Conflicted' as const })),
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
