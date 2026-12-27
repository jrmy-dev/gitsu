// CodeMirror editor for one working-tree file: Save (Ctrl/⌘+S), Save and stage, line
// endings and encoding kept, refused when the file changed on disk since it was opened
// (unless the user overwrites). Loaded lazily with CodeMirror.
import { createSignal, onCleanup, onMount, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { Compartment, EditorState } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { indentUnit, syntaxHighlighting } from '@codemirror/language';
import { openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { classHighlighter } from '@lezer/highlight';
import { appSettings } from '../../stores/appStore';
import { notifyRepoChanged } from '../../stores/repoStore';
import { setLeaveGuard } from '../../stores/fileViewStore';
import { exclusive } from '../../gitActions';
import { languageFor } from '../../utils/highlightEngine';
import { applyEol, defaultEol, detectEol, hasMixedEol, normalizeEol, type Eol } from '../../utils/textFile';
import { errorMessage, toastError } from '../../utils/errorHandler';
import type { FileContentDTO, FileStamp } from '../../types';
import { confirm } from '../ConfirmDialog';
import { showToast } from '../Toast';
import { formatShortcut } from '../../keys';
import { registerFinder } from '../../stores/findStore';

const CHANGED_ON_DISK = 'File changed on disk';
const SEARCH_PHRASES: Record<string, string> = {
  next: 'Next', previous: 'Previous', all: 'Select all', 'match case': 'Match case', regexp: 'Regex',
  'by word': 'Whole word', replace: 'Replace', 'replace all': 'Replace all', close: 'Close',
};
const isWindows = typeof navigator !== 'undefined' && /windows/i.test(navigator.userAgent);

export default function FileEditor(props: {
  repoId: string;
  path: string;
  file: FileContentDTO;
  /** Encoding chosen in the file view; null = what the file was read with. */
  encoding: string | null;
  onClose: () => void;
}): JSX.Element {
  const initial = props.file.text ?? '';
  const eol: Eol = detectEol(initial, defaultEol(appSettings().editor_eol, isWindows));
  const mixed = hasMixedEol(initial);
  const encoding = props.encoding ?? props.file.encoding;
  let stamp: FileStamp | null = props.file.stamp;
  const [dirty, setDirty] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  let host!: HTMLDivElement;
  let view: EditorView | undefined;
  const language = new Compartment();

  async function write(content: string): Promise<boolean> {
    try {
      stamp = await invoke<FileStamp>('cmd_write_worktree_file', {
        repoId: props.repoId, path: props.path, content, encoding, bom: props.file.bom, expected: stamp,
      });
      return true;
    } catch (e) {
      const msg = errorMessage(e);
      if (!msg.startsWith(CHANGED_ON_DISK)) { toastError(e, 'Could not save'); return false; }
      const overwrite = await confirm({
        title: 'File changed on disk',
        message: `${props.path} was modified by another program since you opened it. Overwrite it with your version?`,
        confirmLabel: 'Overwrite',
        dangerConfirm: true,
      });
      if (!overwrite) return false;
      try {
        stamp = await invoke<FileStamp>('cmd_write_worktree_file', {
          repoId: props.repoId, path: props.path, content, encoding, bom: props.file.bom, expected: null,
        });
        return true;
      } catch (e2) {
        toastError(e2, 'Could not save');
        return false;
      }
    }
  }

  async function save(stage: boolean): Promise<void> {
    if (!view || saving()) return;
    setSaving(true);
    try {
      const doc = view.state.doc;
      const content = applyEol(doc.toString(), eol);
      if ((dirty() || !stage) && !(await write(content))) return;
      // Keystrokes typed while the file was being written are still unsaved.
      setDirty(!!view && !view.state.doc.eq(doc));
      if (stage) {
        await exclusive(props.repoId, 'staging', async () => {
          try {
            await invoke('cmd_stage_file', { repoId: props.repoId, path: props.path });
            showToast('Saved and staged', 'success', props.path);
          } catch (e) {
            toastError(e, 'Saved, but staging failed');
          }
        });
      } else {
        showToast('Saved', 'success', props.path);
        notifyRepoChanged();
      }
    } finally {
      setSaving(false);
    }
  }

  async function discardOk(): Promise<boolean> {
    if (!dirty()) return true;
    return confirm({
      title: 'Discard unsaved changes?',
      message: `Your edits to ${props.path} have not been saved.`,
      confirmLabel: 'Discard edits',
      dangerConfirm: true,
    });
  }

  async function close() {
    if (await discardOk()) props.onClose();
  }

  onMount(() => {
    const s = appSettings();
    const tab = s.editor_tab_size;
    view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: normalizeEol(initial),
        extensions: [
          s.editor_line_numbers ? [lineNumbers(), highlightActiveLineGutter()] : [],
          highlightActiveLine(),
          drawSelection(),
          history(),
          keymap.of([
            { key: 'Mod-s', preventDefault: true, run: () => { void save(false); return true; } },
            indentWithTab,
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap,
          ]),
          search({ top: true }),
          EditorState.phrases.of(SEARCH_PHRASES),
          // Keep a revealed match clear of the sticky line-number gutter.
          EditorView.scrollMargins.of(v => ({ left: (v.dom.querySelector<HTMLElement>('.cm-gutters')?.offsetWidth ?? 0) + 24 })),
          EditorState.tabSize.of(tab),
          indentUnit.of(initial.includes('\n\t') ? '\t' : ' '.repeat(tab)),
          s.editor_word_wrap ? EditorView.lineWrapping : [],
          s.syntax_highlighting ? syntaxHighlighting(classHighlighter) : [],
          language.of([]),
          EditorView.updateListener.of(u => { if (u.docChanged) setDirty(true); }),
        ],
      }),
    });
    view.focus();
    if (s.syntax_highlighting) {
      void languageFor(props.path).then(lang => {
        if (lang && view) view.dispatch({ effects: language.reconfigure(lang.extension) });
      });
    }
    setLeaveGuard(() => (dirty() ? discardOk() : true));
    const off = registerFinder({ root: () => host, open: () => { if (view) { openSearchPanel(view); view.focus(); } } });
    onCleanup(off);
  });

  onCleanup(() => {
    setLeaveGuard(null);
    view?.destroy();
  });

  return (
    <div class="fv-editor">
      <div class="dv-toolbar fv-editor-bar">
        <span class="fv-file-meta">
          Editing · {eol.toUpperCase()} · {encoding}{dirty() ? ' · modified' : ''}
        </span>
        <div class="diff-toolbar-right">
          {/* While dirty, Save is the one primary and Close editor steps back to a ghost. */}
          <button class="diff-tool-btn" classList={{ 'is-ghost': dirty() }} disabled={saving()} onClick={() => void close()}>Close editor</button>
          <button class="diff-tool-btn" disabled={saving()} onClick={() => void save(true)}>{dirty() ? 'Save and stage' : 'Stage file'}</button>
          {/* aria-disabled, not disabled: the reason stays reachable from the keyboard. */}
          <button class={dirty() ? 'btn-primary fv-editor-save' : 'diff-tool-btn accent'} aria-disabled={saving() || !dirty() ? 'true' : undefined}
            title={dirty() ? `Save (${formatShortcut('Mod+S')})` : 'No changes to save'}
            onClick={() => { if (!saving() && dirty()) void save(false); }}>Save</button>
        </div>
      </div>
      <Show when={mixed}>
        <div class="dv-notice">This file mixes CRLF and LF line endings: saving writes {eol.toUpperCase()} everywhere.</div>
      </Show>
      <div class="fv-editor-host" ref={host} />
    </div>
  );
}
