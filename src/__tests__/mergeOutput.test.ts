import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { diff3Merge } from '../utils/diff3';
import {
  buildEditorOutput, conflictRegions, conflictStatus, editorChunkText, handEditedConflicts, initialState, reconcileResolutions, mergeToolReducer, outputForSave, toEditorOffsets,
  type MergeToolState,
} from '../utils/mergeTool';
import { history, undo } from '@codemirror/commands';
import { outputField, outputHistory, replaceConflictSpec } from '../components/mergetool/outputState';

const labels = { a: 'ours', b: 'theirs' };
const crlf = (...lines: string[]) => lines.map(l => `${l}\r\n`).join('');

/** The merge tool's editor flow on a real CodeMirror state: build, take, save. */
function session(base: string, a: string, b: string) {
  const result = diff3Merge(base, a, b);
  let s: MergeToolState = initialState(result);
  const out = buildEditorOutput(result, s.resolutions, labels);
  let state = EditorState.create({
    doc: out.text,
    extensions: [history(), outputField.init(() => ({ ranges: out.ranges, current: 0 })), outputHistory],
  });
  return {
    result,
    take(index: number, choice: 'a' | 'b' | 'ab' | 'ba' | 'none') {
      s = mergeToolReducer(result, s, { type: 'take', index, choice });
      const spec = replaceConflictSpec(state, index, editorChunkText(result, conflictRegions(result)[index], s.resolutions[index], labels));
      state = state.update(spec!).state;
    },
    type(pos: number, text: string) { state = state.update({ changes: { from: pos, insert: text } }).state; },
    doc: () => state.doc.toString(),
    undo() { undo({ state, dispatch: tr => { state = tr.state; } }); },
    status: () => state.field(outputField).ranges.map((r, i) => conflictStatus(s.resolutions[i] ?? null, state.doc.sliceString(r.from, r.to))),
    reconciled: () => reconcileResolutions(s, state.doc.toString(), state.field(outputField).ranges),
    edited: () => handEditedConflicts(result, s, state.doc.toString(), state.field(outputField).ranges, labels),
    ranges: () => state.field(outputField).ranges,
    save: (working: string) => outputForSave(state.doc.toString(), result, working),
  };
}

describe('merge tool output in the editor', () => {
  it('keeps conflict ranges on a CRLF file and writes CRLF back', () => {
    const t = session(crlf('1', '2', '3', '4', '5'), crlf('A1', '2', '3', '4', 'A5'), crlf('B1', '2', '3', '4', 'B5'));
    expect(t.doc()).not.toContain('\r');
    t.take(1, 'a');
    t.take(0, 'b');
    expect(t.doc()).toBe('B1\n2\n3\n4\nA5\n');
    expect(t.save(crlf('x'))).toBe(crlf('B1', '2', '3', '4', 'A5'));
  });

  it('writes LF back for an LF merge checked out as LF', () => {
    const lf = (...l: string[]) => l.map(x => `${x}\n`).join('');
    const t = session(lf('1', '2', '3'), lf('a', '2', '3'), lf('b', '2', '3'));
    t.take(0, 'ab');
    expect(t.save(lf('x'))).toBe(lf('a', 'b', '2', '3'));
    expect(t.save(crlf('x'))).toBe(crlf('a', 'b', '2', '3')); // LF blobs, CRLF checkout
  });

  it('converts offsets around CRLF line breaks', () => {
    expect(toEditorOffsets('a\r\nb\r\nc', [0, 1, 3, 4, 6, 7])).toEqual([0, 1, 2, 3, 4, 5]);
    expect(toEditorOffsets('a\nb', [2])).toEqual([2]);
  });

  it('does not let a later take swallow text typed right after a conflict', () => {
    const t = session(crlf('1', '2', '3'), crlf('a', '2', '3'), crlf('b', '2', '3'));
    t.take(0, 'a');
    const end = t.ranges()[0].to;
    t.type(end, 'typed\n');
    t.take(0, 'b');
    expect(t.doc()).toBe('b\ntyped\n2\n3\n');
  });

  it('finds conflicts edited by hand, which All A / All B asks about', () => {
    const t = session(crlf('1', '2', '3', '4', '5'), crlf('A1', '2', '3', '4', 'A5'), crlf('B1', '2', '3', '4', 'B5'));
    expect(t.edited()).toEqual([]);
    t.take(0, 'a');
    expect(t.edited()).toEqual([]);
    t.type(t.ranges()[0].from + 1, 'x');
    t.type(t.ranges()[1].from + 3, 'y');
    expect(t.edited()).toEqual([0, 1]);
  });

  it('undo of a take puts the markers back inside the conflict range', () => {
    const t = session(crlf('1', '2', '3'), crlf('a', '2', '3'), crlf('b', '2', '3'));
    const before = t.doc();
    const range = t.ranges()[0];
    t.take(0, 'none');
    expect(t.ranges()[0].to - t.ranges()[0].from).toBe(0);
    t.undo();
    expect(t.doc()).toBe(before);
    expect(t.ranges()[0]).toEqual(range);
  });

  it('an undone take is unresolved again', () => {
    const t = session(crlf('1', '2', '3'), crlf('a', '2', '3'), crlf('b', '2', '3'));
    t.take(0, 'b');
    expect(t.status()).toEqual(['resolved']);
    expect(t.reconciled().resolutions[0]).not.toBeNull();
    t.undo();
    expect(t.status()).toEqual(['unresolved']);
    expect(t.reconciled().resolutions[0]).toBeNull();
  });
});
