import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { getActiveRepo } from '../../stores/repoStore';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';

export function Stash() {
  const [msg, setMsg] = createSignal('');
  const [keepIndex, setKeepIndex] = createSignal(false);
  const [includeUntracked, setIncludeUntracked] = createSignal(true);
  const [loading, setLoading] = createSignal(false);

  async function doStash() {
    const repo = getActiveRepo();
    if (!repo || loading()) return;
    setLoading(true);
    try {
      await exclusive(repo.id, 'stash', async () => {
        try {
          await invoke('cmd_stash_create', {
            repoId: repo.id,
            message: msg().trim() || null,
            keepIndex: keepIndex(),
            includeUntracked: includeUntracked(),
          });
          showToast('Changes stashed', 'success', msg().trim() || undefined);
          closeModal();
        } catch (e) {
          toastError(e, 'Could not stash changes');
        }
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <ModalFrame
      title="Stash changes"
      width={460}
      busy={loading()}
      onSubmit={doStash}
      footer={
        <>
          <button class="btn-secondary" disabled={loading()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={loading()} onClick={doStash}>{loading() ? 'Stashing…' : 'Stash'}</button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Message (optional)</label>
        <input class="form-input" autofocus placeholder="Work in progress…" value={msg()} onInput={e => setMsg(e.currentTarget.value)} />
        <label class="form-checkbox" style="margin-top:12px">
          <input type="checkbox" checked={keepIndex()} onChange={e => setKeepIndex(e.currentTarget.checked)} />
          Keep staged changes in index
        </label>
        <label class="form-checkbox" style="margin-top:6px">
          <input type="checkbox" checked={includeUntracked()} onChange={e => setIncludeUntracked(e.currentTarget.checked)} />
          Include untracked files
        </label>
      </div>
    </ModalFrame>
  );
}
