import { createResource, createSignal, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from '../modals/ModalFrame';
import { closeModal } from '../../stores/appStore';
import { removeWorktree } from '../../repoTools/worktrees';
import { worktreeBranch } from '../../utils/repoTools';
import type { BranchInfo, WorktreeInfo } from '../../types';

export function WorktreeRemoveModal(props: { repoId: string; worktree: WorktreeInfo }) {
  const wt = props.worktree;
  const branch = worktreeBranch(wt);
  const [deleteBranch, setDeleteBranch] = createSignal(false);
  const [deleteRemote, setDeleteRemote] = createSignal(false);
  const [busy, setBusy] = createSignal(false);

  // The branch's upstream, when it still exists on the remote.
  const [upstream] = createResource(() => branch, async (name) => {
    try {
      const list = await invoke<BranchInfo[]>('cmd_list_branches', { repoId: props.repoId });
      const local = list.find(b => b.is_local && b.name === name);
      const up = local?.upstream;
      return up && list.some(b => !b.is_local && b.name === up) ? up : null;
    } catch { return null; }
  });

  async function submit() {
    if (busy()) return;
    setBusy(true);
    try {
      const ok = await removeWorktree(props.repoId, wt, {
        deleteBranch: deleteBranch(),
        remoteBranch: deleteRemote() ? upstream() ?? null : null,
      });
      if (ok) closeModal();
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title="Remove worktree"
      subtitle={wt.path}
      width={520}
      busy={busy()}
      onSubmit={submit}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary is-danger" disabled={busy()} onClick={submit}>{busy() ? 'Removing…' : 'Remove worktree'}</button>
        </>
      }
    >
      <div class="modal-form">
        <p class="modal-hint" style="margin-top:0">The worktree folder and its checkout are deleted. Commits stay in the repository.</p>
        <Show when={branch}>
          {(b) => (
            <>
              <label class="form-checkbox">
                <input type="checkbox" checked={deleteBranch()} onChange={e => setDeleteBranch(e.currentTarget.checked)} />
                Also delete the branch <code>{b()}</code>
              </label>
              <p class="settings-hint">Refused when its commits are not merged anywhere else.</p>
              <Show when={upstream()}>
                {(up) => (
                  <label class="form-checkbox" style="margin-top:8px">
                    <input type="checkbox" checked={deleteRemote()} onChange={e => setDeleteRemote(e.currentTarget.checked)} />
                    Also delete <code>{up()}</code> on the remote
                  </label>
                )}
              </Show>
            </>
          )}
        </Show>
      </div>
    </ModalFrame>
  );
}
