import { createSignal, createEffect, For, Show, onCleanup } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { registerDropTarget, useDraggable } from '../dnd';
import type { DropInfo } from '../dnd';
import { dragging, dragSource } from '../stores/dragStore';
import type { FileChangeDTO } from '../types';
import { Composer } from './Composer';

interface StagingProps { repoId: string | null }

export function Staging(props: StagingProps) {
  const [staged,   setStaged]   = createSignal<FileChangeDTO[]>([]);
  const [unstaged, setUnstaged] = createSignal<FileChangeDTO[]>([]);
  let stagedEl!: HTMLDivElement;
  let unstagedEl!: HTMLDivElement;

  createEffect(async () => {
    const id = props.repoId;
    if (!id) { setStaged([]); setUnstaged([]); return; }
    try {
      const status = await invoke<{ staged: FileChangeDTO[]; unstaged: FileChangeDTO[] }>(
        'cmd_get_status', { repoId: id }
      );
      if (props.repoId !== id) return;
      setStaged(status.staged);
      setUnstaged(status.unstaged);
    } catch {}
  });

  async function stageFile(path: string) {
    await invoke('cmd_stage_file', { repoId: props.repoId, path });
    const id = props.repoId;
    if (!id) return;
    const status = await invoke<{ staged: FileChangeDTO[]; unstaged: FileChangeDTO[] }>(
      'cmd_get_status', { repoId: id }
    );
    setStaged(status.staged); setUnstaged(status.unstaged);
  }

  async function unstageFile(path: string) {
    await invoke('cmd_unstage_file', { repoId: props.repoId, path });
    const id = props.repoId;
    if (!id) return;
    const status = await invoke<{ staged: FileChangeDTO[]; unstaged: FileChangeDTO[] }>(
      'cmd_get_status', { repoId: id }
    );
    setStaged(status.staged); setUnstaged(status.unstaged);
  }

  createEffect(() => {
    if (!stagedEl || !unstagedEl) return;
    const cleanStaged = registerDropTarget(
      stagedEl, { kind: 'stage', id: 'staged-panel' }, ['file'],
      (info: DropInfo) => stageFile(info.sourceId)
    );
    const cleanUnstaged = registerDropTarget(
      unstagedEl, { kind: 'unstage', id: 'unstaged-panel' }, ['file'],
      (info: DropInfo) => unstageFile(info.sourceId)
    );
    onCleanup(() => { cleanStaged(); cleanUnstaged(); });
  });

  const isAccepting = () => !!dragging() && dragSource()?.kind === 'file';

  return (
    <div class="staging-panel">
      <div
        class="staging-section"
        ref={el => stagedEl = el}
        classList={{ 'gitsu-drop-target-accept': isAccepting() }}
      >
        <div class="staging-section-header">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <rect x="1.5" y="1.5" width="9" height="9" rx="2" stroke="var(--feat)" stroke-width="1.2"/>
            <path d="M3.5 6l2 2 3-3" stroke="var(--feat)" stroke-width="1.2" stroke-linecap="round"/>
          </svg>
          <span class="staging-label">STAGED</span>
          <span class="staging-count">{staged().length}</span>
          <Show when={staged().length > 0}>
            <button
              class="staging-action-btn"
              onClick={() => invoke('cmd_unstage_all', { repoId: props.repoId })}
            >Unstage all</button>
          </Show>
        </div>
        <div class="staging-body" classList={{ empty: staged().length === 0 }}>
          <Show when={staged().length === 0}>
            <p class="staging-empty-hint">Drag a file here, or click ✓ below.</p>
          </Show>
          <For each={staged()}>
            {(f) => <FileRow file={f} onUnstage={() => unstageFile(f.path)} />}
          </For>
        </div>
      </div>

      <div
        class="staging-section staging-changes"
        ref={el => unstagedEl = el}
        classList={{ 'gitsu-drop-target-accept': isAccepting() }}
      >
        <div class="staging-section-header">
          <span class="staging-label">CHANGES</span>
          <span class="staging-count">{unstaged().length}</span>
          <Show when={unstaged().length > 0}>
            <button
              class="staging-action-btn accent"
              onClick={() => invoke('cmd_stage_all', { repoId: props.repoId })}
            >Stage all</button>
          </Show>
        </div>
        <div class="staging-body">
          <For each={unstaged()}>
            {(f) => <FileRow file={f} onStage={() => stageFile(f.path)} />}
          </For>
        </div>
      </div>

      <Composer repoId={props.repoId} stagedCount={staged().length} />
    </div>
  );
}

const STATUS_LABELS: Record<string, string> = { M: 'M', A: 'A', D: 'D', R: 'R', '?': '?' };

interface FileRowProps {
  file:       FileChangeDTO;
  onStage?:   () => void;
  onUnstage?: () => void;
}

function FileRow(props: FileRowProps) {
  const dnd = useDraggable({ kind: 'file', id: props.file.path, payload: props.file, ghost: () => null as any });

  return (
    <div class="file-row" onMouseDown={dnd.onMouseDown} style="cursor:grab">
      <input
        type="checkbox"
        class="file-row-check"
        checked={props.file.staged}
        onChange={() => props.file.staged ? props.onUnstage?.() : props.onStage?.()}
        onMouseDown={e => e.stopPropagation()}
      />
      <span class="file-status-badge">{STATUS_LABELS[props.file.status as string] ?? '?'}</span>
      <span class="file-path">{props.file.path}</span>
    </div>
  );
}
