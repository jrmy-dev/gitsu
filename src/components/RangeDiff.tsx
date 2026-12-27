// Combined diff of a run of consecutive commits selected in the graph: what the oldest
// commit's parent .. the newest commit changed as a whole, read-only.
import { createEffect, createMemo, createSignal, For, on, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { repoVersion } from '../stores/repoStore';
import { diffPrefs, diffViewArg, diffViewKey, diffWrap, setDiffPrefs } from '../stores/diffPrefs';
import { parseUnifiedDiff, splitPath, type FileDiff } from '../utils/diffParser';
import { errorMessage } from '../utils/errorHandler';
import { formatCount } from '../utils/diffNotice';
import type { CommitRange } from './graph/selection';
import { DiffBody, LoadingState } from './Diff';
import { LoadError } from './LoadError';
import { createFindHost, DIFF_FIND_SELECTOR, FindBar } from './FindBar';
import { createDiffHighlighter, createDiffLayout, DiffViewControls, SPLIT_FALLBACK_TITLE } from './fileview/shared';
import { OverflowMenu, type OverflowItem } from './OverflowMenu';
import { createToolbarFit, hiddenAt } from '../utils/toolbarFit';
import { statusClass, statusCode, statusTitle, type WorkdirStatus } from '../utils/fileStatus';

const NO_LINES = new Set<string>();

/** The parsed diff's status in the backend's vocabulary, so the rows carry the same badge as a commit's file list. */
function rangeStatus(f: FileDiff): WorkdirStatus {
  if (f.status === 'added') return 'Added';
  if (f.status === 'deleted') return 'Deleted';
  if (f.status === 'renamed') return { Renamed: f.oldPath ?? f.path };
  return 'Modified';
}

/** Header text naming the shown range. */
export function rangeLabel(range: Pick<CommitRange, 'shas' | 'oldest' | 'newest'>): string {
  return `${range.shas.length} commits · ${range.oldest.slice(0, 7)} … ${range.newest.slice(0, 7)}`;
}

export function RangeDiff(props: { repoId: string | null; range: CommitRange }): JSX.Element {
  const [files, setFiles] = createSignal<FileDiff[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [active, setActive] = createSignal<string | null>(null);
  const [forceLarge, setForceLarge] = createSignal(false);
  const [wantSplit, setSplit] = createSignal(false);
  // Same law as the commit diff: under the minimum width Split is refused and the choice is kept for a wider pane.
  const layout = createDiffLayout();
  const split = () => wantSplit() && layout.splitAvailable();
  const [retry, setRetry] = createSignal(0);
  let rootEl: HTMLDivElement | undefined;
  let bodyEl: HTMLDivElement | undefined;
  const find = createFindHost(() => rootEl);

  const key = () => `${props.range.base}..${props.range.newest}`;

  createEffect(on([() => props.repoId, key, repoVersion, diffViewKey, retry], () => {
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

  // Ignore whitespace and Wrap fold into "…" first, as in the commit diff, instead of wrapping the bar at min.
  const fit = createToolbarFit(7);
  createEffect(() => { active(); split(); fit.refit(); });
  const overflowItems = (): OverflowItem[] => [
    { label: 'Ignore whitespace', checked: diffPrefs().ignoreWhitespace, onClick: () => setDiffPrefs({ ignoreWhitespace: !diffPrefs().ignoreWhitespace }) },
    { label: 'Wrap long lines', checked: diffWrap(), onClick: () => setDiffPrefs({ wrap: !diffWrap() }) },
  ].filter(() => hiddenAt(fit.level(), 7));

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
    <div class="diff-viewer dv" data-mode="range" ref={(el) => { rootEl = el; layout.bind(el); }}>
      <div class="dv-head">
        <div class="dv-head-main">
          {/* One title: the range itself says these are the combined changes of consecutive commits. */}
          <div class="dv-subject" data-tip={`Changes from the parent of ${props.range.oldest.slice(0, 7)} to ${props.range.newest.slice(0, 7)}`}>
            {rangeLabel(props.range)}
          </div>
          <div class="dv-meta">
            {/* Worded like the commit header: a zero side is dropped, not shown as "+0". */}
            <span>{files().length} file{files().length === 1 ? '' : 's'}</span>
            <Show when={totals().add > 0}><span class="dv-add">+{formatCount(totals().add)}</span></Show>
            <Show when={totals().del > 0}><span class="dv-rem">−{formatCount(totals().del)}</span></Show>
          </div>
        </div>
      </div>
      <div class="dv-main">
        <div class="dv-files">
          <For each={files()}>
            {(f) => (
              <button class="dv-file" classList={{ active: active() === f.path }} title={f.oldPath && f.oldPath !== f.path ? `${f.oldPath} → ${f.path}` : f.path}
                onClick={() => setActive(f.path)}>
                <span class={`file-status-badge wt-stat-${statusClass(rangeStatus(f))}`} title={statusTitle(rangeStatus(f))}>{statusCode(rangeStatus(f))}</span>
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
          <Show when={active()} fallback={
            <Show when={error()} fallback={loading() ? <LoadingState text="Loading diff…" /> : <div class="dv-empty" />}>
              <div class="dv-empty">
                <LoadError title="Could not load the combined diff" error={error()} fallback="Could not load the combined diff" onRetry={() => setRetry(n => n + 1)} />
              </div>
            </Show>
          }>
            <div class="dv-toolbar has-overflow" data-hide={fit.level()} ref={fit.bind}>
              <span class="dv-file-path" title={active()!}>
                <span class="wt-dir">{splitPath(active()!).dir}</span>{splitPath(active()!).name}
              </span>
              <div class="diff-toolbar-right">
                <div class="diff-seg">
                  <button class="diff-seg-btn" classList={{ active: !split() }} aria-pressed={!split()} onClick={() => setSplit(false)}>Inline</button>
                  <button class="diff-seg-btn" classList={{ active: split() }} aria-pressed={split()}
                    aria-disabled={layout.splitAvailable() ? undefined : 'true'} title={layout.splitAvailable() ? undefined : SPLIT_FALLBACK_TITLE}
                    onClick={() => { if (layout.splitAvailable()) setSplit(true); }}>Split</button>
                </div>
                <DiffViewControls />
                <OverflowMenu items={overflowItems()} />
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
                onRetry={() => setRetry(n => n + 1)}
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
