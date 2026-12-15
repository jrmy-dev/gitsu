import { createResource, createRoot } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { getActiveRepo, repoVersion } from './repoStore';
import { repoStateLabel } from '../utils/shellUtils';

/**
 * Operation stopped on the active repository ("rebasing", "merging", ...), or null when none or
 * not known yet. The value carries its repository id: after a tab switch the previous repository's
 * state is ignored until the new one has loaded.
 */
export const activeOperationLabel = createRoot(() => {
  const [state] = createResource(
    () => {
      const r = getActiveRepo();
      return r && !r.missing ? { id: r.id, v: repoVersion(), branch: r.branch } : undefined;
    },
    ({ id }) => invoke<string>('cmd_get_operation_state', { repoId: id })
      .then(s => ({ id, label: repoStateLabel(s) }), () => ({ id, label: null })),
  );
  return (): string | null => {
    const s = state.latest;
    return s && s.id === getActiveRepo()?.id ? s.label : null;
  };
});
