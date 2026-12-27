// Built-in three-way merge tool for one conflicted text file: Current / Incoming / optional
// Base panes, conflicts navigated one by one and resolved with takes or picked lines, and an
// editable output saved as the resolution. Loaded lazily (CodeMirror) by the conflict resolver.
import { batch, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { confirm, confirmChoice } from '../ConfirmDialog';
import { openMergeTool } from '../../externalTools';
import { createTextHighlighter } from '../fileview/shared';
import { diff3Merge } from '../../utils/diff3';
import {
  buildEditorOutput, changedConflicts, conflictForSides, conflictRegions, conflictStatus, countMarkerBlocks, editorChunkText,
  eolOf, handEditedConflicts, initialState, mergeToolReducer, outputForSave, reconcileResolutions, resolutionChoice, suggestionChunk,
  sideDetail, sideNote, sideRoles, splitSideSha, type MergeLabels, type MergeToolAction, type MergeToolState, type SideRoles, type TakeChoice, type TextRange,
} from '../../utils/mergeTool';
import { formatShortcut } from '../../keys';
import { hasMixedEol } from '../../utils/textFile';
import { OverflowMenu, type OverflowItem } from '../OverflowMenu';
import { MergePane } from './MergePane';
import { Icon } from '../../icons';
import MergeOutputEditor, { type OutputApi } from './MergeOutputEditor';

export interface MergeSources { base: string; ours: string; theirs: string }

/** Work in progress of one file, kept while the user looks at another conflicted file. */
export interface MergeSnapshot {
  sources: MergeSources;
  ignoreWhitespace: boolean;
  state: MergeToolState;
  text: string;
  ranges: TextRange[];
  dirty: boolean;
}

// The group is introduced by a "Take" label, so the buttons stay short enough for one toolbar row.
const TAKES: { choice: TakeChoice; label: string; hint: string }[] = [
  { choice: 'a', label: 'Current', hint: 'Take the Current lines for this conflict' },
  { choice: 'b', label: 'Incoming', hint: 'Take the Incoming lines for this conflict' },
  { choice: 'ab', label: 'Current + Incoming', hint: 'Keep both: Current first, then Incoming' },
  { choice: 'ba', label: 'Incoming + Current', hint: 'Keep both: Incoming first, then Current' },
  { choice: 'none', label: 'None', hint: 'Drop both sides of this conflict' },
];


/** Lets the resolver put an accepted suggestion into the output (never saved by itself). */
export interface MergeToolControl {
  /** Replaces the conflict whose sides are `ours` / `theirs`; true, or why it was not applied. */
  applySuggestion: (ours: string, theirs: string, resolution: string) => true | string;
}

const sameSources = (x: MergeSources, y: MergeSources) => x.base === y.base && x.ours === y.ours && x.theirs === y.theirs;

export default function MergeTool(props: {
  repoId: string;
  path: string;
  sources: MergeSources;
  /** Working-tree file, for its line endings. */
  workingText: string;
  labels: MergeLabels;
  /** Names of the two sides (Current / Incoming, or their rebase wording). */
  roles?: SideRoles;
  busy: boolean;
  snapshot?: MergeSnapshot;
  onSnapshot?: (s: MergeSnapshot | null) => void;
  /** Writes and stages the merged content; resolves true when the file was resolved. */
  onSave: (content: string) => Promise<boolean>;
  onControl?: (control: MergeToolControl | null) => void;
}): JSX.Element {
  const restored = props.snapshot && sameSources(props.snapshot.sources, props.sources) ? props.snapshot : null;
  const [ignoreWs, setIgnoreWs] = createSignal(restored?.ignoreWhitespace ?? false);
  const [showBase, setShowBase] = createSignal(false);
  const result = createMemo(() => diff3Merge(props.sources.base, props.sources.ours, props.sources.theirs, { ignoreWhitespace: ignoreWs() }));
  const regions = createMemo(() => conflictRegions(result()));
  const markerLabels = () => ({ a: props.labels.a || 'current', b: props.labels.b || 'incoming' });
  const roles = () => props.roles ?? sideRoles('merge');
  const detail = (label: string) => (sideDetail(label) ? ` · ${sideDetail(label)}` : '');
  // The header shows the commit id as code and leaves the backend's note to the tooltip, so the subject stays in view.
  const note = (label: string) => (sideNote(label) ? ` (${sideNote(label)})` : '');
  const shownDetail = (label: string) => {
    const d = sideDetail(label);
    if (!d) return null;
    const { sha, rest } = splitSideSha(d);
    return <> · {sha ? <><code>{sha}</code>{rest}</> : rest}</>;
  };
  // Short windows trade the secondary toolbar controls for an overflow menu, to give the panes their height.
  const media = typeof window !== 'undefined' ? window.matchMedia('(max-height: 760px)') : null;
  const [compact, setCompact] = createSignal(media?.matches ?? false);
  if (media) {
    const onChange = (e: MediaQueryListEvent) => setCompact(e.matches);
    media.addEventListener('change', onChange);
    onCleanup(() => media.removeEventListener('change', onChange));
  }

  const first = restored ? null : buildEditorOutput(result(), initialState(result()).resolutions, markerLabels());
  const [state, setState] = createSignal<MergeToolState>(restored?.state ?? initialState(result()));
  const [text, setText] = createSignal(restored?.text ?? first!.text);
  const [ranges, setRanges] = createSignal<TextRange[]>(restored?.ranges ?? first!.ranges);
  const [dirty, setDirty] = createSignal(restored?.dirty ?? false);
  const [saving, setSaving] = createSignal(false);
  let saved = false;
  let api: OutputApi | undefined;
  const panes: HTMLElement[] = [];

  onCleanup(() => {
    props.onSnapshot?.(saved ? null : {
      sources: props.sources, ignoreWhitespace: ignoreWs(), state: state(), text: text(), ranges: ranges(), dirty: dirty(),
    });
  });

  const markers = () => countMarkerBlocks(text());
  const statuses = createMemo(() => ranges().map((r, i) => conflictStatus(state().resolutions[i] ?? null, text().slice(r.from, r.to))));
  const openCount = () => statuses().filter(s => s === 'unresolved').length;
  const current = () => state().current;
  const currentRegion = () => regions()[current()];

  const sideHighlight = (pick: () => string) => createTextHighlighter(() => ({ path: props.path, text: pick() }));
  const segsA = sideHighlight(() => props.sources.ours);
  const segsB = sideHighlight(() => props.sources.theirs);
  const segsBase = sideHighlight(() => props.sources.base);

  function revealInPanes(index: number) {
    for (const el of panes) {
      const block = el.querySelector<HTMLElement>(`[data-conflict="${index}"]`);
      if (block) el.scrollTop = Math.max(0, block.offsetTop - 32);
    }
  }

  // Opening on a conflict: the panes show it instead of the top of the file.
  // Two frames: the panes must have been laid out, or every block reports offsetTop 0.
  onMount(() => {
    let second = 0;
    const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => revealInPanes(current())); });
    onCleanup(() => { cancelAnimationFrame(first); cancelAnimationFrame(second); });
  });

  function dispatch(action: MergeToolAction) {
    const prev = state();
    const next = mergeToolReducer(result(), prev, action);
    if (next === prev) return;
    batch(() => {
      setState(next);
      for (const i of changedConflicts(prev, next)) {
        api?.replaceConflict(i, editorChunkText(result(), regions()[i], next.resolutions[i], markerLabels()));
      }
    });
    if (next.current !== prev.current || action.type === 'navigate' || action.type === 'goto') {
      api?.setCurrent(next.current, true);
      revealInPanes(next.current);
    } else {
      api?.setCurrent(next.current, false);
    }
  }

  function applySuggestion(ours: string, theirs: string, resolution: string): true | string {
    const index = conflictForSides(result(), ours, theirs);
    if (index === null) return 'The merge tool splits this conflict differently: resolve it there.';
    if (handEditedConflicts(result(), state(), text(), ranges(), markerLabels()).includes(index)) {
      return `Conflict ${index + 1} was already edited in the output.`;
    }
    dispatch({ type: 'setText', index, text: suggestionChunk(result(), index, resolution) });
    return true;
  }
  props.onControl?.({ applySuggestion });
  onCleanup(() => props.onControl?.(null));

  function rebuild() {
    const s = initialState(result());
    const out = buildEditorOutput(result(), s.resolutions, markerLabels());
    batch(() => {
      setState(s);
      api?.reset(out.text, out.ranges);
      setText(out.text);
      setRanges(out.ranges);
      setDirty(false);
    });
    api?.setCurrent(0, true);
    revealInPanes(0);
  }

  async function confirmDiscard(title: string): Promise<boolean> {
    if (!dirty()) return true;
    return confirm({ title, message: 'Your choices and edits in the output of this file are lost.', confirmLabel: 'Continue', dangerConfirm: true });
  }

  async function toggleWhitespace() {
    if (!(await confirmDiscard('Recompute the merge?'))) return;
    setIgnoreWs(v => !v);
    rebuild();
  }

  async function reset() {
    if (!(await confirmDiscard('Reset this file?'))) return;
    rebuild();
  }

  async function save() {
    if (saving() || props.busy || !api) return;
    const out = api.text();
    const left = countMarkerBlocks(out);
    if (left > 0) {
      const ok = await confirm({
        title: `Mark ${props.path} resolved with markers left?`,
        message: `The output still has ${left} conflict${left === 1 ? '' : 's'} with <<<<<<< / ======= / >>>>>>> markers.`,
        confirmLabel: 'Save anyway',
        warn: true,
      });
      if (!ok) return;
    }
    setSaving(true);
    try {
      saved = await props.onSave(outputForSave(out, result(), props.workingText));
    } finally {
      setSaving(false);
    }
  }

  async function takeAll(choice: 'a' | 'b') {
    const edited = handEditedConflicts(result(), state(), text(), ranges(), markerLabels());
    let skip: number[] = [];
    if (edited.length) {
      const n = edited.length;
      const answer = await confirmChoice({
        title: 'Overwrite edited conflicts?',
        message: `${n} conflict${n === 1 ? ' was' : 's were'} edited by hand in the output. Take ${choice === 'a' ? 'Current' : 'Incoming'} for ${n === 1 ? 'it' : 'them'} too?`,
        confirmLabel: 'Overwrite',
        extraLabel: 'Keep my edits',
        dangerConfirm: true,
      });
      if (answer === 'cancel') return;
      if (answer === 'extra') skip = edited;
    }
    dispatch({ type: 'takeAll', choice, skip });
  }

  function navigate(dir: 1 | -1) { dispatch({ type: 'navigate', dir }); }

  function onKeyDown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'F7' && !mod && !e.altKey) navigate(e.shiftKey ? -1 : 1);
    else if (e.altKey && !mod && !e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) navigate(e.key === 'ArrowDown' ? 1 : -1);
    else if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') void save();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  // Panes have different line counts: align them on the region shown at the top.
  let syncing = false;
  function syncScroll(source: HTMLElement) {
    if (syncing) return;
    const blocks = [...source.querySelectorAll<HTMLElement>(':scope > .mt-block')];
    const top = source.scrollTop;
    const i = blocks.findIndex(b => b.offsetTop + b.offsetHeight > top);
    if (i < 0) return;
    const fraction = blocks[i].offsetHeight ? (top - blocks[i].offsetTop) / blocks[i].offsetHeight : 0;
    syncing = true;
    for (const el of panes) {
      if (el === source) continue;
      const b = el.querySelectorAll<HTMLElement>(':scope > .mt-block')[i];
      if (b) el.scrollTop = b.offsetTop + fraction * b.offsetHeight;
    }
    requestAnimationFrame(() => { syncing = false; });
  }
  const paneRef = (el: HTMLElement) => { panes.push(el); onCleanup(() => panes.splice(panes.indexOf(el), 1)); };

  const choice = () => {
    const r = currentRegion();
    return r ? resolutionChoice(r, state().resolutions[current()] ?? null) : null;
  };
  const autoMerged = () => result().regions.filter(r => r.kind === 'a' || r.kind === 'b' || r.kind === 'same').length;
  const noConflicts = () => regions().length === 0;

  const overflowItems = (): OverflowItem[] => [
    ...(noConflicts() ? [] : [
      { label: 'Take current for every conflict', onClick: () => void takeAll('a') },
      { label: 'Take incoming for every conflict', onClick: () => void takeAll('b') },
    ]),
    { label: 'Show Base', checked: showBase(), onClick: () => setShowBase(v => !v), title: 'Show the common ancestor', sepBefore: !noConflicts() },
    { label: 'Ignore whitespace', checked: ignoreWs(), onClick: () => void toggleWhitespace(), title: 'Lines differing only in whitespace or line endings count as unchanged (recomputes the merge)' },
    { label: 'Reset file', onClick: () => void reset(), title: 'Start this file over from the three versions' },
    { label: 'External merge tool…', onClick: () => void openMergeTool(props.repoId, props.path), title: 'Resolve in the merge tool chosen in Settings › Tools' },
  ];

  return (
    <div class="mt-root" tabIndex={-1} onKeyDown={onKeyDown}>
      <div class="mt-toolbar">
        <Show
          when={!noConflicts()}
          fallback={<span class="mt-nav-label">No conflicting changes{autoMerged() ? ` · ${autoMerged()} merged automatically` : ''}</span>}
        >
          <div class="mt-nav" role="group" aria-label="Conflict navigation">
            <button class="diff-tool-btn icon" title={`Previous conflict (${formatShortcut('Shift+F7')} or ${formatShortcut('Alt+ArrowUp')})`} aria-label="Previous conflict" onClick={() => navigate(-1)}>{Icon.chev(12, 'up')}</button>
            <span class="mt-nav-label" aria-live="polite">Conflict {current() + 1} of {regions().length}</span>
            <button class="diff-tool-btn icon" title={`Next conflict (F7 or ${formatShortcut('Alt+ArrowDown')})`} aria-label="Next conflict" onClick={() => navigate(1)}>{Icon.chev(12, 'down')}</button>
          </div>
          <div class="mt-group">
          <Show when={!compact()}>
            <div class="mt-dots" aria-hidden="true">
              <For each={statuses()}>
                {(st, i) => (
                  <button
                    class={`mt-dot ${st}`}
                    classList={{ current: i() === current() }}
                    tabIndex={-1}
                    title={`Conflict ${i() + 1}: ${st}`}
                    onClick={() => dispatch({ type: 'goto', index: i() })}
                  />
                )}
              </For>
            </div>
          </Show>
          <span class="mt-hint" aria-hidden="true">Take</span>
          <div class="diff-seg mt-takes" role="group" aria-label="Take for this conflict">
            <For each={TAKES}>
              {(t) => (
                <button class="diff-seg-btn" classList={{ active: choice() === t.choice }} aria-pressed={choice() === t.choice}
                  title={t.hint} onClick={() => dispatch({ type: 'take', index: current(), choice: t.choice })}>{t.label}</button>
              )}
            </For>
          </div>
          <Show when={choice() === 'lines'}><span class="mt-hint">picked lines</span></Show>
          <Show when={!compact()}>
            <button class="diff-tool-btn" data-tip="Take current for every conflict" onClick={() => void takeAll('a')}>All current</button>
            <button class="diff-tool-btn" data-tip="Take incoming for every conflict" onClick={() => void takeAll('b')}>All incoming</button>
          </Show>
          </div>
        </Show>
        <div class="mt-spacer" />
        <Show when={!compact()} fallback={<OverflowMenu label="More merge tool actions" items={overflowItems()} />}>
          <div class="mt-group mt-group-view">
          <button class="diff-tool-btn" classList={{ active: showBase() }} aria-pressed={showBase()} title="Show the common ancestor" onClick={() => setShowBase(v => !v)}>Base</button>
          <button class="diff-tool-btn" classList={{ active: ignoreWs() }} aria-pressed={ignoreWs()}
            title="Lines differing only in whitespace or line endings count as unchanged (recomputes the merge)" onClick={() => void toggleWhitespace()}>Ignore whitespace</button>
          <button class="diff-tool-btn" title="Start this file over from the three versions" onClick={() => void reset()}>Reset</button>
          <button class="diff-tool-btn" title="Resolve in the merge tool chosen in Settings › Tools" onClick={() => void openMergeTool(props.repoId, props.path)}>External merge tool…</button>
          </div>
        </Show>
      </div>

      <Show when={hasMixedEol(props.sources.ours) || hasMixedEol(props.sources.theirs)}>
        <div class="dv-notice">This file mixes CRLF and LF line endings: saving writes {eolOf(result()) === '\r\n' ? 'CRLF' : 'LF'} everywhere.</div>
      </Show>
      <div class="mt-panes" classList={{ 'with-base': showBase() }}>
        {/* The header cuts long labels with an ellipsis: the wrapper's title carries the whole text. */}
        <MergePane side="a" title={<span class="mt-pane-title" title={`${roles().current}${detail(props.labels.a)}${note(props.labels.a)}`}><span class="mt-side-a">{roles().current}</span>{shownDetail(props.labels.a)}</span>} lines={result().a} otherLines={result().b} segs={segsA()}
          regions={result().regions} resolutions={state().resolutions} current={current()}
          onToggleLine={(c, l) => dispatch({ type: 'toggleLine', index: c, side: 'a', line: l })} onScroll={syncScroll} ref={paneRef} />
        <Show when={showBase()}>
          <MergePane side="base" title={<>Base · common ancestor</>} lines={result().base} segs={segsBase()}
            regions={result().regions} resolutions={state().resolutions} current={current()} onScroll={syncScroll} ref={paneRef} />
        </Show>
        <MergePane side="b" title={<span class="mt-pane-title" title={`${roles().incoming}${detail(props.labels.b)}${note(props.labels.b)}`}><span class="mt-side-b">{roles().incoming}</span>{shownDetail(props.labels.b)}</span>} lines={result().b} otherLines={result().a} segs={segsB()}
          regions={result().regions} resolutions={state().resolutions} current={current()}
          onToggleLine={(c, l) => dispatch({ type: 'toggleLine', index: c, side: 'b', line: l })} onScroll={syncScroll} ref={paneRef} />
      </div>

      <div class="mt-output">
        <div class="mt-pane-header mt-output-header">
          <span>Output</span>
          <span class="mt-counter" classList={{ bad: markers() > 0 }} role="status">
            <Show when={markers() > 0}><span class="mt-counter-icon" aria-hidden="true">{Icon.warning(12)}</span></Show>
            {markers() > 0 ? `${markers()} unresolved marker block${markers() === 1 ? '' : 's'}` : openCount() === 0 ? 'No markers left' : ''}
            {dirty() ? ' · modified' : ''}
          </span>
          <div class="mt-spacer" />
          <button class="btn-primary conflict-resolve-btn" disabled={saving() || props.busy}
            title={`Write the output and mark the file resolved (${formatShortcut('Mod+S')})`} onClick={() => void save()}>
            {saving() ? 'Saving…' : 'Save and mark resolved'}
          </button>
        </div>
        <MergeOutputEditor
          path={props.path}
          text={text()}
          ranges={ranges()}
          current={current()}
          onReady={a => { api = a; }}
          onChange={(t, r) => batch(() => {
            setText(t);
            setRanges(r);
            setDirty(true);
            const next = reconcileResolutions(state(), t, r);
            if (next !== state()) setState(next);
          })}
          onNavigate={navigate}
          onSave={() => void save()}
        />
      </div>
    </div>
  );
}
