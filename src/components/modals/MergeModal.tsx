import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { activeModal, closeModal, openModal } from '../../stores/appStore';
import { getActiveRepo } from '../../stores/repoStore';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';
import type { BranchInfo, MergeResult } from '../../types';

export interface ConflictModalProps {
  /** Branch / ref being merged in, used for the default merge commit message. */
  fromBranch?: string;
}

export function MergeModal() {
  const repo = () => getActiveRepo();
  // Callers (graph context menu, drag & drop) may preselect the source branch.
  const preset = () => (activeModal()?.props as { fromBranch?: string } | undefined)?.fromBranch;
  const [fromBranch, setFromBranch] = createSignal('');
  const [message, setMessage] = createSignal('');
  const [loading, setLoading] = createSignal(false);

  const [branches] = createResource(() => repo()?.id, async (repoId) => {
    try {
      const all = await invoke<BranchInfo[]>('cmd_list_branches', { repoId });
      const current = repo()?.branch;
      const usable = all.filter(b => b.name !== current && !b.name.endsWith('/HEAD'));
      const local = usable.filter(b => b.is_local);
      const remote = usable.filter(b => !b.is_local);
      if (!fromBranch()) setFromBranch(preset() ?? local[0]?.name ?? remote[0]?.name ?? '');
      return { local, remote };
    } catch (e) {
      toastError(e, 'Could not load branches');
      return { local: [], remote: [] };
    }
  });

  async function merge() {
    const r = repo();
    const from = fromBranch();
    if (!r || !from || loading()) return;
    setLoading(true);
    try {
      await exclusive(r.id, 'merge', async () => {
        try {
          const res = await invoke<MergeResult>('cmd_merge', {
            repoId: r.id,
            fromBranch: from,
            commitMessage: message().trim() || null,
          });
          closeModal();
          if (res.success) {
            showToast(`Merged ${from} into ${r.branch}`, 'success', res.message || undefined);
          } else {
            const n = res.conflicts.length;
            showToast(`Merge has ${n} conflicting file${n === 1 ? '' : 's'}`, 'warn', res.message || 'Resolve them, then complete the merge.');
            openModal('conflicts', { fromBranch: from } satisfies ConflictModalProps);
          }
        } catch (e) {
          toastError(e, 'Merge failed');
        }
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <ModalFrame
      title="Merge Branch"
      width={460}
      busy={loading()}
      onSubmit={merge}
      footer={
        <>
          <button class="btn-secondary" disabled={loading()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!fromBranch() || loading()} onClick={merge}>
            {loading() ? 'Merging…' : 'Merge'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">From branch</label>
        <select
          class="form-input"
          autofocus
          value={fromBranch()}
          disabled={branches.loading}
          onChange={e => setFromBranch(e.currentTarget.value)}
        >
          <Show when={branches()?.local.length}>
            <optgroup label="Local">
              <For each={branches()!.local}>{(b) => <option value={b.name} selected={b.name === fromBranch()}>{b.name}</option>}</For>
            </optgroup>
          </Show>
          <Show when={branches()?.remote.length}>
            <optgroup label="Remote">
              <For each={branches()!.remote}>{(b) => <option value={b.name} selected={b.name === fromBranch()}>{b.name}</option>}</For>
            </optgroup>
          </Show>
        </select>
        <Show when={!branches.loading && !branches()?.local.length && !branches()?.remote.length}>
          <p class="modal-hint">No other branches to merge.</p>
        </Show>
        <label class="form-label" style="margin-top:12px">Into (current branch)</label>
        <input class="form-input mono" value={repo()?.branch ?? ''} readonly tabindex={-1} />
        <label class="form-label" style="margin-top:12px">Commit message (optional)</label>
        <input
          class="form-input"
          placeholder={fromBranch() ? `Merge branch '${fromBranch()}'` : 'Merge branch…'}
          value={message()}
          onInput={e => setMessage(e.currentTarget.value)}
        />
        <p class="modal-hint">Fast-forwards when possible; otherwise creates a merge commit.</p>
      </div>
    </ModalFrame>
  );
}
