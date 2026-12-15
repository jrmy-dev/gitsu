// "Edit" mode of the conflict resolver: the conflicted file as text, with line numbers and the
// conflict markers tinted by the side they open (Current / Incoming). Loaded lazily with CodeMirror.
// One instance per file (the resolver keys it), so undo never crosses from one file to another.
import { createEffect, onCleanup, onMount } from 'solid-js';
import type { JSX } from 'solid-js';
import { EditorState, RangeSetBuilder, Transaction } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, keymap, lineNumbers, type DecorationSet } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { search, searchKeymap } from '@codemirror/search';
import { appSettings } from '../../stores/appStore';
import { editorTextCodec, markerKindsOfLines } from '../../utils/mergeTool';

const INPUT_DELAY_MS = 150;

function markerDecorations(state: EditorState): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  markerKindsOfLines(state.doc.iterLines()).forEach((kind, i) => {
    if (kind) {
      const from = state.doc.line(i + 1).from;
      builder.add(from, from, Decoration.line({ class: `mt-edit-${kind}` }));
    }
  });
  return builder.finish();
}

export default function ConflictTextEditor(props: { text: string; onInput: (text: string) => void }): JSX.Element {
  let host!: HTMLDivElement;
  let view: EditorView | undefined;
  const codec = editorTextCodec(props.text);
  let timer: number | undefined;
  let pending = false;

  // Typing is reported after a pause; blur and teardown report at once so no keystroke is lost.
  const flush = () => {
    window.clearTimeout(timer);
    if (!pending || !view) return;
    pending = false;
    props.onInput(codec.fromEditor(view.state.doc.toString()));
  };

  onMount(() => {
    const s = appSettings();
    view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: codec.toEditor(props.text),
        extensions: [
          EditorView.decorations.compute(['doc'], markerDecorations),
          lineNumbers(),
          drawSelection(),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
          search({ top: true }),
          EditorState.tabSize.of(s.editor_tab_size),
          s.editor_word_wrap ? EditorView.lineWrapping : [],
          EditorView.contentAttributes.of({ 'aria-label': 'Conflicted file text' }),
          EditorView.updateListener.of(u => {
            if (!u.docChanged || u.transactions.some(t => t.annotation(Transaction.remote))) return;
            pending = true;
            window.clearTimeout(timer);
            timer = window.setTimeout(flush, INPUT_DELAY_MS);
          }),
          EditorView.domEventHandlers({ blur: () => { flush(); return false; } }),
        ],
      }),
    });
  });

  // An accepted AI suggestion changes the text from outside the editor.
  createEffect(() => {
    const next = codec.toEditor(props.text);
    if (view && !pending && next !== view.state.doc.toString()) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next }, annotations: Transaction.remote.of(true) });
    }
  });

  onCleanup(() => { flush(); view?.destroy(); });

  return <div class="conflict-editor-host fv-editor" ref={host} />;
}
