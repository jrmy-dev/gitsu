import { createSignal, createEffect, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { getActiveRepo } from '../../stores/repoStore';
import { showToast } from '../Toast';
import type { BranchInfo } from '../../types';

export function MergeModal() {
  const repo = () => getActiveRepo();
  const [branches, setBranches] = createSignal<BranchInfo[]>([]);
  const [fromBranch, setFromBranch] = createSignal('');
  const [message, setMessage] = createSignal('');
  const [loading, setLoading] = createSignal(false);

  createEffect(async () => {
    const r = repo();
    if (!r) return;
    try {
      const bs = await invoke<BranchInfo[]>('cmd_list_branches', { repoId: r.id });
      const others = bs.filter(b => b.is_local && !b.is_head);
      setBranches(others);
      setFromBranch(others[0]?.name ?? '');
    } catch (e: any) {
      showToast(e?.message ?? 'Could not load branches', 'error');
    }
  });

  async function merge() {
    const r = repo();
    if (!r || !fromBranch()) return;
    setLoading(true);
    try {
      await invoke('cmd_merge', {
        repoId: r.id,
        fromBranch: fromBranch(),
        commitMessage: message() || null,
      });
      showToast(`Merged ${fromBranch()} into ${r.branch}`, 'success');
      closeModal();
    } catch (e: any) {
      showToast(e?.message ?? 'Merge failed', 'error');
    } finally {
      setLoading(false);
    }
  }

  return (
    <ModalFrame
      title="Merge Branch"
      width={460}
      footer={
        <>
          <button class="btn-secondary" onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!fromBranch() || loading()} onClick={merge}>
            {loading() ? 'Merging…' : 'Merge'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Merge into</label>
        <input class="form-input mono" value={repo()?.branch ?? ''} readonly />
        <label class="form-label" style="margin-top:12px">From branch</label>
        <select
          class="form-input"
          value={fromBranch()}
          onChange={e => setFromBranch(e.currentTarget.value)}
        >
          <For each={branches()}>{(b) => <option value={b.name}>{b.name}</option>}</For>
        </select>
        <label class="form-label" style="margin-top:12px">Commit message (optional)</label>
        <input
          class="form-input"
          placeholder="Merge branch…"
          value={message()}
          onInput={e => setMessage(e.currentTarget.value)}
        />
      </div>
    </ModalFrame>
  );
}
