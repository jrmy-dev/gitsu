import { createSignal, createEffect } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { activeRepoId } from '../stores/repoStore';
import type { CommitGraph, BranchInfo, StatusInfo } from '../types';

export interface ActiveRepoState {
  commitGraph: CommitGraph | null;
  branches: BranchInfo[];
  status: StatusInfo | null;
  loading: boolean;
  error: string | null;
}

const DEFAULT_STATE: ActiveRepoState = {
  commitGraph: null,
  branches: [],
  status: null,
  loading: false,
  error: null,
};

export function useActiveRepo() {
  const [state, setState] = createSignal<ActiveRepoState>(DEFAULT_STATE);
  // Separate signal so setState inside the effect doesn't re-trigger it
  const [refreshKey, setRefreshKey] = createSignal(0);

  const bump = () => setRefreshKey(k => k + 1);

  createEffect(async () => {
    const repoId = activeRepoId();
    const _key = refreshKey(); // tracked; bump() re-runs this effect

    if (!repoId) {
      setState(DEFAULT_STATE);
      return;
    }

    setState(s => ({ ...s, loading: true, error: null }));

    try {
      const [commitGraph, branches, status] = await Promise.all([
        invoke<CommitGraph>('cmd_get_commit_graph', { repoId, maxCount: 10000 }),
        invoke<BranchInfo[]>('cmd_list_branches', { repoId }),
        invoke<StatusInfo>('cmd_get_status', { repoId }),
      ]);

      setState(s => ({ ...s, commitGraph, branches, status, loading: false }));
    } catch (e) {
      setState(s => ({ ...s, loading: false, error: String(e) }));
    }
  });

  return { state, bump, refreshKey };
}
