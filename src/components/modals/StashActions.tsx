import { createResource, createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { closeModal, activeModal } from '../../stores/appStore';
import { getActiveRepo, repoVersion } from '../../stores/repoStore';
import { showToast } from '../Toast';
import { confirm } from '../ConfirmDialog';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { isConflictError, openConflictsIfNeeded } from '../../gitActions';
import { prepareStashApply, renameStash, takeStashFile, type StashFile } from '../../stashActions';
import type { StashInfo } from '../../types';

type StashCmd = 'cmd_stash_apply' | 'cmd_stash_pop' | 'cmd_stash_drop';

const DONE: Record<StashCmd, string> = {
  cmd_stash_apply: 'Stash applied',
  cmd_stash_pop:   'Stash popped',
  cmd_stash_drop:  'Stash dropped',
};

const FILE_CODE: Record<StashFile['status'], string> = { added: 'A', modified: 'M', deleted: 'D', untracked: 'U' };

export function StashActions() {
  const stash = () => activeModal()?.props as StashInfo | undefined;
  const ref = () => `stash@{${stash()?.index ?? 0}}`;
  const [busy, setBusy] = createSignal<StashCmd | null>(null);

  const [files] = createResource(
    () => {
      const r = getActiveRepo(); const s = stash();
      return r && s ? { repoId: r.id, index: s.index ?? 0, v: repoVersion() } : null;
    },
    async (k): Promise<{ files: StashFile[]; error: string | null }> => {
      try {
        return { files: await invoke<StashFile[]>('cmd_stash_files', { repoId: k.repoId, index: k.index }), error: null };
      } catch (e) {
        return { files: [], error: errorMessage(e) };
      }
    },
  );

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
    const index = cmd === 'cmd_stash_drop' ? (s.index ?? 0) : await prepareStashApply(r.id, s.index ?? 0, cmd === 'cmd_stash_pop' ? 'Pop' : 'Apply');
    if (index === null) return;
    setBusy(cmd);
    try {
      await exclusive(r.id, 'stash', async () => {
        try {
          await invoke(cmd, { repoId: r.id, index });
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

  const rename = async () => {
    const r = getActiveRepo(); const s = stash();
    if (r && s && await renameStash(r.id, s)) closeModal();
  };

  return (
    <ModalFrame
      title={ref()}
      subtitle={stash()?.message}
      width={480}
      busy={busy() !== null}
      footer={
        <>
          <button class="btn-secondary" disabled={busy() !== null} onClick={closeModal}>Cancel</button>
          <button class="btn-secondary" disabled={busy() !== null} onClick={() => void rename()}>Rename…</button>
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
        <strong> Drop</strong> deletes it without applying. <strong>Take</strong> restores one file and keeps the stash.
      </p>
      <div class="stash-files" role="list" aria-label="Files in this stash">
        <Show when={files()?.error}><div class="dv-empty dv-error">{files()!.error}</div></Show>
        <For each={files()?.files ?? []}>
          {(f) => (
            <div class="stash-file" role="listitem" title={`${f.path} — ${f.status}`}>
              <span class="file-status-badge">{FILE_CODE[f.status]}</span>
              <span class="stash-file-path">{f.path}</span>
              <button class="diff-tool-btn" disabled={busy() !== null}
                onClick={() => { const r = getActiveRepo(); const s = stash(); if (r && s) void takeStashFile(r.id, s, f); }}>Take</button>
            </div>
          )}
        </For>
      </div>
    </ModalFrame>
  );
}
