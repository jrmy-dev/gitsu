import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { getActiveRepo } from '../../stores/repoStore';

export function Stash() {
  const [msg, setMsg] = createSignal('');
  const [keepIndex, setKeepIndex] = createSignal(false);
  const [includeUntracked, setIncludeUntracked] = createSignal(true);

  async function doStash() {
    await invoke('cmd_stash_create', {
      repoId: getActiveRepo()?.id,
      message: msg() || null,
      keepIndex: keepIndex(),
      includeUntracked: includeUntracked(),
    });
    closeModal();
  }

  return (
    <ModalFrame
      title="Stash changes"
      width={460}
      footer={
        <>
          <button class="btn-secondary" onClick={closeModal}>Cancel</button>
          <button class="btn-primary" onClick={doStash}>Stash</button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Message (optional)</label>
        <input class="form-input" placeholder="Work in progress…" value={msg()} onInput={e => setMsg(e.currentTarget.value)} />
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
