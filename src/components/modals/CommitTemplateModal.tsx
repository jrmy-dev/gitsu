import { createResource, createSignal, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { notifyRepoChanged, openRepos } from '../../stores/repoStore';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';

interface TemplateFile { path: string; content: string; creates: boolean }

/** Edits the commit template of one repository (`commit.template`, created under `.git/` when unset). */
export function CommitTemplateModal(props: { repoId: string }) {
  const repo = () => openRepos().find(r => r.id === props.repoId);
  const [text, setText] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [file] = createResource(() => props.repoId, async (repoId) => {
    const f = await invoke<TemplateFile>('cmd_read_commit_template_file', { repoId });
    setText(f.content);
    return f;
  });

  async function save() {
    if (busy() || file.loading || file.error) return;
    setBusy(true);
    try {
      const path = await invoke<string>('cmd_write_commit_template_file', { repoId: props.repoId, content: text() });
      notifyRepoChanged();
      showToast('Commit template saved', 'success', path);
      closeModal();
    } catch (e) {
      toastError(e, 'Could not save the commit template');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title="Commit template"
      subtitle={repo()?.name}
      width={560}
      busy={busy()}
      onSubmit={save}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={busy() || file.loading || !!file.error} title={file.error ? 'The template could not be read' : undefined} onClick={() => void save()}>{busy() ? 'Saving…' : 'Save'}</button>
        </>
      }
    >
      <div class="modal-form">
        <Show when={!file.error} fallback={<div class="repo-picker-error" role="alert"><span>{errorMessage(file.error, 'Could not read the commit template')}</span></div>}>
          <label class="form-label" for="commit-template-text">Template</label>
          <textarea
            id="commit-template-text"
            class="form-input template-editor"
            spellcheck={false}
            disabled={file.loading || busy()}
            value={text()}
            onInput={e => setText(e.currentTarget.value)}
          />
          <p class="settings-hint">
            <Show when={file()?.creates} fallback={<>Saved to <code>{file()?.path}</code>.</>}>
              Saving creates <code>{file()?.path}</code> and sets <code>commit.template</code> for this repository only.
            </Show>
            {' '}Lines starting with the comment character are removed from the message.
          </p>
        </Show>
      </div>
    </ModalFrame>
  );
}
