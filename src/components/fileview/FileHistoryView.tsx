// Commits that touched one file (renames followed), with the file's diff in the selected one.
import { createEffect, createSignal, For, on, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { repoVersion } from '../../stores/repoStore';
import { diffPrefs, diffViewArg, diffWrap, setDiffPrefs } from '../../stores/diffPrefs';
import { revealCommit, showFileViewTab } from '../../stores/fileViewStore';
import { parseUnifiedDiff, type FileDiff } from '../../utils/diffParser';
import { exactDate, formatDate } from '../../utils/dateFormat';
import { errorMessage } from '../../utils/errorHandler';
import { isImagePath } from '../../utils/textFile';
import type { FileHistoryEntry } from '../../types';
import { DiffBody, LoadingState } from '../Diff';
import { createFindHost, DIFF_FIND_SELECTOR, FindBar } from '../FindBar';
import { ImageDiff } from './ImageDiff';
import { createDiffHighlighter, createDiffLayout, DiffViewControls, useChangeNavigation, type SideRef } from './shared';
import { restoreFiles } from '../../workfileActions';
import { OverflowMenu, type OverflowItem } from '../OverflowMenu';
import { createToolbarFit, hiddenAt } from '../../utils/toolbarFit';
import { LoadError } from '../LoadError';

const PAGE = 100;
const FILE_STATUS_TITLES: Record<string, string> = { A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed' };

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
  const [diffRetry, setDiffRetry] = createSignal(0);
  let diffReq = 0;
  createEffect(() => {
    const e = entry();
    const repoId = props.repoId;
    const view = diffViewArg();
    diffRetry();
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
  let rootEl: HTMLDivElement | undefined;
  useChangeNavigation(() => bodyEl);
  const find = createFindHost(() => rootEl);
  // Split falls back to inline in a pane too narrow for two columns, like the diff panel.
  const layout = createDiffLayout();
  const fit = createToolbarFit(7);
  createEffect(() => { selected(); layout.effectiveMode(); fit.refit(); });
  // A focused button folded into "…" would drop focus to the page: hand it to the menu button.
  let toolbarEl: HTMLElement | undefined;
  let lastFocus: Element | null = null;
  createEffect(on(fit.level, () => requestAnimationFrame(() => {
    const gone = lastFocus instanceof HTMLElement && toolbarEl?.contains(lastFocus) && lastFocus.offsetParent === null;
    if (gone) { toolbarEl!.querySelector<HTMLElement>('.tb-overflow')?.focus(); lastFocus = null; }
  }), { defer: true }));

  const restoreThis = (e: FileHistoryEntry) => void restoreFiles({ repoId: props.repoId, rev: e.sha, revLabel: e.sha.slice(0, 7), paths: [props.path], sources: [e.path] });
  const restoreBefore = (e: FileHistoryEntry) => void restoreFiles({
    repoId: props.repoId, rev: e.parents[0]!, revLabel: `before ${e.sha.slice(0, 7)}`,
    paths: [props.path], sources: [e.old_path ?? e.path],
  });
  /** Items hidden from the bar at the current fit level; mirrors the `tb-pN` buttons. */
  const overflowItems = (e: FileHistoryEntry): OverflowItem[] => {
    const lv = fit.level();
    const items: OverflowItem[] = [];
    const add = (prio: number, item: OverflowItem) => { if (hiddenAt(lv, prio)) items.push(item); };
    add(7, { label: 'Ignore whitespace', checked: diffPrefs().ignoreWhitespace, onClick: () => setDiffPrefs({ ignoreWhitespace: !diffPrefs().ignoreWhitespace }) });
    add(7, { label: 'Wrap long lines', checked: diffWrap(), onClick: () => setDiffPrefs({ wrap: !diffWrap() }) });
    if (e.status !== 'D') {
      add(5, { label: 'View file', sepBefore: true, onClick: () => void showFileViewTab('file', e.sha, false, e.path) });
      add(4, { label: 'Blame at this commit', onClick: () => void showFileViewTab('blame', e.sha, false, e.path) });
    }
    add(3, { label: 'Restore this version', sepBefore: true, onClick: () => restoreThis(e) });
    if (e.parents[0]) add(2, { label: 'Restore before', onClick: () => restoreBefore(e) });
    add(1, { label: 'Select in graph', sepBefore: true, onClick: () => revealCommit(e.sha) });
    return items;
  };

  function onListKey(ev: KeyboardEvent) {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    const list = entries();
    const i = list.findIndex(x => x.sha === selected());
    const next = list[Math.max(0, Math.min(list.length - 1, i + (ev.key === 'ArrowDown' ? 1 : -1)))];
    if (next) { setSelected(next.sha); ev.preventDefault(); }
  }

  return (
    <div class="fv-history" ref={el => { rootEl = el; layout.bind(el); }}>
      {/* The error spans both columns: squeezed into the list it left the right pane blank. */}
      <Show when={!error()} fallback={<div class="dv-empty fv-history-error"><LoadError title="Could not load the file history" error={error()} fallback="Could not load the file history" onRetry={() => void loadPage(0)} /></div>}>
      <div class="fv-history-list" tabIndex={0} onKeyDown={onListKey} aria-label="Commits that changed this file">
          <For each={entries()}>
            {(e) => (
              <button class="fv-commit" classList={{ active: e.sha === selected() }} onClick={() => setSelected(e.sha)}
                title={`${e.message}\n${e.author} · ${new Date(e.date * 1000).toLocaleString('en')}`}>
                <span class="fv-commit-msg">{e.message || '(no message)'}</span>
                <span class="fv-commit-meta">
                  <span class="fv-author">{e.author}</span>
                  <span class="dv-dot fv-author-dot">·</span>
                  <span title={exactDate(e.date)}>{formatDate(e.date)}</span>
                  <span class="fv-sha">{e.sha.slice(0, 7)}</span>
                  <span class={`fv-status fv-status-${e.status}`} title={FILE_STATUS_TITLES[e.status] ?? e.status}>{e.status}</span>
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
      </div>
      <div class="dv-content">
        {/* Nothing to select after an error or in an empty history: the list pane says why. */}
        <Show when={entry()} fallback={loading() ? <LoadingState text="Loading history…" /> : <div class="dv-empty">{error() || entries().length === 0 ? '' : 'Select a commit'}</div>}>
          {(e) => (
            <>
              <div class="dv-toolbar has-overflow" data-hide={fit.level()} ref={el => { toolbarEl = el; fit.bind(el); }} onFocusIn={e => { lastFocus = e.target as Element; }} onFocusOut={e => { if (e.relatedTarget) lastFocus = null; }}>
                <span class="fh-subject" title={e().message || e().path}>{e().message || '(no message)'}</span>
                <div class="diff-toolbar-right">
                  <DiffViewControls />
                  <button class="diff-tool-btn tb-p1" title="Select this commit in the graph" onClick={() => revealCommit(e().sha)}>Select in graph</button>
                  <button class="diff-tool-btn tb-p3" title={`Write ${props.path} as it is in this commit to the working tree and the index`}
                    onClick={() => restoreThis(e())}>
                    Restore this version
                  </button>
                  <Show when={e().parents[0]}>
                    <button class="diff-tool-btn tb-p2" title={`Write ${props.path} as it was before this commit`}
                      onClick={() => restoreBefore(e())}>Restore before</button>
                  </Show>
                  <Show when={e().status !== 'D'}>
                    {/* The file's path in that commit: it differs before a rename. */}
                    <button class="diff-tool-btn tb-p4" onClick={() => void showFileViewTab('blame', e().sha, false, e().path)}>Blame at this commit</button>
                    <button class="diff-tool-btn tb-p5" onClick={() => void showFileViewTab('file', e().sha, false, e().path)}>View file</button>
                  </Show>
                  <OverflowMenu items={overflowItems(e())} />
                </div>
              </div>
              <Show when={find.open()}>
                <FindBar root={() => bodyEl} selector={DIFF_FIND_SELECTOR} onClose={find.close} />
              </Show>
              <div class="dv-body" ref={bodyEl}>
                <Show when={isImagePath(e().path)} fallback={
                  <DiffBody
                    file={currentDiff()}
                    loading={!diff() || diff()!.sha !== e().sha}
                    error={diffErr()}
                    onRetry={() => setDiffRetry(n => n + 1)}
                    forceLarge={forceLarge()}
                    onForceLarge={() => setForceLarge(true)}
                    split={layout.effectiveMode() === 'split'}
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
      </Show>
    </div>
  );
}
