import { createResource, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { activeRepoId, repoVersion, notifyRepoChanged } from '../stores/repoStore';
import { activeModal, openModal } from '../stores/appStore';
import { confirm } from './ConfirmDialog';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import type { ConflictFile } from '../types';

export type RepoOpState = 'merge' | 'cherry-pick' | 'revert' | 'rebase' | 'none';

const OP_LABEL: Record<Exclude<RepoOpState, 'none'>, string> = {
  'merge': 'Merge',
  'cherry-pick': 'Cherry-pick',
  'revert': 'Revert',
  'rebase': 'Rebase',
};

export const opLabel = (kind: RepoOpState) => (kind === 'none' ? 'Operation' : OP_LABEL[kind]);

/** Maps cmd_get_operation_state to the states this UI handles (bisect has its own banner). */
export function toOpState(raw: string): RepoOpState {
  switch (raw) {
    case 'merge': case 'cherry-pick': case 'revert': case 'rebase': return raw;
    case 'am': return 'rebase';
    default: return 'none';
  }
}

export interface RepoStateInfo {
  kind: RepoOpState;
  conflicts: number;
}

export async function detectRepoState(repoId: string): Promise<RepoStateInfo> {
  const [raw, conflicts] = await Promise.all([
    invoke<string>('cmd_get_operation_state', { repoId }).catch(() => 'clean'),
    invoke<ConflictFile[]>('cmd_get_conflicts', { repoId }).catch(() => [] as ConflictFile[]),
  ]);
  return { kind: toOpState(raw), conflicts: conflicts.length };
}

/** cmd_abort_merge resets merge / cherry-pick / revert (like `reset --merge`); rebase has its own abort. */
export const abortCommand = (kind: RepoOpState) => (kind === 'rebase' ? 'cmd_abort_rebase' : 'cmd_abort_merge');

/** Persistent strip shown while a merge/rebase is in progress or conflicts are left in the index. */
export function RepoStateBanner() {
  const [state, { refetch }] = createResource(
    () => {
      const id = activeRepoId();
      // Re-check after every repo mutation and when the conflict modal closes.
      return id ? { id, v: repoVersion(), modal: activeModal()?.name } : null;
    },
    ({ id }) => detectRepoState(id).catch(() => ({ kind: 'none', conflicts: 0 }) as RepoStateInfo),
  );

  const visible = () => {
    const s = state.latest;
    return !!s && (s.kind !== 'none' || s.conflicts > 0);
  };

  const label = () => {
    const s = state.latest!;
    const what = s.kind === 'none' ? 'Unresolved conflicts' : `${opLabel(s.kind)} in progress`;
    if (!s.conflicts) return { what, meta: s.kind === 'rebase' ? 'ready to continue' : 'ready to commit' };
    return { what, meta: `${s.conflicts} conflicted file${s.conflicts === 1 ? '' : 's'}` };
  };

  async function abort() {
    const id = activeRepoId();
    const kind = state.latest?.kind;
    if (!id || !kind || kind === 'none') return;
    const ok = await confirm({
      title: `Abort ${opLabel(kind).toLowerCase()}?`,
      message: 'Any conflict resolutions will be discarded and the branch restored.',
      confirmLabel: 'Abort',
      dangerConfirm: true,
    });
    if (!ok) return;
    try {
      await invoke(abortCommand(kind), { repoId: id });
      showToast(`${opLabel(kind)} aborted`, 'info');
    } catch (e) {
      toastError(e, 'Abort failed');
    } finally {
      notifyRepoChanged();
      refetch();
    }
  }

  return (
    <Show when={visible()}>
      <div class="repo-state-banner" role="status">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M8 2 14 13H2L8 2Z"/><path d="M8 6.5v3M8 11.5v.1"/>
        </svg>
        <span class="repo-state-title">{label().what}</span>
        <span class="repo-state-meta">{label().meta}</span>
        <div style="flex:1" />
        <button class="btn-feat" onClick={() => openModal('conflicts')}>
          {state.latest!.conflicts ? 'Resolve conflicts' : state.latest!.kind === 'rebase' ? 'Continue' : 'Commit'}
        </button>
        <Show when={state.latest!.kind !== 'none'}>
          <button class="btn-secondary repo-state-abort" onClick={abort}>Abort</button>
        </Show>
      </div>
    </Show>
  );
}
