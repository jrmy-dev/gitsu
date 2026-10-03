import { createResource, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { showToast } from '../Toast';

export interface FileAtCommitProps { sha: string; path: string }

/** Read-only view of a whole file as it is in one commit. */
export function FileAtCommit(props: { repoId: string; target: FileAtCommitProps }) {
  const [file] = createResource(
    () => ({ repoId: props.repoId, ...props.target }),
    async ({ repoId, sha, path }) => {
      try {
        return { text: await invoke<string>('cmd_get_file_at_commit', { repoId, sha, path }), error: null };
      } catch (e) {
        return { text: '', error: errorMessage(e, 'Could not read the file') };
      }
    },
  );

  const copy = () => {
    navigator.clipboard.writeText(file()?.text ?? '').then(
      () => showToast('File content copied', 'success'),
      e => toastError(e, 'Copy failed'),
    );
  };

  return (
    <ModalFrame
      title={props.target.path}
      subtitle={`at ${props.target.sha.slice(0, 7)} · read-only`}
      width="900px"
      footer={
        <>
          <button class="btn-secondary" disabled={!file()?.text} onClick={copy}>Copy</button>
          <button class="btn-primary" onClick={closeModal}>Close</button>
        </>
      }
    >
      <Show when={!file.loading} fallback={<div class="file-viewer-status"><span class="spinner" /> Loading…</div>}>
        <Show when={!file()?.error} fallback={<div class="file-viewer-status error" role="alert">{file()?.error}</div>}>
          <pre class="file-viewer" tabIndex={0}>{file()?.text}</pre>
        </Show>
      </Show>
    </ModalFrame>
  );
}
