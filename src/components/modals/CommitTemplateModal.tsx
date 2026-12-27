import { createResource, createSignal, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { appSettings, closeModal } from '../../stores/appStore';
import { notifyRepoChanged, openRepos } from '../../stores/repoStore';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { Icon } from '../../icons';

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
          <button class="btn-primary" disabled={busy() || file.loading || !!file.error} aria-busy={busy() ? 'true' : undefined} title={file.error ? 'The template could not be read' : undefined} onClick={() => void save()}>{busy() ? 'Saving…' : 'Save'}</button>
        </>
      }
    >
      <div class="modal-form">
        <Show
          when={!file.error}
          fallback={
            <div class="repo-picker-error" role="alert">
              <span class="load-error-icon" aria-hidden="true">{Icon.warning(14)}</span>
              <span class="repo-picker-error-text">{errorMessage(file.error, 'Could not read the commit template')}</span>
            </div>
          }
        >
          <label class="form-label" for="commit-template-text">Template</label>
          {/* Read-only, not disabled, while loading: a disabled field is skipped by the initial focus, which then stays on Cancel. */}
          <textarea
            id="commit-template-text"
            class="form-input mono resizable template-editor"
            spellcheck={false}
            autofocus
            readOnly={file.loading || busy()}
            aria-describedby="commit-template-hint"
            value={text()}
            onInput={e => setText(e.currentTarget.value)}
          />
          <p class="settings-hint" id="commit-template-hint">
            <Show when={file()?.creates} fallback={<>Saved to <code>{file()?.path}</code>.</>}>
              Saving creates <code>{file()?.path}</code> and sets <code>commit.template</code> for this repository only.
            </Show>
            {' '}{appSettings().strip_comment_lines ? 'Lines starting with the comment character are removed from the message (Settings › Git).' : 'Lines starting with the comment character stay in the message: stripping them is off in Settings › Git.'}
          </p>
        </Show>
      </div>
    </ModalFrame>
  );
}
