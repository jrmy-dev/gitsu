import { createSignal, createResource, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { activeModal, closeModal } from '../../stores/appStore';
import { getActiveRepo, selectedCommitSha, notifyRepoChanged } from '../../stores/repoStore';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';
import { validateRefName } from '../../utils/refNames';

export function NewTag() {
  const presetSha = () => (activeModal()?.props as { sha?: string } | undefined)?.sha;
  const [name, setName] = createSignal('');
  const [touched, setTouched] = createSignal(false);
  const [target, setTarget] = createSignal(presetSha() ?? selectedCommitSha() ?? 'HEAD');
  const [annotated, setAnnotated] = createSignal(false);
  const [message, setMessage] = createSignal('');
  const [push, setPush] = createSignal(false);
  const [loading, setLoading] = createSignal(false);

  const [remotes] = createResource(() => getActiveRepo()?.id, async (repoId) => {
    try { return (await invoke<[string, string][]>('cmd_list_remotes', { repoId })).map(([n]) => n); }
    catch { return [] as string[]; }
  });
  const pushRemote = () => (remotes()?.includes('origin') ? 'origin' : remotes()?.[0]);

  const error = () => validateRefName(name(), 'tag');
  const canCreate = () => !error() && !!target().trim() && (!annotated() || !!message().trim()) && !loading();

  async function create() {
    setTouched(true);
    const r = getActiveRepo();
    if (!r || !canCreate()) return;
    const tag = name();
    setLoading(true);
    try {
      const sha = target().trim();
      await invoke('cmd_create_tag', {
        repoId: r.id,
        name: tag,
        sha,
        message: annotated() ? message().trim() : null,
      });
      const remote = pushRemote();
      if (push() && remote) {
        try {
          await invoke('cmd_push_tags', { repoId: r.id, remote });
          showToast(`Tag ${tag} created and pushed`, 'success', `${sha} → ${remote}`);
        } catch (e) {
          toastError(e, `Tag ${tag} created, but push failed`);
        }
      } else {
        showToast(`Tag ${tag} created`, 'success', `on ${sha}`);
      }
      closeModal();
    } catch (e) {
      toastError(e, 'Could not create tag');
    } finally {
      setLoading(false);
      notifyRepoChanged();
    }
  }

  return (
    <ModalFrame
      title="New Tag"
      width={460}
      busy={loading()}
      onSubmit={create}
      footer={
        <>
          <button class="btn-secondary" disabled={loading()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!canCreate()} onClick={create}>
            {loading() ? 'Creating…' : 'Create tag'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Tag name</label>
        <input
          class="form-input mono"
          classList={{ invalid: touched() && !!error() }}
          autofocus
          placeholder="v1.0.0"
          value={name()}
          onInput={e => { setName(e.currentTarget.value); setTouched(true); }}
        />
        <Show when={touched() && error()}>
          <span class="form-error">{error()}</span>
        </Show>

        <label class="form-label" style="margin-top:12px">Commit (SHA, branch or HEAD)</label>
        <input
          class="form-input mono"
          placeholder="HEAD"
          value={target()}
          onInput={e => setTarget(e.currentTarget.value)}
        />

        <label class="form-checkbox" style="margin-top:12px">
          <input type="checkbox" checked={annotated()} onChange={e => setAnnotated(e.currentTarget.checked)} />
          Annotated tag (with message)
        </label>
        <Show when={annotated()}>
          <textarea
            class="form-input form-textarea"
            placeholder="Release v1.0.0"
            value={message()}
            onInput={e => setMessage(e.currentTarget.value)}
          />
        </Show>

        <label class="form-checkbox" style="margin-top:8px" title={pushRemote() ? '' : 'No remote configured'}>
          <input type="checkbox" checked={push()} disabled={!pushRemote()} onChange={e => setPush(e.currentTarget.checked)} />
          Push tags to {pushRemote() ?? 'remote'}
        </label>
      </div>
    </ModalFrame>
  );
}
