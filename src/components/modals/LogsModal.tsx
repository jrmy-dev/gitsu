import { createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { lastInputModality, quietFocus } from '../../utils/a11y';
import { Icon } from '../../icons';

interface LogView { path: string; lines: string[] }

/** Splits a tracing line ("<timestamp>  WARN target: message") so the timestamp recedes and the level stands out. */
function LogLine(props: { line: string }) {
  const parts = () => props.line.match(/^(\S+)(\s+)(TRACE|DEBUG|INFO|WARN|ERROR)(\s.*)$/);
  return (
    <Show when={parts()} fallback={<div>{props.line}</div>}>
      {(p) => <div><span class="log-ts">{p()[1]}</span>{p()[2]}<span class="log-lvl" data-level={p()[3]}>{p()[3]}</span>{p()[4]}</div>}
    </Show>
  );
}

/** The recent lines of Gitsu's own log file, with a shortcut to its folder. */
export function LogsModal() {
  const [log, { refetch }] = createResource(() => invoke<LogView>('cmd_read_logs', { lines: 500 }));

  // The lines arrive after the dialog took its initial focus: move it to the log so the arrow keys scroll it,
  // unless the user already moved it elsewhere.
  function focusLog(el: HTMLPreElement) {
    queueMicrotask(() => {
      const active = document.activeElement;
      if (active && active !== document.body && !active.classList.contains('logs-close')) return;
      el.focus({ preventScroll: true });
      if (lastInputModality() === 'pointer') quietFocus(el);
    });
  }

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
          {/* Until there are lines to scroll, the focus starts on Close, never on "Open folder" (it opens Explorer on Enter). */}
          <button class="btn-secondary logs-close" autofocus={!log()?.lines.length} onClick={closeModal}>Close</button>
        </>
      }
    >
      <Show
        when={!log.error}
        fallback={
          <div class="repo-picker-error" role="alert">
            <span class="load-error-icon" aria-hidden="true">{Icon.warning(14)}</span>
            <span class="repo-picker-error-text">{errorMessage(log.error, 'Could not read the log')}</span>
          </div>
        }
      >
        <Show when={log()?.lines.length} fallback={<p class="settings-hint">{log.loading ? 'Loading…' : 'The log is empty: Gitsu has not reported any warning or error yet.'}</p>}>
          <pre class="logs-view" tabIndex={0} aria-label="Log lines" autofocus ref={focusLog}><For each={log()!.lines}>{(line) => <LogLine line={line} />}</For></pre>
        </Show>
      </Show>
    </ModalFrame>
  );
}
