import { createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';

interface LogView { path: string; lines: string[] }

/** The recent lines of Gitsu's own log file, with a shortcut to its folder. */
export function LogsModal() {
  const [log, { refetch }] = createResource(() => invoke<LogView>('cmd_read_logs', { lines: 500 }));

  async function copy() {
    try {
      await navigator.clipboard.writeText((log()?.lines ?? []).join('\n'));
      showToast('Log copied', 'success');
    } catch (e) {
      toastError(e, 'Copy failed');
    }
  }

  return (
    <ModalFrame
      title="Gitsu logs"
      subtitle={log()?.path}
      width={760}
      footer={
        <>
          <button class="btn-secondary" style="margin-right:auto" onClick={() => void invoke('cmd_open_logs_folder').catch(e => toastError(e, 'Could not open the folder'))}>Open folder</button>
          <button class="btn-secondary" disabled={log.loading} onClick={() => void refetch()}>Refresh</button>
          <button class="btn-secondary" disabled={!log()?.lines.length} onClick={() => void copy()}>Copy</button>
          <button class="btn-primary" onClick={closeModal}>Close</button>
        </>
      }
    >
      <Show when={!log.error} fallback={<div class="repo-picker-error" role="alert"><span>{errorMessage(log.error, 'Could not read the log')}</span></div>}>
        <Show when={log()?.lines.length} fallback={<p class="settings-hint">{log.loading ? 'Loading…' : 'The log is empty: Gitsu has not reported any warning or error yet.'}</p>}>
          <pre class="logs-view" tabIndex={0} aria-label="Log lines"><For each={log()!.lines}>{(line) => <div>{line}</div>}</For></pre>
        </Show>
      </Show>
    </ModalFrame>
  );
}
