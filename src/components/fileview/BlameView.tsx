// Whole-file blame: working tree (uncommitted lines marked) or any revision, with a commit
// gutter (author, age, summary, age heat) on the first line of each run.
import { createEffect, createMemo, createSignal, For, on, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { repoVersion } from '../../stores/repoStore';
import { diffWrap } from '../../stores/diffPrefs';
import { revealCommit, WORKTREE } from '../../stores/fileViewStore';
import { errorMessage } from '../../utils/errorHandler';
import type { FileBlameDTO, FileBlameLine } from '../../types';
import { CodeText, createTextHighlighter } from './shared';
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

export function BlameView(props: { repoId: string; path: string; rev: string }): JSX.Element {
  const [data, setData] = createSignal<FileBlameDTO | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [showAll, setShowAll] = createSignal(false);
  let req = 0;

  createEffect(on([() => props.repoId, () => props.path, () => props.rev, repoVersion], () => {
    const { repoId, path, rev } = props;
    const id = ++req;
    setError(null);
    invoke<FileBlameDTO>('cmd_get_file_blame', { repoId, path, rev: rev === WORKTREE ? null : rev }).then(
      d => { if (id === req) setData(d); },
      e => { if (id === req) { setData(null); setError(errorMessage(e, 'Could not blame this file')); } },
    );
  }));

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

  return (
    <div class="dv-content fv-blame">
      <Show when={!error()} fallback={<div class="dv-empty dv-error">{error()}</div>}>
        <Show when={data()} fallback={<div class="dv-empty">Loading blame…</div>}>
          {(d) => (
            <div class="dv-body">
              <div class="dv-lines fv-blame-lines" classList={{ wrap: diffWrap() }}>
                <For each={visible()}>
                  {(text, i) => {
                    const b = () => d().blame[i()];
                    const first = () => i() === 0 || d().blame[i() - 1]?.sha !== b()?.sha;
                    return (
                      <div class="fv-blame-row" classList={{ 'run-start': first(), uncommitted: !b()?.committed }}>
                        <span
                          class="fv-blame-gutter"
                          classList={{ clickable: !!b()?.committed }}
                          style={{ '--heat': b()?.committed ? heat()(b()!.date) : 0 }}
                          title={b()?.committed
                            ? `${b()!.sha.slice(0, 7)} · ${b()!.author} · ${new Date(b()!.date * 1000).toLocaleString('en')}\n${b()!.message}\nClick to select the commit in the graph`
                            : 'Not committed yet'}
                          onClick={() => { const x = b(); if (x?.committed) revealCommit(x.sha); }}
                        >
                          <Show when={first()}>
                            <Show when={b()?.committed} fallback={<span class="fv-blame-msg">Not committed yet</span>}>
                              <span class="fv-blame-author">{b()!.author}</span>
                              <span class="fv-blame-age" title={exactDate(b()!.date)}>{formatDate(b()!.date, 'short')}</span>
                              <span class="fv-blame-msg">{b()!.message}</span>
                            </Show>
                          </Show>
                        </span>
                        <span class="dv-ln">{i() + 1}</span>
                        <span class="dv-code"><CodeText text={text} segs={tokens()?.[i()]} /></span>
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
          )}
        </Show>
      </Show>
    </div>
  );
}
