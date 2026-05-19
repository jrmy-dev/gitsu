import { createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './modals/ModalFrame';
import { closeModal } from '../stores/appStore';
import { getActiveRepo } from '../stores/repoStore';
import type { ConflictFile } from '../types';

type Resolution = 'ours' | 'theirs' | 'both' | 'manual' | null;

export function ConflictResolver() {
  const [files,       setFiles]       = createSignal<ConflictFile[]>([]);
  const [activeFile,  setActiveFile]  = createSignal<string | null>(null);
  const [resolutions, setResolutions] = createSignal<Record<string, Record<number, Resolution>>>({});

  invoke<ConflictFile[]>('cmd_get_conflicts', { repoId: getActiveRepo()?.id })
    .then(f => { setFiles(f); if (f.length) setActiveFile(f[0].path); })
    .catch(() => {});

  function setHunkResolution(path: string, hunkIndex: number, res: Resolution) {
    setResolutions(prev => ({
      ...prev,
      [path]: { ...(prev[path] ?? {}), [hunkIndex]: res },
    }));
  }

  const activeConflict = () => files().find(f => f.path === activeFile());
  const unresolvedCount = () => {
    let n = 0;
    for (const f of files()) {
      const res = resolutions()[f.path] ?? {};
      if (!Object.values(res).some(v => v !== null)) n++;
    }
    return n;
  };

  async function continueMerge() {
    await invoke('cmd_complete_merge', { repoId: getActiveRepo()?.id });
    closeModal();
  }

  async function abortMerge() {
    await invoke('cmd_abort_merge', { repoId: getActiveRepo()?.id });
    closeModal();
  }

  const CHIPS: { label: string; value: Resolution }[] = [
    { label: 'Ours',   value: 'ours' },
    { label: 'Theirs', value: 'theirs' },
    { label: 'Both',   value: 'both' },
    { label: 'Manual', value: 'manual' },
  ];

  return (
    <ModalFrame
      title="Resolve Conflicts"
      subtitle="Choose Ours, Theirs, Both, or edit manually for each hunk"
      width="1140px"
      footer={
        <>
          <button class="btn-danger" onClick={abortMerge}>Abort merge</button>
          <div style="flex:1;font-size:12px;color:var(--fg-3)">
            {unresolvedCount() > 0
              ? <span style="color:var(--removed)">{unresolvedCount()} unresolved · cannot continue</span>
              : <span style="color:var(--feat)">All conflicts resolved</span>}
          </div>
          <button class="btn-primary" disabled={unresolvedCount() > 0} onClick={continueMerge}>
            Continue merge
          </button>
        </>
      }
    >
      <div class="conflict-resolver">
        <div class="conflict-file-list">
          <For each={files()}>
            {(f) => {
              const res = () => resolutions()[f.path] ?? {};
              const resolved = () => Object.values(res()).some(v => v !== null);
              return (
                <div
                  class="conflict-file-row"
                  classList={{ active: activeFile() === f.path }}
                  onClick={() => setActiveFile(f.path)}
                >
                  <svg width="13" height="13" viewBox="0 0 13 13" fill="none">
                    <Show when={resolved()}>
                      <path d="M2.5 6.5l2.5 2.5 5-5" stroke="var(--feat)" stroke-width="1.3" stroke-linecap="round"/>
                    </Show>
                    <Show when={!resolved()}>
                      <path d="M6.5 3v4M6.5 9v1" stroke="var(--removed)" stroke-width="1.3" stroke-linecap="round"/>
                    </Show>
                  </svg>
                  <span class="conflict-file-name">{f.path.split('/').pop()}</span>
                </div>
              );
            }}
          </For>
        </div>

        <div class="conflict-hunks">
          <Show when={activeConflict()}>
            <div class="conflict-hunk-card">
              <div class="conflict-hunk-header">
                <span class="conflict-hunk-label">Hunk 1</span>
                <div class="conflict-chips">
                  <For each={CHIPS}>
                    {(chip) => (
                      <button
                        class="conflict-chip"
                        classList={{ active: resolutions()[activeFile()!]?.[0] === chip.value }}
                        onClick={() => setHunkResolution(activeFile()!, 0, chip.value)}
                      >
                        {chip.label}
                      </button>
                    )}
                  </For>
                </div>
              </div>
              <div class="conflict-three-pane">
                <div class="conflict-pane">
                  <div class="conflict-pane-header" style="color:var(--feat)">Ours · {getActiveRepo()?.branch}</div>
                  <pre class="conflict-pane-code">{activeConflict()!.ours}</pre>
                </div>
                <div class="conflict-pane" style="border-left:1px solid var(--border);border-right:1px solid var(--border)">
                  <div class="conflict-pane-header" style="color:var(--fg-3)">Base</div>
                  <pre class="conflict-pane-code">{activeConflict()!.base ?? ''}</pre>
                </div>
                <div class="conflict-pane">
                  <div class="conflict-pane-header" style="color:#7a5cd9">Theirs</div>
                  <pre class="conflict-pane-code">{activeConflict()!.theirs}</pre>
                </div>
              </div>
            </div>
          </Show>
        </div>
      </div>
    </ModalFrame>
  );
}
