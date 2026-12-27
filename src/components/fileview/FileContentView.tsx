// A whole file at the working tree or a commit: highlighted code, Markdown preview, encoding
// choice, image preview, and the editor for working-tree files.
import { OverflowMenu } from '../OverflowMenu';
import { createToolbarFit, hiddenAt } from '../../utils/toolbarFit';
import { createEffect, createResource, createSignal, For, lazy, on, onCleanup, onMount, Show, Suspense } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { repoVersion } from '../../stores/repoStore';
import { diffWrap } from '../../stores/diffPrefs';
import { chosenEncoding, showFileViewTab, WORKTREE } from '../../stores/fileViewStore';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { detectEol, formatBytes, isImagePath, isMarkdownPath } from '../../utils/textFile';
import { externalHref, renderMarkdown } from '../../utils/markdown';
import { openExternal } from '../../utils/external';
import { copyHostingLink, headCommitSha, openHostingLink, selectedRows, type LinkTarget } from '../../utils/refActions';
import type { FileContentDTO } from '../../types';
import { showToast } from '../Toast';
import { CodeText, createTextHighlighter } from './shared';
import { ImageDiff } from './ImageDiff';
import { createFindHost, FindBar } from '../FindBar';
import { LoadError } from '../LoadError';
import { linkUnavailableReason, type RemoteInfo } from '../../utils/remotes';
import { LoadingState } from '../Diff';
import { binaryNotice } from '../../utils/diffNotice';

const FileEditor = lazy(() => import('./FileEditor'));

/** Encodings offered in the selector (WHATWG labels understood by the backend). */
export const ENCODINGS: { label: string; value: string }[] = [
  { label: 'UTF-8', value: 'utf-8' },
  { label: 'UTF-16 LE', value: 'utf-16le' },
  { label: 'UTF-16 BE', value: 'utf-16be' },
  { label: 'Windows-1252 (Western)', value: 'windows-1252' },
  { label: 'ISO-8859-15 (Western, €)', value: 'iso-8859-15' },
  { label: 'Windows-1251 (Cyrillic)', value: 'windows-1251' },
  { label: 'KOI8-R (Cyrillic)', value: 'koi8-r' },
  { label: 'Windows-1250 (Central European)', value: 'windows-1250' },
  { label: 'Shift_JIS (Japanese)', value: 'shift_jis' },
  { label: 'EUC-JP (Japanese)', value: 'euc-jp' },
  { label: 'GBK (Simplified Chinese)', value: 'gbk' },
  { label: 'Big5 (Traditional Chinese)', value: 'big5' },
  { label: 'EUC-KR (Korean)', value: 'euc-kr' },
];

/** "utf-8" and "UTF-8", "shift_jis" and "Shift_JIS": one encoding under the label spellings of the selector and the backend. */
const sameEncoding = (a: string, b: string | undefined) => !!b && a.replace(/[\s_-]/g, '').toLowerCase() === b.replace(/[\s_-]/g, '').toLowerCase();

/** Max size the editor accepts (the backend refuses larger writes too). */
const MAX_EDIT_BYTES = 2 * 1024 * 1024;
const LARGE_FILE_LINES = 5000;

/** `onBinary`: told whether the loaded file is binary, so the panel can disable Blame for it. */
export function FileContentView(props: { repoId: string; path: string; rev: string; edit: boolean; onBinary?: (binary: boolean) => void }): JSX.Element {
  const key = () => `${props.repoId}:${props.path}`;
  const [encoding, setEncoding] = createSignal<string | null>(chosenEncoding.get(key()) ?? null);
  const [file, setFile] = createSignal<FileContentDTO | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [preview, setPreview] = createSignal(isMarkdownPath(props.path));
  const [editing, setEditing] = createSignal(props.edit);
  const [showAll, setShowAll] = createSignal(false);
  const [reloadTick, setReloadTick] = createSignal(0);
  let req = 0;

  createEffect(on(() => props.edit, e => setEditing(e), { defer: true }));
  createEffect(on(key, k => setEncoding(chosenEncoding.get(k) ?? null), { defer: true }));

  createEffect(on([() => props.repoId, () => props.path, () => props.rev, encoding, repoVersion, reloadTick], () => {
    // The editor keeps its own copy; reloading under it would be confusing.
    if (inEditor()) return;
    const { repoId, path, rev } = props;
    const id = ++req;
    setError(null);
    invoke<FileContentDTO>('cmd_read_file', { repoId, rev, path, encoding: encoding() }).then(
      f => { if (id === req) setFile(f); },
      e => { if (id === req) { setFile(null); setError(errorMessage(e, 'Could not read the file')); } },
    );
  }));

  // The path is absent from that revision (backend: "'x' does not exist in commit …"): a state, not a failure.
  const missing = () => props.rev !== WORKTREE && /does not exist in (this )?commit/i.test(error() ?? '');
  const revLabel = (rev: string) => (rev === 'HEAD' ? 'HEAD' : rev.slice(0, 7));
  // Same check as the commit menu: without a recognised hosting remote the link buttons would only fail on click.
  const [remotes] = createResource(() => props.repoId, id => invoke<RemoteInfo[] | null>('cmd_get_remotes', { repoId: id }).catch(() => null));
  const linkReason = () => { const r = remotes(); return (r ? linkUnavailableReason(r, null) : null) ?? undefined; };

  createEffect(() => { const f = file(); if (f) props.onBinary?.(f.binary); });

  const text = () => file()?.text ?? null;
  const lines = () => (text() ?? '').split('\n').map(l => l.replace(/\r$/, ''));
  const tokens = createTextHighlighter(() => {
    const t = text();
    return t !== null && !preview() ? { path: props.path, text: t } : null;
  });

  const editable = (): true | string => {
    const f = file();
    if (props.rev !== WORKTREE) return 'Only working-tree files can be edited';
    if (!f) return 'Loading…';
    if (f.binary) return 'Binary files cannot be edited';
    if (f.lfs_pointer) return 'Git LFS pointers cannot be edited';
    if (f.too_large || f.size > MAX_EDIT_BYTES) return `Files over ${formatBytes(MAX_EDIT_BYTES)} cannot be edited`;
    if (f.lossy) return `This file is not valid ${f.encoding} text: pick its encoding first`;
    return true;
  };
  const inEditor = () => editing() && !!file() && editable() === true;

  // "Edit file" on a file the editor refuses: say why and stay in the viewer.
  createEffect(() => {
    if (!editing() || !file()) return;
    const why = editable();
    if (why === true) return;
    showToast('This file cannot be edited', 'info', why);
    setEditing(false);
  });

  const detected = () => { const f = file(); return f && f.text !== null ? `${f.encoding}${f.bom ? ' (BOM)' : ''}` : null; };

  function pickEncoding(value: string) {
    const v = value || null;
    if (v) chosenEncoding.set(key(), v); else chosenEncoding.delete(key());
    setEncoding(v);
  }

  const copy = () => {
    navigator.clipboard.writeText(text() ?? '').then(
      () => showToast('File content copied', 'success'),
      e => toastError(e, 'Copy failed'),
    );
  };

  let codeEl: HTMLDivElement | undefined;
  let rootEl: HTMLDivElement | undefined;
  let bodyEl: HTMLDivElement | undefined;
  const find = createFindHost(() => (inEditor() ? undefined : rootEl));
  /** Link to the file at this revision, with the selected lines when some are selected. */
  const linkTo = (share: typeof copyHostingLink) => async () => {
    const { repoId, path } = props;
    const lines = preview() ? null : selectedRows(codeEl, '.fv-code-row');
    const rev = props.rev === 'HEAD' ? await headCommitSha(repoId) : props.rev;
    if (!rev) return;
    const target: LinkTarget = { kind: 'file', rev, path, start: lines?.start ?? null, end: lines?.end ?? null };
    await share(repoId, target);
  };

  // Native selection only paints the text of each line: tint the whole rows as well.
  onMount(() => {
    let raf = 0;
    let painted: { start: number; end: number } | null = null;
    const setRows = (range: { start: number; end: number } | null, on: boolean) => {
      if (!range || !codeEl) return;
      for (let n = range.start; n <= range.end; n++) codeEl.children[n - 1]?.classList.toggle('fv-row-selected', on);
    };
    const paint = () => {
      raf = 0;
      const next = inEditor() || !codeEl ? null : selectedRows(codeEl, '.fv-code-row');
      if (painted && next && painted.start === next.start && painted.end === next.end) return;
      setRows(painted, false);
      setRows(next, true);
      painted = next;
    };
    const onChange = () => { if (!raf && !inEditor()) raf = requestAnimationFrame(paint); };
    document.addEventListener('selectionchange', onChange);
    onCleanup(() => { document.removeEventListener('selectionchange', onChange); if (raf) cancelAnimationFrame(raf); });
  });

  const fit = createToolbarFit(4);
  createEffect(() => { file(); inEditor(); preview(); linkReason(); fit.refit(); });

  function onPreviewClick(e: MouseEvent) {
    const a = (e.target as HTMLElement | null)?.closest?.('a');
    if (!a) return;
    const href = a.getAttribute('href');
    if (href?.startsWith('#')) return;
    e.preventDefault();
    const url = externalHref(href);
    if (url) void openExternal(url);
  }

  return (
    <div class="dv-content fv-file" ref={rootEl}>
      {/* No toolbar over an error: nothing it holds applies to a file that could not be read. */}
      <div class="dv-toolbar has-overflow" data-hide={fit.level()} ref={fit.bind} style={{ display: inEditor() || error() ? 'none' : undefined }}>
        <Show when={inEditor() ? null : file()}>
          {(f) => (
            <span class="fv-file-meta">
              {formatBytes(f().size)}
              {/* The encoding is read on the selector beside it, not repeated here. */}
              <Show when={f().text !== null}> · {detectEol(f().text!, 'lf').toUpperCase()}</Show>
              <Show when={f().lfs_pointer}> · Git LFS pointer</Show>
            </span>
          )}
        </Show>
        <Show when={!error()}>
        <div class="diff-toolbar-right">
          <Show when={!inEditor()}>
            <Show when={!file()?.binary}>
              <label class="fv-encoding" title={encoding() ? 'Text encoding used to read this file' : 'Text encoding, detected from the file (UTF-8 unless a BOM says otherwise)'}>
                <span class="sr-only">Encoding</span>
                <select class="form-input" value={encoding() ?? ''} onChange={e => pickEncoding(e.currentTarget.value)}>
                  {/* In auto mode the first option names the detected encoding, so the list does not offer it a second time. */}
                  <option value="">{!encoding() && detected() ? detected() : 'Auto (UTF-8 / BOM)'}</option>
                  <For each={ENCODINGS.filter(enc => encoding() || !sameEncoding(enc.value, file()?.encoding))}>{(enc) => <option value={enc.value}>{enc.label}</option>}</For>
                </select>
              </label>
            </Show>
            <Show when={isMarkdownPath(props.path)}>
              <div class="diff-seg" role="group" aria-label="Markdown display">
                <button class="diff-seg-btn" classList={{ active: !preview() }} aria-pressed={!preview()} onClick={() => setPreview(false)}>Code</button>
                <button class="diff-seg-btn" classList={{ active: preview() }} aria-pressed={preview()} onClick={() => setPreview(true)}>Preview</button>
              </div>
            </Show>
            <Show when={!file()?.binary}>
              <button class="diff-tool-btn tb-p4" disabled={text() === null} onClick={copy}>Copy</button>
            </Show>
            {/* No hosting remote: no link to copy or open, so neither control is offered. */}
            <Show when={props.rev !== WORKTREE && remotes.state === 'ready' && !linkReason()}>
              <button class="diff-tool-btn tb-p2" title="Select lines first to link to them" onClick={() => void linkTo(copyHostingLink)()}>Copy link</button>
              <button class="diff-tool-btn tb-p1" title="Select lines first to link to them" onClick={() => void linkTo(openHostingLink)()}>Open on the web</button>
            </Show>
            <Show when={props.rev === WORKTREE}>
              {/* aria-disabled, not disabled: the reason in the title stays reachable from the keyboard. */}
              <button class="diff-tool-btn accent" aria-disabled={editable() !== true ? 'true' : undefined} title={editable() === true ? 'Edit this file' : String(editable())}
                onClick={() => { if (editable() === true) setEditing(true); }}>Edit</button>
            </Show>
            <OverflowMenu items={[
              ...(props.rev !== WORKTREE && remotes.state === 'ready' && !linkReason() ? [
                { label: 'Open on the web', hidden: 1, onClick: () => void linkTo(openHostingLink)() },
                { label: 'Copy link', hidden: 2, onClick: () => void linkTo(copyHostingLink)() },
              ] : []),
              ...(file()?.binary ? [] : [{ label: 'Copy', hidden: 4, disabled: text() === null, onClick: copy }]),
            ].filter(it => hiddenAt(fit.level(), it.hidden))} />
          </Show>
        </div>
        </Show>
      </div>

      <Show when={!error()} fallback={
        <Show when={missing()} fallback={
          <div class="dv-empty">
            <LoadError title="Could not read the file" error={error()} fallback="Could not read the file" onRetry={() => setReloadTick(t => t + 1)} />
          </div>
        }>
          <div class="dv-empty dv-state fv-missing">
            <div class="dv-state-title">Not in this commit</div>
            <div class="dv-state-sub"><code class="fv-missing-path">{props.path}</code> does not exist in {revLabel(props.rev)}.</div>
            <button class="diff-tool-btn" onClick={() => void showFileViewTab('file', WORKTREE)}>Show working tree version</button>
          </div>
        </Show>
      }>
        <Show when={file()} fallback={<LoadingState text="Loading file…" />}>
          {(f) => (
            <Show when={inEditor()} fallback={
              <>
              <Show when={find.open()}>
                <FindBar root={() => bodyEl} selector={preview() ? '.md-preview' : '.dv-code'} onClose={find.close} />
              </Show>
              <div class="dv-body" ref={bodyEl}>
                <Show when={f().lfs_pointer}>
                  <div class="dv-notice">Stored with Git LFS: this is the pointer file, not the content.</div>
                </Show>
                <Show when={f().lossy && !f().binary}>
                  <div class="dv-notice">Some bytes are not valid {f().encoding} and are shown as �. Pick the file's encoding above.</div>
                </Show>
                <Show when={!isImagePath(props.path) || f().lfs_pointer} fallback={
                  <ImageDiff repoId={props.repoId} old={null} new={{ rev: props.rev, path: props.path }} single />
                }>
                  <Show when={!f().binary} fallback={
                    <div class="dv-empty dv-state">
                      <div class="dv-state-title">Binary file</div>
                      <div class="dv-state-sub">{binaryNotice()}</div>
                    </div>
                  }>
                    <Show when={!f().too_large} fallback={<div class="dv-empty">This file is too large to display ({formatBytes(f().size)}).</div>}>
                      <Show when={!preview()} fallback={
                        // innerHTML is safe here: renderMarkdown sanitizes with DOMPurify.
                        <div class="md-preview" onClick={onPreviewClick} innerHTML={renderMarkdown(text() ?? '')} />
                      }>
                        <div ref={codeEl} class="dv-lines fv-code" classList={{ wrap: diffWrap() }}>
                          <For each={showAll() ? lines() : lines().slice(0, LARGE_FILE_LINES)}>
                            {(line, i) => (
                              <div class="fv-code-row">
                                <span class="dv-ln">{i() + 1}</span>
                                <span class="dv-code"><CodeText text={line} segs={tokens()?.[i()]} /></span>
                              </div>
                            )}
                          </For>
                        </div>
                        <Show when={!showAll() && lines().length > LARGE_FILE_LINES}>
                          <div class="dv-empty">
                            Showing the first {LARGE_FILE_LINES.toLocaleString('en')} of {lines().length.toLocaleString('en')} lines.
                            <button class="diff-tool-btn" onClick={() => setShowAll(true)}>Show all</button>
                          </div>
                        </Show>
                      </Show>
                    </Show>
                  </Show>
                </Show>
              </div>
              </>
            }>
              <Suspense fallback={<LoadingState text="Loading editor…" />}>
                <FileEditor
                  repoId={props.repoId}
                  path={props.path}
                  file={f()}
                  encoding={encoding()}
                  onClose={() => { setEditing(false); setReloadTick(t => t + 1); }}
                />
              </Suspense>
            </Show>
          )}
        </Show>
      </Show>
    </div>
  );
}
