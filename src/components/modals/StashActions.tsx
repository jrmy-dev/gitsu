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
import { dropStashPrompt, stashName } from '../../utils/dialogCopy';
import { Icon } from '../../icons';
import type { StashInfo } from '../../types';

/** A backend message as a sentence of its own, so the next one can follow it. */
const sentence = (msg: string) => (/[.!?]$/.test(msg.trim()) ? msg.trim() : `${msg.trim()}.`);

type StashCmd = 'cmd_stash_apply' | 'cmd_stash_pop' | 'cmd_stash_drop';

const DONE: Record<StashCmd, string> = {
  cmd_stash_apply: 'Stash applied',
  cmd_stash_pop:   'Stash popped',
  cmd_stash_drop:  'Stash dropped',
};

const FILE_CODE: Record<StashFile['status'], string> = { added: 'A', modified: 'M', deleted: 'D', untracked: 'U' };
const FILE_STATUS: Record<StashFile['status'], string> = { added: 'Added', modified: 'Modified', deleted: 'Deleted', untracked: 'Untracked' };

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
      const ok = await confirm({ ...dropStashPrompt(s), dangerConfirm: true });
      if (!ok) return;
    }
    const index = cmd === 'cmd_stash_drop' ? (s.index ?? 0) : await prepareStashApply(r.id, s.index ?? 0, cmd === 'cmd_stash_pop' ? 'Pop' : 'Apply', s.message);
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
            showToast('Stash applied with conflicts', 'warn', `${sentence(errorMessage(e))} The stash was kept.`);
          } else if (isConflictError(errorMessage(e))) {
            showToast('Stash conflicts with your changes', 'warn', `${sentence(errorMessage(e))} Commit or stash your changes first; the stash was kept.`);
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
      title={stash() ? stashName(stash()!) : ref()}
      subtitle={ref()}
      width={480}
      busy={busy() !== null}
      footer={
        <>
          {/* Drop alone on the left; × and Escape close, so no Close button competes with Apply and Pop. */}
          {/* Each verb is defined in its button's tooltip, without reusing another action's name ("Restore" is its own action). */}
          <button class="btn-secondary is-destructive" disabled={busy() !== null} data-tip="Delete the stash without applying it" onClick={() => act('cmd_stash_drop')}>Drop…</button>
          <span class="modal-footer-spacer" />
          <button class="btn-secondary" disabled={busy() !== null} aria-busy={busy() === 'cmd_stash_apply' ? 'true' : undefined} data-tip="Put the changes back in the working tree and keep the stash" onClick={() => act('cmd_stash_apply')}>
            {busy() === 'cmd_stash_apply' ? 'Applying…' : 'Apply'}
          </button>
          <button class="btn-primary" disabled={busy() !== null} aria-busy={busy() === 'cmd_stash_pop' ? 'true' : undefined} data-tip="Put the changes back in the working tree and delete the stash" onClick={() => act('cmd_stash_pop')}>
            {busy() === 'cmd_stash_pop' ? 'Popping…' : 'Pop'}
          </button>
        </>
      }
    >
      {/* Rename edits the message, so it sits on it: ModalFrame's title takes text only. The full message keeps the branch
          Git recorded, which the title leaves out. */}
      <Show when={stash()}>
        {(s) => (
          <div class="stash-message-row">
            <span class="stash-message" title={s().message}>{s().message}</span>
            <button class="icon-btn-sm" aria-label="Rename stash" title="Rename stash" disabled={busy() !== null} onClick={() => void rename()}>{Icon.pencil(12)}</button>
          </div>
        )}
      </Show>
      <div class="stash-files" role="list" aria-label="Files in this stash">
        <Show when={files()?.error}><div class="dv-empty dv-error">{files()!.error}</div></Show>
        <For each={files()?.files ?? []}>
          {(f) => (
            <div class="stash-file" role="listitem" data-tip={`${f.path} · ${FILE_STATUS[f.status]}`}>
              <span class="file-status-badge">{FILE_CODE[f.status]}</span>
              <span class="stash-file-path">{f.path}</span>
              {/* "Restore", as the commit view names the same act ("Restore files…"). */}
              <button class="diff-tool-btn" disabled={busy() !== null} aria-label={`Restore ${f.path} from the stash`}
                data-tip="Copy this file into the working tree and keep the stash"
                onClick={() => { const r = getActiveRepo(); const s = stash(); if (r && s) void takeStashFile(r.id, s, f); }}>Restore</button>
            </div>
          )}
        </For>
      </div>
    </ModalFrame>
  );
}
