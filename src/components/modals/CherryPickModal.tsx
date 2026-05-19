import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { getActiveRepo, selectedCommitSha } from '../../stores/repoStore';
import { showToast } from '../Toast';

export function CherryPickModal() {
  const [sha, setSha] = createSignal(selectedCommitSha() ?? '');
  const [loading, setLoading] = createSignal(false);

  async function pick() {
    const r = getActiveRepo();
    if (!r || !sha().trim()) return;
    setLoading(true);
    try {
      await invoke('cmd_cherry_pick', { repoId: r.id, commitSha: sha().trim() });
      showToast(`Cherry-picked ${sha().trim().slice(0, 7)}`, 'success');
      closeModal();
    } catch (e: any) {
      showToast(e?.message ?? 'Cherry-pick failed', 'error');
    } finally {
      setLoading(false);
    }
  }

  return (
    <ModalFrame
      title="Cherry-pick"
      width={460}
      footer={
        <>
          <button class="btn-secondary" onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!sha().trim() || loading()} onClick={pick}>
            {loading() ? 'Applying…' : 'Cherry-pick'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Commit SHA</label>
        <input
          class="form-input mono"
          autofocus
          placeholder="abc1234"
          value={sha()}
          onInput={e => setSha(e.currentTarget.value)}
        />
        <p style="font-size:11.5px;color:var(--fg-3);margin:8px 0 0">
          Apply the changes from this commit onto {getActiveRepo()?.branch ?? 'the current branch'}.
        </p>
      </div>
    </ModalFrame>
  );
}
