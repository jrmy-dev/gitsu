// Combined diff of a run of consecutive commits selected in the graph: what the oldest
// commit's parent .. the newest commit changed as a whole, read-only.
import { createEffect, createMemo, createSignal, For, on, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { repoVersion, setSelectedCommitSha } from '../stores/repoStore';
import { diffViewArg, diffViewKey, diffWrap } from '../stores/diffPrefs';
import { parseUnifiedDiff, splitPath, type FileDiff } from '../utils/diffParser';
import { errorMessage } from '../utils/errorHandler';
import { formatCount } from '../utils/diffNotice';
import type { CommitRange } from './graph/selection';
import { DiffBody } from './Diff';
import { createFindHost, DIFF_FIND_SELECTOR, FindBar } from './FindBar';
import { createDiffHighlighter, DiffViewControls } from './fileview/shared';

const NO_LINES = new Set<string>();

/** Header text naming the shown range. */
export function rangeLabel(range: Pick<CommitRange, 'shas' | 'oldest' | 'newest'>): string {
  return `${range.shas.length} consecutive commits: ${range.oldest.slice(0, 7)} … ${range.newest.slice(0, 7)}`;
}

export function RangeDiff(props: { repoId: string | null; range: CommitRange }): JSX.Element {
  const [files, setFiles] = createSignal<FileDiff[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [active, setActive] = createSignal<string | null>(null);
  const [forceLarge, setForceLarge] = createSignal(false);
  const [split, setSplit] = createSignal(false);
  let rootEl: HTMLDivElement | undefined;
  let bodyEl: HTMLDivElement | undefined;
  const find = createFindHost(() => rootEl);

  const key = () => `${props.range.base}..${props.range.newest}`;

  createEffect(on([() => props.repoId, key, repoVersion, diffViewKey], () => {
    const id = props.repoId;
    const { base, newest } = props.range;
    const k = key();
    const viewKey = diffViewKey();
    if (!id) return;
    const current = () => props.repoId === id && key() === k && diffViewKey() === viewKey;
    setLoading(true);
    setError(null);
    invoke<string>('cmd_get_diff', { repoId: id, fromSha: base, toSha: newest, path: null, view: diffViewArg() }).then(
      text => {
        if (!current()) return;
        const parsed = parseUnifiedDiff(text);
        setFiles(parsed);
        setActive(a => (a && parsed.some(f => f.path === a) ? a : parsed[0]?.path ?? null));
        setLoading(false);
      },
      e => {
        if (!current()) return;
        setFiles([]);
        setError(errorMessage(e, 'Could not load the combined diff'));
        setLoading(false);
      },
    );
  }));
  createEffect(on(active, () => setForceLarge(false)));

  const current = createMemo(() => files().find(f => f.path === active()) ?? null);
  const totals = createMemo(() => files().reduce((t, f) => ({ add: t.add + f.additions, del: t.del + f.deletions }), { add: 0, del: 0 }));

  const highlight = createDiffHighlighter(() => {
    const f = current(); const id = props.repoId;
    if (!f || !id || f.binary) return null;
    return {
      repoId: id, file: f,
      old: props.range.base && f.status !== 'added' ? { rev: props.range.base, path: f.oldPath ?? f.path } : null,
      new: f.status === 'deleted' ? null : { rev: props.range.newest, path: f.path },
    };
  });

  return (
    <div class="diff-viewer dv" data-mode="range" ref={rootEl}>
      <div class="dv-head">
        <div class="dv-head-main">
          <div class="dv-subject" title={`Changes from the parent of ${props.range.oldest.slice(0, 7)} to ${props.range.newest.slice(0, 7)}`}>
            Combined changes of {rangeLabel(props.range)}
          </div>
          <div class="dv-meta">
            <span>{files().length} file{files().length === 1 ? '' : 's'} changed</span>
            <span class="dv-dot">·</span>
            <span class="dv-add">+{formatCount(totals().add)}</span>
            <span class="dv-rem">−{formatCount(totals().del)}</span>
          </div>
        </div>
        <button class="dv-close" title="Clear the selection" aria-label="Clear the selection" onClick={() => setSelectedCommitSha(null)}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
        </button>
      </div>
      <div class="dv-main">
        <div class="dv-files">
          <For each={files()}>
            {(f) => (
              <button class="dv-file" classList={{ active: active() === f.path }} title={f.oldPath && f.oldPath !== f.path ? `${f.oldPath} → ${f.path}` : f.path}
                onClick={() => setActive(f.path)}>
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
          <Show when={!loading() && !error() && files().length === 0}>
            <div class="dv-files-empty">No file changes</div>
          </Show>
        </div>
        <div class="dv-content">
          <Show when={active()} fallback={<div class="dv-empty" classList={{ 'dv-error': !!error() }}>{error() ?? (loading() ? 'Loading diff…' : '')}</div>}>
            <div class="dv-toolbar">
              <span class="dv-file-path" title={active()!}>
                <span class="wt-dir">{splitPath(active()!).dir}</span>{splitPath(active()!).name}
              </span>
              <div class="diff-toolbar-right">
                <div class="diff-seg">
                  <button class="diff-seg-btn" classList={{ active: !split() }} aria-pressed={!split()} onClick={() => setSplit(false)}>Inline</button>
                  <button class="diff-seg-btn" classList={{ active: split() }} aria-pressed={split()} onClick={() => setSplit(true)}>Split</button>
                </div>
                <DiffViewControls />
              </div>
            </div>
            <Show when={find.open()}>
              <FindBar root={() => bodyEl} selector={DIFF_FIND_SELECTOR} onClose={find.close} />
            </Show>
            <div class="dv-body" ref={bodyEl}>
              <DiffBody
                file={current()}
                loading={loading()}
                error={error()}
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
                wrap={diffWrap()}
              />
            </div>
          </Show>
        </div>
      </div>
    </div>
  );
}
