// Whole-file blame: working tree (uncommitted lines marked) or any revision, with a commit
// gutter (author, age, summary, age heat) once per run of lines.
import { createEffect, createMemo, createSignal, For, Index, on, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { repoVersion } from '../../stores/repoStore';
import { diffWrap } from '../../stores/diffPrefs';
import { chosenEncoding, revealCommit, WORKTREE } from '../../stores/fileViewStore';
import { errorMessage } from '../../utils/errorHandler';
import type { FileBlameDTO, FileBlameLine } from '../../types';
import { CodeText, createTextHighlighter } from './shared';
import { createFindHost, FindBar } from '../FindBar';
import { LoadError } from '../LoadError';
import { LoadingState } from '../Diff';
import { exactDate, formatDate } from '../../utils/dateFormat';

/** Above this many lines the blame is not rendered until asked. */
const LARGE_FILE_LINES = 5000;

/** 0 (oldest commit of the file) … 1 (newest); null for uncommitted lines. */
export function blameHeat(lines: readonly Pick<FileBlameLine, 'date' | 'committed'>[]): (date: number) => number {
  let min = Infinity;
  let max = -Infinity;
  for (const l of lines) {
    if (!l.committed) continue;
    if (l.date < min) min = l.date;
    if (l.date > max) max = l.date;
  }
  return (date: number) => (max > min ? (date - min) / (max - min) : 1);
}

/** Consecutive lines of one commit, as [start, end) ranges over the first `count` lines. */
export interface BlameRun { start: number; end: number; sha: string | undefined }
export function blameRuns(blame: readonly Pick<FileBlameLine, 'sha'>[], count: number): BlameRun[] {
  const runs: BlameRun[] = [];
  for (let i = 0; i < count; i++) {
    const last = runs[runs.length - 1];
    // A line without blame data never joins a run.
    if (last && blame[i] && blame[i - 1] && blame[i - 1].sha === blame[i].sha) last.end = i + 1;
    else runs.push({ start: i, end: i + 1, sha: blame[i]?.sha });
  }
  return runs;
}

export function BlameView(props: { repoId: string; path: string; rev: string }): JSX.Element {
  const [data, setData] = createSignal<FileBlameDTO | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [showAll, setShowAll] = createSignal(false);
  const [reloadTick, setReloadTick] = createSignal(0);
  let req = 0;
  let rootEl: HTMLDivElement | undefined;
  let bodyEl: HTMLDivElement | undefined;
  const find = createFindHost(() => rootEl);

  createEffect(on([() => props.repoId, () => props.path, () => props.rev, repoVersion, reloadTick], () => {
    const { repoId, path, rev } = props;
    const id = ++req;
    setError(null);
    // Same encoding as the file tab, so both show the same text.
    const encoding = chosenEncoding.get(`${repoId}:${path}`) ?? null;
    invoke<FileBlameDTO>('cmd_get_file_blame', { repoId, path, rev: rev === WORKTREE ? null : rev, encoding }).then(
      d => { if (id === req) setData(d); },
      e => { if (id === req) { setData(null); setError(errorMessage(e, 'Could not blame this file')); } },
    );
  }));
  // A binary file is a state of the file, not a failure: no Retry, no raw backend text.
  const binary = () => /is a binary file/i.test(error() ?? '');

  const tokens = createTextHighlighter(() => {
    const d = data();
    return d ? { path: props.path, text: d.lines.join('\n') } : null;
  });
  const heat = createMemo(() => blameHeat(data()?.blame ?? []));
  const visible = () => {
    const d = data();
    if (!d) return [];
    return showAll() ? d.lines : d.lines.slice(0, LARGE_FILE_LINES);
  };

  // Run objects are reused while their range and commit are unchanged, so a data refresh
  // (window focus) does not rebuild the rows and lose scroll, selection and find highlights.
  let runCache = new Map<string, BlameRun>();
  const runs = createMemo(() => {
    const d = data();
    if (!d) return [];
    const next = new Map<string, BlameRun>();
    const out = blameRuns(d.blame, visible().length).map(r => {
      const key = `${r.start}:${r.end}:${r.sha}`;
      const hit = runCache.get(key) ?? r;
      next.set(key, hit);
      return hit;
    });
    runCache = next;
    return out;
  });

  return (
    <div class="dv-content fv-blame" ref={rootEl}>
      <Show when={!error()} fallback={
        <Show when={!binary()} fallback={
          <div class="dv-empty dv-state">
            <div class="dv-state-title">Binary file</div>
            <div class="dv-state-sub">No line history to show</div>
          </div>
        }>
          <div class="dv-empty">
            <LoadError title="Could not blame the file" error={error()} fallback="Could not blame the file" onRetry={() => setReloadTick(t => t + 1)} />
          </div>
        </Show>
      }>
        <Show when={data()} fallback={<LoadingState text="Loading blame…" />}>
          {(d) => (
            <>
            <Show when={find.open()}>
              <FindBar root={() => bodyEl} selector=".dv-code" onClose={find.close} />
            </Show>
            <div class="dv-body" ref={bodyEl}>
              <div class="dv-lines fv-blame-lines" classList={{ wrap: diffWrap() }}>
                <For each={runs()}>
                  {(run) => {
                    const b = () => d().blame[run.start];
                    return (
                      <div class="fv-blame-run" classList={{ uncommitted: !b()?.committed }}>
                        <span
                          class="fv-blame-gutter"
                          classList={{ clickable: !!b()?.committed }}
                          style={{ '--heat': b()?.committed ? heat()(b()!.date) : 0 }}
                          title={b()?.committed
                            ? `${b()!.sha.slice(0, 7)} · ${b()!.author} · ${new Date(b()!.date * 1000).toLocaleString('en')}
${b()!.message}
Click to select the commit in the graph`
                            : 'Not committed yet'}
                          onClick={() => { const x = b(); if (x?.committed) revealCommit(x.sha); }}
                        >
                          {/* Sticky so a run that starts above the viewport still names its commit. */}
                          <span class="fv-blame-note">
                            <Show when={b()?.committed} fallback={<span class="fv-blame-msg">Not committed yet</span>}>
                              <span class="fv-blame-author">{b()!.author}</span>
                              <span class="fv-blame-age" title={exactDate(b()!.date)}>{formatDate(b()!.date, 'short')}</span>
                              <span class="fv-blame-msg">{b()!.message}</span>
                            </Show>
                          </span>
                        </span>
                        <div class="fv-blame-rows">
                          <Index each={visible().slice(run.start, run.end)}>
                            {(text, j) => (
                              <div class="fv-blame-row">
                                <span class="dv-ln">{run.start + j + 1}</span>
                                <span class="dv-code"><CodeText text={text()} segs={tokens()?.[run.start + j]} /></span>
                              </div>
                            )}
                          </Index>
                        </div>
                      </div>
                    );
                  }}
                </For>
              </div>
              <Show when={!showAll() && d().lines.length > LARGE_FILE_LINES}>
                <div class="dv-empty">
                  Showing the first {LARGE_FILE_LINES.toLocaleString('en')} of {d().lines.length.toLocaleString('en')} lines.
                  <button class="diff-tool-btn" onClick={() => setShowAll(true)}>Show all</button>
                </div>
              </Show>
              <Show when={d().lines.length === 0}>
                <div class="dv-empty">Empty file.</div>
              </Show>
            </div>
            </>
          )}
        </Show>
      </Show>
    </div>
  );
}
