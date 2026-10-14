// Pull request of each branch of the active repository, for the pills in the sidebar and the
// graph. Loaded when the repository changes (backend cache) and from the service after a fetch.
import { createEffect, createRoot, createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { activeRepoId, getActiveRepo } from './repoStore';
import { findHostedRemote } from './hostingStore';
import { accountArgs, type RemoteRepoRef } from '../utils/shellUtils';
import { pillReload, repoTarget, type BranchPr } from '../utils/hosting';
import type { BranchInfo } from '../types';

interface PillState {
  repoId: string;
  remote: RemoteRepoRef;
  byBranch: Map<string, BranchPr>;
}

const [pills, setPills] = createSignal<PillState | null>(null);

let seq = 0;

export async function loadBranchPrs(repoId: string, refresh: boolean): Promise<void> {
  const mine = ++seq;
  const remote = await findHostedRemote(repoId);
  const authed = remote ? await invoke<boolean>('cmd_is_provider_authenticated', accountArgs(remote)).catch(() => false) : false;
  if (!remote || !authed) {
    if (mine === seq) setPills(null);
    return;
  }
  try {
    const branches = (await invoke<BranchInfo[]>('cmd_list_branches', { repoId }).catch(() => [] as BranchInfo[]))
      .filter(b => b.is_local).map(b => b.name);
    const list = await invoke<BranchPr[]>('cmd_branch_prs', { target: repoTarget(remote), branches, refresh });
    // A newer load (another repository, a later fetch) wins.
    if (mine !== seq || activeRepoId() !== repoId) return;
    setPills({ repoId, remote, byBranch: new Map(list.map(p => [p.branch, p])) });
  } catch {
    if (mine === seq) setPills(null);
  }
}

createRoot(() => {
  let last: { repoId: string | null; lastFetch: number | null } | null = null;
  createEffect(() => {
    const next = { repoId: activeRepoId(), lastFetch: getActiveRepo()?.last_fetch ?? null };
    const action = pillReload(last, next);
    last = next;
    if (action === 'none') {
      if (!next.repoId) setPills(null);
      return;
    }
    if (pills()?.repoId !== next.repoId) setPills(null);
    void loadBranchPrs(next.repoId!, action === 'refresh');
  });
});

/** Reloads the pills from the service (after a pull request was created, merged or closed here). */
export function invalidateBranchPrs(): void {
  const id = activeRepoId();
  if (id) void loadBranchPrs(id, true);
}

/** The pull request of `branch` in the active repository, if any. */
export function branchPr(branch: string): BranchPr | null {
  const p = pills();
  return p && p.repoId === activeRepoId() ? p.byBranch.get(branch) ?? null : null;
}

export function pillRemote(): { repoId: string; remote: RemoteRepoRef } | null {
  const p = pills();
  return p ? { repoId: p.repoId, remote: p.remote } : null;
}
