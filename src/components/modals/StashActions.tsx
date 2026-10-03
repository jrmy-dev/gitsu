import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { closeModal, activeModal } from '../../stores/appStore';
import { getActiveRepo } from '../../stores/repoStore';
import { showToast } from '../Toast';
import { confirm } from '../ConfirmDialog';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { isConflictError, openConflictsIfNeeded } from '../../gitActions';
import type { StashInfo } from '../../types';

type StashCmd = 'cmd_stash_apply' | 'cmd_stash_pop' | 'cmd_stash_drop';

const DONE: Record<StashCmd, string> = {
  cmd_stash_apply: 'Stash applied',
  cmd_stash_pop:   'Stash popped',
  cmd_stash_drop:  'Stash dropped',
};

export function StashActions() {
  const stash = () => activeModal()?.props as StashInfo | undefined;
  const ref = () => `stash@{${stash()?.index ?? 0}}`;
  const [busy, setBusy] = createSignal<StashCmd | null>(null);

  async function act(cmd: StashCmd) {
    const r = getActiveRepo();
    const s = stash();
    if (!r || !s || busy()) return;
    if (cmd === 'cmd_stash_drop') {
      const ok = await confirm({
        title: `Drop ${ref()}?`,
        message: 'The stashed changes will be permanently deleted.',
        detail: s.message,
        confirmLabel: 'Drop',
        dangerConfirm: true,
      });
      if (!ok) return;
    }
    setBusy(cmd);
    try {
      await exclusive(r.id, 'stash', async () => {
        try {
          await invoke(cmd, { repoId: r.id, index: s.index ?? 0 });
          // libgit2 can apply a stash "successfully" while leaving conflicted files behind.
          if (cmd !== 'cmd_stash_drop' && await openConflictsIfNeeded(r.id)) {
            showToast(`${DONE[cmd]} with conflicts`, 'warn', 'Resolve the conflicted files, then commit.');
          } else {
            showToast(DONE[cmd], 'success', s.message);
            closeModal();
          }
        } catch (e) {
          if (cmd !== 'cmd_stash_drop' && await openConflictsIfNeeded(r.id)) {
            showToast('Stash applied with conflicts', 'warn', `${errorMessage(e)} — the stash was kept.`);
          } else if (isConflictError(errorMessage(e))) {
            showToast('Stash conflicts with your changes', 'warn', `${errorMessage(e)} — commit or stash your changes first; the stash was kept.`);
          } else {
            toastError(e, `Could not ${cmd.replace('cmd_stash_', '')} stash`);
          }
        }
      });
    } finally {
      setBusy(null);
    }
  }

  return (
    <ModalFrame
      title={ref()}
      subtitle={stash()?.message}
      width={420}
      busy={busy() !== null}
      footer={
        <>
          <button class="btn-secondary" disabled={busy() !== null} onClick={closeModal}>Cancel</button>
          <button class="btn-secondary stash-drop-btn" disabled={busy() !== null} onClick={() => act('cmd_stash_drop')}>Drop</button>
          <button class="btn-secondary" disabled={busy() !== null} onClick={() => act('cmd_stash_apply')}>
            {busy() === 'cmd_stash_apply' ? 'Applying…' : 'Apply'}
          </button>
          <button class="btn-primary" disabled={busy() !== null} onClick={() => act('cmd_stash_pop')}>
            {busy() === 'cmd_stash_pop' ? 'Popping…' : 'Pop'}
          </button>
        </>
      }
    >
      <p class="modal-hint" style="margin:0">
        <strong>Apply</strong> restores the changes and keeps the stash. <strong>Pop</strong> restores them and removes the stash.
        <strong> Drop</strong> deletes it without applying.
      </p>
    </ModalFrame>
  );
}
