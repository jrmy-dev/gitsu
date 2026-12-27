// Restore some files of a commit (or their version before it) into the working tree and index.
import { createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { ModalFrame } from './ModalFrame';
import type { WorkdirStatus } from '../../utils/fileStatus';
import { statusClass, statusCode, statusTitle } from '../../utils/fileStatus';
import { restoreFiles } from '../../workfileActions';
import { plural } from '../../utils/dialogCopy';

export interface RestoreFilesProps {
  repoId: string;
  sha: string;
  /** First parent; null for a root commit (nothing before it). */
  parent: string | null;
  files: { path: string; status: WorkdirStatus }[];
  /** Pre-checked paths. */
  initial: string[];
  onClose: () => void;
}

/** The path a file had in the parent: its old name when the commit renamed it. */
function pathBefore(f: { path: string; status: WorkdirStatus }): string {
  return typeof f.status === 'object' && f.status && 'Renamed' in f.status ? f.status.Renamed : f.path;
}

export function RestoreFiles(props: RestoreFilesProps): JSX.Element {
  const [checked, setChecked] = createSignal(new Set(props.initial));
  const [busy, setBusy] = createSignal(false);
  const short = props.sha.slice(0, 7);
  const toggle = (p: string, on: boolean) => {
    const next = new Set(checked());
    if (on) next.add(p); else next.delete(p);
    setChecked(next);
  };
  const picked = () => props.files.filter(f => checked().has(f.path));

  async function restore(before: boolean) {
    const files = picked();
    if (!files.length || busy()) return;
    setBusy(true);
    try {
      const ok = await restoreFiles({
        repoId: props.repoId,
        rev: before ? props.parent! : props.sha,
        revLabel: before ? `before ${short}` : short,
        paths: files.map(f => f.path),
        sources: before ? files.map(pathBefore) : undefined,
      });
      if (ok) props.onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title={`Restore files from ${short}?`}
      width={520}
      busy={busy()}
      onClose={props.onClose}
      footer={
        <>
          <button class="btn-secondary" autofocus disabled={busy()} onClick={props.onClose}>Cancel</button>
          <button class="btn-secondary" disabled={busy() || !picked().length || !props.parent}
            title={props.parent ? 'The files as they were before this commit' : 'This commit has no parent'}
            onClick={() => void restore(true)}>Restore before {short}</button>
          {/* Not red: files with uncommitted changes get their own confirm before anything is overwritten. */}
          <button class="btn-primary" disabled={busy() || !picked().length} onClick={() => void restore(false)}>
            {picked().length ? `Restore ${plural(picked().length, 'file')}` : 'Restore files'}
          </button>
        </>
      }
    >
      <div class="modal-form restore-files">
        <p class="restore-files-hint">The checked files are written to the working tree and staged. A file absent from the chosen version is deleted. Files with uncommitted changes ask for a second confirmation before they are overwritten.</p>
        {/* Bulk selection only means something with several files. */}
        <Show when={props.files.length > 1}>
          <div class="restore-files-actions">
            <button class="diff-tool-btn" onClick={() => setChecked(new Set(props.files.map(f => f.path)))}>Select all</button>
            <button class="diff-tool-btn" onClick={() => setChecked(new Set<string>())}>Select none</button>
          </div>
        </Show>
        <div class="restore-files-list" role="group" aria-label="Files">
          <For each={props.files}>
            {(f) => (
              <label class="form-checkbox restore-files-row" title={`${f.path} · ${statusTitle(f.status)}`}>
                <input type="checkbox" checked={checked().has(f.path)} onChange={e => toggle(f.path, e.currentTarget.checked)} />
                <span class={`file-status-badge wt-stat-${statusClass(f.status)}`}>{statusCode(f.status)}</span>
                <span class="restore-files-path">{f.path}</span>
              </label>
            )}
          </For>
          <Show when={!props.files.length}><div class="dv-files-empty">No file changes</div></Show>
        </div>
      </div>
    </ModalFrame>
  );
}
