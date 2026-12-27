// Editable output of the built-in merge tool (CodeMirror). Keeps the range of every conflict
// in step with edits, so a take replaces only that conflict's text and hand edits elsewhere
// survive; conflicts are tinted (unresolved / resolved / current).
import { onCleanup, onMount } from 'solid-js';
import type { JSX } from 'solid-js';
import { Compartment, EditorState, Prec, RangeSetBuilder } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers, type DecorationSet } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { syntaxHighlighting } from '@codemirror/language';
import { search, searchKeymap } from '@codemirror/search';
import { classHighlighter } from '@lezer/highlight';
import { appSettings } from '../../stores/appStore';
import { languageFor } from '../../utils/highlightEngine';
import { hasMarkers, type TextRange } from '../../utils/mergeTool';
import { outputField, outputHistory, replaceConflictSpec, setCurrent, setRanges } from './outputState';

export interface OutputApi {
  replaceConflict(index: number, text: string): void;
  reset(text: string, ranges: TextRange[]): void;
  setCurrent(index: number, reveal: boolean): void;
  text(): string;
  ranges(): TextRange[];
}

function conflictDecorations(state: EditorState): DecorationSet {
  const { ranges, current } = state.field(outputField);
  const lines: { pos: number; cls: string }[] = [];
  ranges.forEach((r, i) => {
    const open = hasMarkers(state.doc.sliceString(r.from, r.to));
    const cls = `mt-out-conflict ${open ? 'unresolved' : 'resolved'}${i === current ? ' current' : ''}`;
    if (r.to <= r.from) {
      lines.push({ pos: state.doc.lineAt(Math.min(r.from, state.doc.length)).from, cls: `${cls} empty` });
      return;
    }
    const first = state.doc.lineAt(r.from).number;
    const last = state.doc.lineAt(Math.max(r.from, r.to - 1)).number;
    for (let n = first; n <= last; n++) {
      const line = state.doc.line(n);
      // Marker lines recede so the two sides read as the content of the pending block.
      lines.push({ pos: line.from, cls: open && /^(<{7}|={7}|>{7}|\|{7})/.test(line.text) ? `${cls} marker` : cls });
    }
  });
  lines.sort((x, y) => x.pos - y.pos);
  const builder = new RangeSetBuilder<Decoration>();
  let lastPos = -1;
  for (const l of lines) {
    if (l.pos === lastPos) continue;
    builder.add(l.pos, l.pos, Decoration.line({ class: l.cls }));
    lastPos = l.pos;
  }
  return builder.finish();
}

export default function MergeOutputEditor(props: {
  path: string;
  text: string;
  ranges: TextRange[];
  current: number;
  onReady: (api: OutputApi) => void;
  onChange: (text: string, ranges: TextRange[]) => void;
  onNavigate: (dir: 1 | -1) => void;
  onSave: () => void;
}): JSX.Element {
  let host!: HTMLDivElement;
  let view: EditorView | undefined;
  const language = new Compartment();

  const report = () => { if (view) props.onChange(view.state.doc.toString(), view.state.field(outputField).ranges); };

  onMount(() => {
    const s = appSettings();
    view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: props.text,
        extensions: [
          outputField.init(() => ({ ranges: props.ranges, current: props.current })),
          outputHistory,
          EditorView.decorations.compute([outputField, 'doc'], conflictDecorations),
          Prec.highest(keymap.of([
            { key: 'F7', run: () => { props.onNavigate(1); return true; } },
            { key: 'Shift-F7', run: () => { props.onNavigate(-1); return true; } },
            { key: 'Alt-ArrowDown', run: () => { props.onNavigate(1); return true; } },
            { key: 'Alt-ArrowUp', run: () => { props.onNavigate(-1); return true; } },
            { key: 'Mod-s', preventDefault: true, run: () => { props.onSave(); return true; } },
          ])),
          s.editor_line_numbers ? lineNumbers() : [],
          highlightActiveLine(),
          drawSelection(),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
          search({ top: true }),
          EditorState.tabSize.of(s.editor_tab_size),
          s.editor_word_wrap ? EditorView.lineWrapping : [],
          s.syntax_highlighting ? syntaxHighlighting(classHighlighter) : [],
          language.of([]),
          EditorView.updateListener.of(u => { if (u.docChanged) report(); }),
        ],
      }),
    });
    if (s.syntax_highlighting) {
      void languageFor(props.path).then(lang => {
        if (lang && view) view.dispatch({ effects: language.reconfigure(lang.extension) });
      });
    }
    const reveal = (index: number) => {
      const r = view?.state.field(outputField).ranges[index];
      if (view && r) view.dispatch({ effects: EditorView.scrollIntoView(Math.min(r.from, view.state.doc.length), { y: 'start', yMargin: 32 }) });
    };
    props.onReady({
      replaceConflict(index, text) {
        const spec = view ? replaceConflictSpec(view.state, index, text) : null;
        if (view && spec) view.dispatch(spec);
      },
      reset(text, ranges) {
        if (!view) return;
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, effects: setRanges.of(ranges) });
      },
      setCurrent(index, doReveal) {
        if (!view) return;
        view.dispatch({ effects: setCurrent.of(index) });
        if (doReveal) reveal(index);
      },
      text: () => view?.state.doc.toString() ?? '',
      ranges: () => view?.state.field(outputField).ranges ?? [],
    });
    reveal(props.current);
  });

  onCleanup(() => view?.destroy());

  return <div class="mt-output-host fv-editor" ref={host} />;
}
