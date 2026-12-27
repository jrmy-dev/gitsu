import { createResource, createRoot } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { getActiveRepo, repoVersion } from './repoStore';
import { repoStateLabel } from '../utils/shellUtils';
import type { RebaseProgress } from '../types';

/**
 * Operation stopped on the active repository, or null when none or not known yet. The value
 * carries its repository id: after a tab switch the previous repository's state is ignored
 * until the new one has loaded.
 */
const activeOperation = createRoot(() => {
  const [state] = createResource(
    () => {
      const r = getActiveRepo();
      return r && !r.missing ? { id: r.id, v: repoVersion(), branch: r.branch } : undefined;
    },
    ({ id }) => invoke<string>('cmd_get_operation_state', { repoId: id })
      .then(async s => {
        const label = repoStateLabel(s);
        // The backend refuses commits during a rebase, except when it stopped to edit a commit.
        const editStop = label === 'rebasing'
          ? await invoke<RebaseProgress | null>('cmd_get_rebase_progress', { repoId: id }).then(p => (p ? p.kind === 'edit' : null), () => null)
          : null;
        return { id, label, editStop };
      }, () => ({ id, label: null, editStop: null })),
  );
  return () => {
    const s = state.latest;
    return s && s.id === getActiveRepo()?.id ? s : null;
  };
});

/** "rebasing", "merging", ... for the active repository, or null when none or not known yet. */
export const activeOperationLabel = (): string | null => activeOperation()?.label ?? null;

/** During a rebase: true when it stopped to edit a commit, false when it waits to continue, null when unknown. */
export const rebaseStoppedForEdit = (): boolean | null => activeOperation()?.editStop ?? null;

// Stashing drops MERGE_HEAD / CHERRY_PICK_HEAD / REVERT_HEAD: refused while one of them waits for its commit.
const COMMIT_PENDING: Record<string, string> = { merging: 'merge', 'cherry-picking': 'cherry-pick', reverting: 'revert' };
/** Why stashing is refused right now, or null. */
export const stashBlockedReason = (): string | null => {
  const op = COMMIT_PENDING[activeOperationLabel() ?? ''];
  return op ? `Commit or abort the ${op} first` : null;
};
