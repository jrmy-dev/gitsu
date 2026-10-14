// Commits that touched one file (renames followed), with the file's diff in the selected one.
import { createEffect, createSignal, For, on, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { diffMode, repoVersion } from '../../stores/repoStore';
import { diffViewArg, diffWrap } from '../../stores/diffPrefs';
import { revealCommit, showFileViewTab } from '../../stores/fileViewStore';
import { parseUnifiedDiff, type FileDiff } from '../../utils/diffParser';
import { errorMessage } from '../../utils/errorHandler';
import { isImagePath } from '../../utils/textFile';
import type { FileHistoryEntry } from '../../types';
import { DiffBody } from '../Diff';
import { ImageDiff } from './ImageDiff';
import { createDiffHighlighter, DiffViewControls, useChangeNavigation, type SideRef } from './shared';
import { restoreFiles } from '../../workfileActions';

const PAGE = 100;

export function relativeAge(secs: number, now = Date.now() / 1000): string {
  const d = Math.max(0, now - secs);
  if (d < 60) return 'just now';
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86400) return `${Math.floor(d / 3600)} h ago`;
  if (d < 86400 * 30) return `${Math.floor(d / 86400)} d ago`;
  if (d < 86400 * 365) return `${Math.floor(d / (86400 * 30))} mo ago`;
  return `${Math.floor(d / (86400 * 365))} y ago`;
}

function sidesOf(e: FileHistoryEntry): { old: SideRef | null; new: SideRef | null } {
  const parent = e.parents[0];
  return {
    old: parent && e.status !== 'A' ? { rev: parent, path: e.old_path ?? e.path } : null,
    new: e.status === 'D' ? null : { rev: e.sha, path: e.path },
  };
}

export function FileHistoryView(props: { repoId: string; path: string }): JSX.Element {
  const [entries, setEntries] = createSignal<FileHistoryEntry[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [more, setMore] = createSignal(false);
  const [selected, setSelected] = createSignal<string | null>(null);
  let listReq = 0;

  async function loadPage(skip: number) {
    const { repoId, path } = props;
    const id = ++listReq;
    setLoading(true);
    try {
      const page = await invoke<FileHistoryEntry[]>('cmd_file_history', { repoId, path, skip, limit: PAGE });
      if (id !== listReq) return;
      const all = skip === 0 ? page : [...entries(), ...page];
      setEntries(all);
      setMore(page.length === PAGE);
      setError(null);
      if (!all.some(e => e.sha === selected())) setSelected(all[0]?.sha ?? null);
    } catch (e) {
      if (id === listReq) setError(errorMessage(e, 'Could not load the file history'));
    } finally {
      if (id === listReq) setLoading(false);
    }
  }

  createEffect(on([() => props.repoId, () => props.path, repoVersion], () => { void loadPage(0); }));

  const entry = () => entries().find(e => e.sha === selected()) ?? null;

  // ── Diff of the file in the selected commit ────────────────────────────────
  const [diff, setDiff] = createSignal<{ sha: string; file: FileDiff | null } | null>(null);
  const [diffErr, setDiffErr] = createSignal<string | null>(null);
  const [forceLarge, setForceLarge] = createSignal(false);
  let diffReq = 0;
  createEffect(() => {
    const e = entry();
    const repoId = props.repoId;
    const view = diffViewArg();
    const id = ++diffReq;
    setForceLarge(false);
    if (!e) { setDiff(null); return; }
    setDiffErr(null);
    // Renames: diff the whole commit so the old side is not filtered out.
    const renamed = !!e.old_path && e.old_path !== e.path;
    invoke<string>('cmd_get_diff', { repoId, fromSha: e.parents[0] ?? '', toSha: e.sha, path: renamed ? null : e.path, view }).then(
      text => {
        if (id !== diffReq) return;
        const files = parseUnifiedDiff(text);
        const f = files.find(x => x.newPath === e.path) ?? files.find(x => x.path === e.path || x.oldPath === e.path) ?? null;
        setDiff({ sha: e.sha, file: f });
      },
      err => { if (id === diffReq) { setDiff(null); setDiffErr(errorMessage(err)); } },
    );
  });

  const currentDiff = () => (diff()?.sha === selected() ? diff()!.file : null);
  const highlight = createDiffHighlighter(() => {
    const e = entry(); const f = currentDiff();
    return e && f ? { repoId: props.repoId, file: f, ...sidesOf(e) } : null;
  });

  let bodyEl: HTMLDivElement | undefined;
  useChangeNavigation(() => bodyEl);

  function onListKey(ev: KeyboardEvent) {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    const list = entries();
    const i = list.findIndex(x => x.sha === selected());
    const next = list[Math.max(0, Math.min(list.length - 1, i + (ev.key === 'ArrowDown' ? 1 : -1)))];
    if (next) { setSelected(next.sha); ev.preventDefault(); }
  }

  return (
    <div class="fv-history">
      <div class="fv-history-list" tabIndex={0} onKeyDown={onListKey} aria-label="Commits that changed this file">
        <Show when={!error()} fallback={<div class="dv-empty dv-error">{error()}</div>}>
          <For each={entries()}>
            {(e) => (
              <button class="fv-commit" classList={{ active: e.sha === selected() }} onClick={() => setSelected(e.sha)}
                title={`${e.message}\n${e.author} · ${new Date(e.date * 1000).toLocaleString('en')}`}>
                <span class="fv-commit-msg">{e.message || '(no message)'}</span>
                <span class="fv-commit-meta">
                  <span class={`fv-status fv-status-${e.status}`}>{e.status}</span>
                  <span>{e.author}</span>
                  <span class="dv-dot">·</span>
                  <span>{relativeAge(e.date)}</span>
                  <span class="fv-sha">{e.sha.slice(0, 7)}</span>
                </span>
                <Show when={e.old_path && e.old_path !== e.path}>
                  <span class="fv-commit-rename">renamed from {e.old_path}</span>
                </Show>
              </button>
            )}
          </For>
          <Show when={!loading() && entries().length === 0}>
            <div class="dv-files-empty">No commit changed this file yet.</div>
          </Show>
          <Show when={more()}>
            <button class="diff-tool-btn fv-more" disabled={loading()} onClick={() => void loadPage(entries().length)}>
              {loading() ? 'Loading…' : 'Load more'}
            </button>
          </Show>
        </Show>
      </div>
      <div class="dv-content">
        <Show when={entry()} fallback={<div class="dv-empty">{loading() ? 'Loading history…' : 'Select a commit'}</div>}>
          {(e) => (
            <>
              <div class="dv-toolbar">
                <span class="dv-file-path" title={e().path}>{e().message || '(no message)'}</span>
                <div class="diff-toolbar-right">
                  <DiffViewControls />
                  <button class="diff-tool-btn" title="Select this commit in the graph" onClick={() => revealCommit(e().sha)}>Show in graph</button>
                  <button class="diff-tool-btn" title={`Write ${props.path} as it is in this commit to the working tree and the index`}
                    onClick={() => void restoreFiles({ repoId: props.repoId, rev: e().sha, revLabel: e().sha.slice(0, 7), paths: [props.path], sources: [e().path] })}>
                    Reset file to {e().sha.slice(0, 7)}
                  </button>
                  <Show when={e().parents[0]}>
                    <button class="diff-tool-btn" title={`Write ${props.path} as it was before this commit`}
                      onClick={() => void restoreFiles({
                        repoId: props.repoId, rev: e().parents[0]!, revLabel: `before ${e().sha.slice(0, 7)}`,
                        paths: [props.path], sources: [e().old_path ?? e().path],
                      })}>Restore before</button>
                  </Show>
                  <Show when={e().status !== 'D'}>
                    {/* The file's path in that commit: it differs before a rename. */}
                    <button class="diff-tool-btn" onClick={() => void showFileViewTab('blame', e().sha, false, e().path)}>Blame here</button>
                    <button class="diff-tool-btn" onClick={() => void showFileViewTab('file', e().sha, false, e().path)}>View file</button>
                  </Show>
                </div>
              </div>
              <div class="dv-body" ref={bodyEl}>
                <Show when={isImagePath(e().path)} fallback={
                  <DiffBody
                    file={currentDiff()}
                    loading={!diff() || diff()!.sha !== e().sha}
                    error={diffErr()}
                    forceLarge={forceLarge()}
                    onForceLarge={() => setForceLarge(true)}
                    split={diffMode() === 'split'}
                    canStageHunks={false}
                    busy={false}
                    onStageHunk={() => {}}
                    selected={new Set<string>()}
                    onLineClick={() => {}}
                    blame={null}
                    highlight={highlight}
                    wrap={diffWrap()}
                  />
                }>
                  <ImageDiff repoId={props.repoId} {...sidesOf(e())} />
                </Show>
              </div>
            </>
          )}
        </Show>
      </div>
    </div>
  );
}
