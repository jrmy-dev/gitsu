import { createResource, createRoot } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { getActiveRepo, repoVersion } from './repoStore';
import { isDetachedBranch } from '../utils/refNames';
import type { BranchInfo } from '../types';

/**
 * What the branch list says about HEAD in the active repository. Tagged with the repository id
 * so a tab switch never shows the previous repository's answer.
 */
const headOfActive = createRoot(() => {
  const [info] = createResource(
    () => {
      const r = getActiveRepo();
      return r && !r.missing ? { id: r.id, v: repoVersion(), branch: r.branch } : undefined;
    },
    ({ id }) => invoke<BranchInfo[] | null>('cmd_list_branches', { repoId: id })
      .then(l => ({ id, list: Array.isArray(l) ? l : null }), () => ({ id, list: null })),
  );
  return () => {
    const h = info.latest;
    return h && h.id === getActiveRepo()?.id ? h : null;
  };
});

/**
 * False on an unborn branch (a new repository, or an orphan checkout): no branch of the list is
 * HEAD while HEAD is not detached. Null while unknown.
 */
export const hasCommits = (): boolean | null => {
  const h = headOfActive();
  if (!h?.list) return null;
  return isDetachedBranch(getActiveRepo()?.branch) || h.list.some(b => b.is_head);
};

/** Upstream of the checked-out branch: null without one, undefined while unknown. */
export const headUpstream = (): string | null | undefined => {
  const h = headOfActive();
  if (!h?.list) return undefined;
  return h.list.find(b => b.is_head)?.upstream ?? null;
};
