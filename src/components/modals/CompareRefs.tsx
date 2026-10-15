import { createResource, createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { parseUnifiedDiff, splitPath, type FileDiff } from '../../utils/diffParser';
import { errorMessage } from '../../utils/errorHandler';
import { DiffBody } from '../Diff';

export interface CompareRefsProps { base: string; target: string }

const NO_LINES = new Set<string>();

/** Short label of a compared side: abbreviated SHA, "working copy" for WIP, else the ref name. */
export function compareLabel(ref: string): string {
  if (ref === 'WIP') return 'working copy';
  return /^[0-9a-f]{40}$/i.test(ref) ? ref.slice(0, 7) : ref;
}

/** Read-only diff between two refs (branch drag & drop "Compare"): what `target` adds over `base`. */
export function CompareRefs(props: { repoId: string; refs: CompareRefsProps }) {
  const [active, setActive] = createSignal<string | null>(null);
  const [forceLarge, setForceLarge] = createSignal(false);

  const [diff] = createResource(
    () => ({ repoId: props.repoId, ...props.refs }),
    async ({ repoId, base, target }): Promise<{ files: FileDiff[]; error: string | null }> => {
      try {
        const text = await invoke<string>('cmd_get_diff', { repoId, fromSha: base, toSha: target, path: null });
        const files = parseUnifiedDiff(text);
        setActive(files[0]?.path ?? null);
        return { files, error: null };
      } catch (e) {
        return { files: [], error: errorMessage(e, 'Could not compare') };
      }
    },
  );

  const files = () => diff()?.files ?? [];
  const current = () => files().find(f => f.path === active()) ?? null;

  return (
    <ModalFrame
      title={`Compare ${compareLabel(props.refs.base)} … ${compareLabel(props.refs.target)}`}
      subtitle={`Changes in ${compareLabel(props.refs.target)} relative to ${compareLabel(props.refs.base)}`}
      width="1100px"
      footer={<button class="btn-secondary" onClick={closeModal}>Close</button>}
    >
      <Show when={!diff.loading} fallback={<div class="file-viewer-status"><span class="spinner" /> Comparing…</div>}>
        <Show when={!diff()?.error} fallback={<div class="file-viewer-status error" role="alert">{diff()?.error}</div>}>
          <Show when={files().length > 0} fallback={<div class="file-viewer-status">No differences.</div>}>
            <div class="compare-layout">
              <div class="compare-files dv-files">
                <For each={files()}>
                  {(f) => (
                    <button
                      class="dv-file"
                      classList={{ active: active() === f.path }}
                      title={f.oldPath && f.oldPath !== f.path ? `${f.oldPath} → ${f.path}` : f.path}
                      onClick={() => { setActive(f.path); setForceLarge(false); }}
                    >
                      <span class="dv-file-name">
                        <span class="wt-name">{splitPath(f.path).name}</span>
                        <Show when={splitPath(f.path).dir}><span class="wt-dir"> {splitPath(f.path).dir}</span></Show>
                      </span>
                      <span class="wt-lines">
                        <Show when={f.additions > 0}><span class="add">+{f.additions}</span></Show>
                        <Show when={f.deletions > 0}><span class="rem">−{f.deletions}</span></Show>
                      </span>
                    </button>
                  )}
                </For>
              </div>
              <div class="compare-body dv-body">
                <DiffBody
                  file={current()}
                  loading={false}
                  error={null}
                  forceLarge={forceLarge()}
                  onForceLarge={() => setForceLarge(true)}
                  split={false}
                  canStageHunks={false}
                  busy={false}
                  onStageHunk={() => {}}
                  selected={NO_LINES}
                  onLineClick={() => {}}
                  blame={null}
                />
              </div>
            </div>
          </Show>
        </Show>
      </Show>
    </ModalFrame>
  );
}
