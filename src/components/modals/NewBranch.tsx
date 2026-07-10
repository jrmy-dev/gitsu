import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { getActiveRepo } from '../../stores/repoStore';

export function NewBranch() {
  const [name, setName] = createSignal('');
  const [checkout, setCheckout] = createSignal(true);

  async function create() {
    if (!name()) return;
    const repoId = getActiveRepo()?.id;
    await invoke('cmd_create_branch', { repoId, name: name() });
    if (checkout()) {
      await invoke('cmd_checkout', { repoId, refName: name() });
    }
    closeModal();
  }

  return (
    <ModalFrame
      title="New Branch"
      width={460}
      footer={
        <>
          <button class="btn-secondary" onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!name()} onClick={create}>Create branch</button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Branch name</label>
        <input
          class="form-input mono"
          autofocus
          placeholder="feat/my-feature"
          value={name()}
          onInput={e => setName(e.currentTarget.value)}
        />
        <label class="form-label" style="margin-top:12px">Based on</label>
        <input class="form-input mono" value={getActiveRepo()?.branch ?? 'main'} readonly />
        <label class="form-checkbox" style="margin-top:12px">
          <input type="checkbox" checked={checkout()} onChange={e => setCheckout(e.currentTarget.checked)} />
          Check out the new branch
        </label>
      </div>
    </ModalFrame>
  );
}
