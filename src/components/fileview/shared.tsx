// Building blocks shared by the diff panel and the file views: highlighted code text, the
// diff highlighter, change navigation and the diff display controls.
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { appSettings } from '../../stores/appStore';
import { diffPrefs, diffWrap, navigateChange, registerChangeNavigator, setDiffPrefs } from '../../stores/diffPrefs';
import { openFileView, WORKTREE } from '../../stores/fileViewStore';
import { highlightText, segText, sideText, type Seg } from '../../utils/highlight';
import { changeStarts, nextChange } from '../../utils/diffNav';
import type { DiffLine, FileDiff } from '../../utils/diffParser';
import { applyWordRanges, hunkWordRanges } from '../../utils/wordDiff';
import type { FileContentDTO } from '../../types';
import { shortcutHint } from '../../shortcuts';

/** Code text, highlighted when segments are given. */
export function CodeText(props: { text: string; segs?: Seg[] | null }): JSX.Element {
  return (
    <Show when={props.segs} fallback={props.text}>
      {(segs) => <For each={segs()}>{(s) => (s.cls ? <span class={s.cls}>{s.text}</span> : s.text)}</For>}
    </Show>
  );
}

/**
 * Wraps a line highlighter so the changed words of paired removed / added lines get the
 * word-change class; a no-op while the "word diff" preference is off.
 */
export function withWordDiff(
  lines: () => DiffLine[],
  highlight?: (line: DiffLine) => Seg[] | null,
): (line: DiffLine) => Seg[] | null {
  const ranges = createMemo(() => (diffPrefs().wordDiff ? hunkWordRanges(lines()) : null));
  return (line) => {
    const base = highlight?.(line) ?? null;
    const r = ranges()?.get(line);
    return r ? applyWordRanges(line.content, base, r) : base;
  };
}

export interface SideRef { rev: string; path: string }

export interface DiffSides {
  repoId: string;
  file: FileDiff;
  /** Where the full old / new text can be read; null when that side does not exist. */
  old: SideRef | null;
  new: SideRef | null;
}

async function readSide(repoId: string, side: SideRef | null): Promise<string | null> {
  if (!side) return null;
  try {
    const c = await invoke<FileContentDTO>('cmd_read_file', { repoId, rev: side.rev, path: side.path });
    return c.text;
  } catch {
    return null;
  }
}

/**
 * Highlighting for the lines of a diff: both sides are read in full (falling back to the
 * text rebuilt from the hunks), highlighted as whole files, and each diff line takes the
 * tokens of its line number. A line whose text differs from the tokens stays plain.
 */
export function createDiffHighlighter(src: () => DiffSides | null): (line: DiffLine) => Seg[] | null {
  const [tokens, setTokens] = createSignal<{ file: FileDiff; old: Seg[][] | null; new: Seg[][] | null } | null>(null);
  let req = 0;
  createEffect(() => {
    const s = src();
    const on = appSettings().syntax_highlighting;
    const id = ++req;
    if (!s || !on || s.file.binary || !s.file.hunks.length) { setTokens(null); return; }
    const path = s.new?.path ?? s.old?.path ?? s.file.path;
    void (async () => {
      const [oldText, newText] = await Promise.all([readSide(s.repoId, s.old), readSide(s.repoId, s.new)]);
      const oldSrc = oldText ?? (s.old ? sideText(s.file.hunks, 'old') : '');
      const newSrc = newText ?? (s.new ? sideText(s.file.hunks, 'new') : '');
      const [o, n] = await Promise.all([highlightText(path, oldSrc), highlightText(path, newSrc)]);
      if (id === req) setTokens({ file: s.file, old: o, new: n });
    })();
  });
  return (line: DiffLine) => {
    const t = tokens();
    if (!t) return null;
    const fromOld = line.kind === 'del';
    const n = fromOld ? line.oldNo : line.newNo;
    let segs = n != null ? (fromOld ? t.old : t.new)?.[n - 1] : undefined;
    if (!segs && line.kind === 'ctx' && line.oldNo != null) segs = t.old?.[line.oldNo - 1];
    if (!segs) return null;
    return segText(segs) === line.content.replace(/\r$/, '') ? segs : null;
  };
}

/** Per-line tokens of a whole text (file and blame views); null while loading or off. */
export function createTextHighlighter(src: () => { path: string; text: string } | null): () => Seg[][] | null {
  const [tokens, setTokens] = createSignal<Seg[][] | null>(null);
  let req = 0;
  createEffect(() => {
    const s = src();
    const on = appSettings().syntax_highlighting;
    const id = ++req;
    setTokens(null);
    if (!s || !on) return;
    void highlightText(s.path, s.text).then(t => { if (id === req) setTokens(t); });
  });
  return tokens;
}

// ── Change navigation ────────────────────────────────────────────────────────

function rowKind(row: Element): string {
  if (row.classList.contains('add') || row.querySelector(':scope > .add')) return 'add';
  if (row.classList.contains('del') || row.querySelector(':scope > .del')) return 'del';
  return 'ctx';
}

/** Scrolls `container` to the next / previous run of changed rows; false at either end. */
export function scrollToChange(container: HTMLElement, dir: 1 | -1): boolean {
  const rows = [...container.querySelectorAll('.dv-row, .dv-srow')];
  if (!rows.length) return false;
  const base = container.getBoundingClientRect().top;
  const topOf = (el: Element) => el.getBoundingClientRect().top - base + container.scrollTop;
  // A change is scrolled to MARGIN px below the top; the row at that line is the current one.
  const MARGIN = 48;
  const anchor = container.scrollTop + MARGIN + 1;
  let current = -1;
  rows.forEach((r, i) => { if (topOf(r) <= anchor) current = i; });
  const target = nextChange(changeStarts(rows.map(rowKind)), current, dir);
  if (target === null) return false;
  container.scrollTo({ top: Math.max(0, topOf(rows[target]) - MARGIN) });
  return true;
}

/** Registers `container` as the target of the next / previous change actions while mounted. */
export function useChangeNavigation(container: () => HTMLElement | undefined): void {
  const off = registerChangeNavigator(dir => {
    const el = container();
    return el ? scrollToChange(el, dir) : false;
  });
  onCleanup(off);
}

// ── Toolbar controls ─────────────────────────────────────────────────────────

/** Hunks / full file, ignore whitespace, word wrap and change navigation. */
export function DiffViewControls(props: { navigable?: boolean }): JSX.Element {
  const p = diffPrefs;
  return (
    <>
      <div class="diff-seg tb-p8" role="group" aria-label="Diff layout">
        <button class="diff-seg-btn" classList={{ active: p().layout === 'hunks' }} aria-pressed={p().layout === 'hunks'}
          title="Only the changed parts" onClick={() => setDiffPrefs({ layout: 'hunks' })}>Hunks</button>
        <button class="diff-seg-btn" classList={{ active: p().layout === 'full' }} aria-pressed={p().layout === 'full'}
          title="The whole file with its changes" onClick={() => setDiffPrefs({ layout: 'full' })}>Full file</button>
      </div>
      <button class="diff-tool-btn tb-p7" classList={{ active: p().ignoreWhitespace }} aria-pressed={p().ignoreWhitespace}
        title="Ignore whitespace changes (hunk and line staging are disabled while on)"
        onClick={() => setDiffPrefs({ ignoreWhitespace: !p().ignoreWhitespace })}>Ignore whitespace</button>
      <button class="diff-tool-btn tb-p7" classList={{ active: diffWrap() }} aria-pressed={diffWrap()}
        title="Wrap long lines" onClick={() => setDiffPrefs({ wrap: !diffWrap() })}>Wrap</button>
      <Show when={props.navigable !== false}>
        <button class="diff-tool-btn icon tb-p8" title={`Previous change (${shortcutHint('diff.prevChange') || 'Alt+↑'})`} aria-label="Previous change"
          onClick={() => navigateChange(-1)}>↑</button>
        <button class="diff-tool-btn icon tb-p8" title={`Next change (${shortcutHint('diff.nextChange') || 'Alt+↓'})`} aria-label="Next change"
          onClick={() => navigateChange(1)}>↓</button>
      </Show>
    </>
  );
}

/** History, blame and edit buttons for one file. */
export function FileActionButtons(props: { repoId: string; path: string; canEdit?: boolean; rev?: string }): JSX.Element {
  return (
    <>
      <button class="diff-tool-btn tb-p6" title={`File history (${shortcutHint('fileHistory') || 'palette'})`}
        onClick={() => void openFileView(props.repoId, props.path, 'history')}>History</button>
      <button class="diff-tool-btn tb-p6" title="Blame the whole file"
        onClick={() => void openFileView(props.repoId, props.path, 'blame', { rev: props.rev ?? WORKTREE })}>Blame file</button>
      <Show when={props.canEdit}>
        <button class="diff-tool-btn tb-p5" title="Edit this file of the working tree"
          onClick={() => void openFileView(props.repoId, props.path, 'file', { rev: WORKTREE, edit: true })}>Edit</button>
      </Show>
    </>
  );
}
