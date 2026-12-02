// Preview of a patch file (files touched, commits of an mbox), then apply it to the working
// tree (`git apply --3way`) or as commits (`git am --3way`). Conflicts open the resolver; a
// paused `git am` is continued, skipped or aborted from the banner.
import { groupPatchFiles } from '../../utils/patchFiles';
import { createResource, createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { activeModal, closeModal, openModal } from '../../stores/appStore';
import { getActiveRepo } from '../../stores/repoStore';
import { exclusive } from '../../gitActions';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import type { RebaseResult } from '../../types';

interface PatchFile { path: string; added: number | null; removed: number | null }
interface PatchPreview { files: PatchFile[]; commits: string[] }

export function ApplyPatchModal() {
  const repo = getActiveRepo();
  const path = (activeModal()?.props as { path?: string } | undefined)?.path ?? '';
  const [asCommits, setAsCommits] = createSignal<boolean | null>(null);
  const [busy, setBusy] = createSignal(false);

  const [preview] = createResource(() => (repo && path ? { id: repo.id, path } : null), async ({ id, path }) => {
    try {
      return { ok: await invoke<PatchPreview>('cmd_preview_patch', { repoId: id, path }), error: null };
    } catch (e) {
      return { ok: null, error: errorMessage(e) };
    }
  });
  const commits = () => preview()?.ok?.commits ?? [];
  // Commits in the file: applied as commits unless the user chooses otherwise.
  const mode = () => asCommits() ?? commits().length > 0;

  async function apply() {
    const id = repo?.id;
    if (!id || !preview()?.ok || busy()) return;
    setBusy(true);
    try {
      await exclusive(id, 'apply patch', async () => {
        try {
          const res = await invoke<RebaseResult>('cmd_apply_patch', { repoId: id, path, asCommits: mode() });
          if (res.success) {
            showToast(mode() ? `Applied ${commits().length} commit${commits().length === 1 ? '' : 's'}` : 'Patch applied', 'success',
              mode() ? undefined : 'The changes are in the working tree and staged.');
            closeModal();
          } else if (res.conflicts.length) {
            showToast('Patch applied with conflicts', 'warn', res.message);
            openModal('conflicts');
          } else {
            showToast('Patch application paused', 'info', res.message);
            closeModal();
          }
        } catch (e) {
          toastError(e, 'The patch does not apply');
        }
      });
    } finally {
      setBusy(false);
    }
  }

  const name = path.split(/[\\/]/).pop() ?? path;
  const stat = (n: number | null, sign: string) => (n === null ? '' : `${sign}${n}`);

  return (
    <ModalFrame
      title="Apply patch"
      subtitle={name}
      width={600}
      busy={busy()}
      onSubmit={apply}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={busy() || !preview()?.ok} onClick={apply}>{busy() ? 'Applying…' : 'Apply'}</button>
        </>
      }
    >
      <div class="modal-form">
        <Show when={preview.loading}><div class="cp-empty"><span class="spinner" /> Reading the patch…</div></Show>
        <Show when={preview()?.error}><div class="prompt-error">{preview()!.error}</div></Show>
        <Show when={preview()?.ok}>
          {(p) => (
            <>
              <Show when={p().commits.length}>
                <label class="form-label">{p().commits.length} commit{p().commits.length === 1 ? '' : 's'}</label>
                <ul class="patch-commits"><For each={p().commits}>{(c) => <li>{c}</li>}</For></ul>
              </Show>
              <label class="form-label">{groupPatchFiles(p().files).length} file{groupPatchFiles(p().files).length === 1 ? '' : 's'} touched</label>
              <div class="patch-files">
                <For each={groupPatchFiles(p().files)}>{(f) => (
                  <div class="patch-file">
                    <span class="patch-path mono" title={f.path}>{f.path}</span>
                    <span class="patch-stat">{f.added === null ? 'binary' : <><span class="added">{stat(f.added, '+')}</span> <span class="removed">{stat(f.removed, '−')}</span></>}</span>
                  </div>
                )}</For>
              </div>
              <fieldset class="patch-modes">
                <legend class="form-label">How to apply</legend>
                <label class="patch-mode" title="git am --3way">
                  <input type="radio" name="patch-mode" checked={mode()} disabled={!p().commits.length} onChange={() => setAsCommits(true)} />
                  <span><strong>As commits</strong><span class="patch-mode-note">{p().commits.length ? 'One commit per patch, keeping its author and message.' : 'Not available: this patch has no commit information.'}</span></span>
                </label>
                <label class="patch-mode" title="git apply --3way">
                  <input type="radio" name="patch-mode" checked={!mode()} onChange={() => setAsCommits(false)} />
                  <span><strong>To the working tree</strong><span class="patch-mode-note">Stages the changes without committing them.</span></span>
                </label>
              </fieldset>
            </>
          )}
        </Show>
      </div>
    </ModalFrame>
  );
}
