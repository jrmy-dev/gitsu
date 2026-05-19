import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { getActiveRepo, selectedCommitSha } from '../../stores/repoStore';
import { showToast } from '../Toast';

export function NewTag() {
  const [name, setName] = createSignal('');
  const [sha, setSha] = createSignal(selectedCommitSha() ?? 'HEAD');
  const [message, setMessage] = createSignal('');
  const [loading, setLoading] = createSignal(false);

  async function create() {
    const r = getActiveRepo();
    if (!r || !name().trim()) return;
    setLoading(true);
    try {
      await invoke('cmd_create_tag', {
        repoId: r.id,
        name: name().trim(),
        sha: sha().trim() || 'HEAD',
        message: message() || null,
      });
      showToast(`Tag ${name().trim()} created`, 'success');
      closeModal();
    } catch (e: any) {
      showToast(e?.message ?? 'Could not create tag', 'error');
    } finally {
      setLoading(false);
    }
  }

  return (
    <ModalFrame
      title="New Tag"
      width={460}
      footer={
        <>
          <button class="btn-secondary" onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!name().trim() || loading()} onClick={create}>
            {loading() ? 'Creating…' : 'Create tag'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Tag name</label>
        <input
          class="form-input mono"
          autofocus
          placeholder="v1.0.0"
          value={name()}
          onInput={e => setName(e.currentTarget.value)}
        />
        <label class="form-label" style="margin-top:12px">Commit (SHA or ref)</label>
        <input
          class="form-input mono"
          placeholder="HEAD"
          value={sha()}
          onInput={e => setSha(e.currentTarget.value)}
        />
        <label class="form-label" style="margin-top:12px">Message (annotated tag, optional)</label>
        <input
          class="form-input"
          placeholder="Release v1.0.0"
          value={message()}
          onInput={e => setMessage(e.currentTarget.value)}
        />
      </div>
    </ModalFrame>
  );
}
