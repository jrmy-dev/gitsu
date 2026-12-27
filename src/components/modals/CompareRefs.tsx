import { createResource, createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { parseUnifiedDiff, splitPath, type FileDiff } from '../../utils/diffParser';
import { errorMessage } from '../../utils/errorHandler';
import { statusClass, statusCode, statusTitle, type WorkdirStatus } from '../../utils/fileStatus';
import { DiffBody } from '../Diff';
import { createDiffHighlighter } from '../fileview/shared';
import type { CommitInfo } from '../../types';

export interface CompareRefsProps { base: string; target: string }

const NO_LINES = new Set<string>();

/** The diff's status in the working-tree vocabulary, so the rows share the list badge. */
function fileStatus(f: FileDiff): WorkdirStatus {
  if (f.status === 'renamed') return { Renamed: f.oldPath ?? '' } as WorkdirStatus;
  return f.status === 'added' ? 'Added' : f.status === 'deleted' ? 'Deleted' : 'Modified';
}

/** Short label of a compared side: abbreviated SHA, "working copy" for WIP, else the ref name. */
export function compareLabel(ref: string): string {
  if (ref === 'WIP') return 'working copy';
  return /^[0-9a-f]{40}$/i.test(ref) ? ref.slice(0, 7) : ref;
}

const COMMIT_LIMIT = 500;

/** "3 commits by Maya and Leo", "12 commits by Maya, Leo and 3 others"; capped lists read "500+ commits". */
export function commitSpan(list: Pick<CommitInfo, 'author'>[]): string {
  if (!list.length) return 'No commits between them';
  const n = list.length > COMMIT_LIMIT ? `${COMMIT_LIMIT}+ commits` : `${list.length} commit${list.length === 1 ? '' : 's'}`;
  const authors = [...new Set(list.map(c => c.author))];
  const named = authors.length <= 3 ? authors : [...authors.slice(0, 2), `${authors.length - 2} others`];
  const by = named.length === 1 ? named[0] : `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}`;
  return `${n} by ${by}`;
}

/** Read-only diff between two refs (branch drag & drop "Compare"): what `target` adds over `base`. */
export function CompareRefs(props: { repoId: string; refs: CompareRefsProps }) {
  const [active, setActive] = createSignal<string | null>(null);
  const [forceLarge, setForceLarge] = createSignal(false);
  const [split, setSplit] = createSignal(false);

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

  // The title already names both sides: the subtitle says what lies between them.
  const [commits] = createResource(
    () => ({ repoId: props.repoId, ...props.refs }),
    ({ repoId, base, target }) => invoke<CommitInfo[]>('cmd_commits_between', { repoId, base, head: target, limit: COMMIT_LIMIT + 1 }).catch(() => null),
  );
  const subtitle = () => {
    const list = commits();
    if (!list) return `Changes in ${compareLabel(props.refs.target)} relative to ${compareLabel(props.refs.base)}`;
    return commitSpan(list);
  };

  const highlight = createDiffHighlighter(() => {
    const f = current();
    if (!f) return null;
    return {
      repoId: props.repoId, file: f,
      old: f.status !== 'added' ? { rev: props.refs.base, path: f.oldPath ?? f.path } : null,
      new: f.status !== 'deleted' ? { rev: props.refs.target, path: f.path } : null,
    };
  });

  return (
    <ModalFrame
      title={`Compare ${compareLabel(props.refs.base)} … ${compareLabel(props.refs.target)}`}
      subtitle={subtitle()}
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
                      title={`${f.oldPath && f.oldPath !== f.path ? `${f.oldPath} → ${f.path}` : f.path} · ${statusTitle(fileStatus(f))}`}
                      onClick={() => { setActive(f.path); setForceLarge(false); }}
                    >
                      <span class={`file-status-badge wt-stat-${statusClass(fileStatus(f))}`}>{statusCode(fileStatus(f))}</span>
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
              {/* The same file header as the commit diff: which file is shown, and its layout. */}
              <div class="compare-pane">
                <Show when={active()}>
                  {(path) => (
                    <div class="dv-toolbar">
                      <span class="dv-file-path" title={path()}>
                        <span class="wt-dir">{splitPath(path()).dir}</span>{splitPath(path()).name}
                      </span>
                      <div class="diff-toolbar-right">
                        <div class="diff-seg" role="group" aria-label="Diff layout">
                          <button class="diff-seg-btn" classList={{ active: !split() }} aria-pressed={!split()} onClick={() => setSplit(false)}>Inline</button>
                          <button class="diff-seg-btn" classList={{ active: split() }} aria-pressed={split()} onClick={() => setSplit(true)}>Split</button>
                        </div>
                      </div>
                    </div>
                  )}
                </Show>
                <div class="compare-body dv-body">
                  <DiffBody
                    file={current()}
                    loading={false}
                    error={null}
                    forceLarge={forceLarge()}
                    onForceLarge={() => setForceLarge(true)}
                    split={split()}
                    canStageHunks={false}
                    busy={false}
                    onStageHunk={() => {}}
                    selected={NO_LINES}
                    onLineClick={() => {}}
                    blame={null}
                    highlight={highlight}
                  />
                </div>
              </div>
            </div>
          </Show>
        </Show>
      </Show>
    </ModalFrame>
  );
}
