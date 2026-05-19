import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal, activeModal } from '../../stores/appStore';
import { getActiveRepo } from '../../stores/repoStore';
import type { StashInfo } from '../../types';

export function StashActions() {
  const stash = () => activeModal()?.props as StashInfo | undefined;

  async function act(cmd: string) {
    const r = getActiveRepo();
    if (!r || stash() === undefined) return;
    await invoke(cmd, { repoId: r.id, index: stash()!.index ?? 0 });
    closeModal();
  }

  return (
    <ModalFrame
      title={`stash@{${stash()?.index ?? 0}}`}
      subtitle={stash()?.message}
      width={400}
      footer={
        <>
          <button class="btn-secondary" onClick={closeModal}>Cancel</button>
          <button class="btn-secondary" onClick={() => act('cmd_stash_drop')} style="color:var(--removed)">Drop</button>
          <button class="btn-secondary" onClick={() => act('cmd_stash_apply')}>Apply</button>
          <button class="btn-primary" onClick={() => act('cmd_stash_pop')}>Pop</button>
        </>
      }
    >
      <p style="font-size:13px;color:var(--fg-2);margin:0">
        Choose an action for this stash entry.
      </p>
    </ModalFrame>
  );
}
