// CodeMirror state of the merge tool's output: the conflict ranges, mapped through every edit,
// and the current conflict. No DOM, so it can be tested on an EditorState alone.
import { StateEffect, StateField, type EditorState, type TransactionSpec } from '@codemirror/state';
import { invertedEffects } from '@codemirror/commands';
import { mapRanges, type TextChange, type TextRange } from '../../utils/mergeTool';

export interface OutputState { ranges: TextRange[]; current: number }

export const setRanges = StateEffect.define<TextRange[]>();
export const replacedConflict = StateEffect.define<number>();
export const setCurrent = StateEffect.define<number>();

export const outputField = StateField.define<OutputState>({
  create: () => ({ ranges: [], current: 0 }),
  update(value, tr) {
    let { ranges, current } = value;
    let replaced: number | null = null;
    for (const e of tr.effects) if (e.is(replacedConflict)) replaced = e.value;
    if (tr.docChanged) {
      const changes: TextChange[] = [];
      tr.changes.iterChanges((fromA, toA, fromB, toB) => { changes.push({ from: fromA, to: toA, insert: toB - fromB }); });
      ranges = mapRanges(ranges, changes, replaced);
    }
    for (const e of tr.effects) {
      if (e.is(setRanges)) ranges = e.value;
      if (e.is(setCurrent)) current = e.value;
    }
    return ranges === value.ranges && current === value.current ? value : { ranges, current };
  },
});

/**
 * Undo / redo of a take or a reset carry the same effect, so the conflict range follows the
 * restored text instead of staying where the replaced text was.
 */
export const outputHistory = invertedEffects.of(tr => {
  const out: StateEffect<unknown>[] = [];
  for (const e of tr.effects) {
    if (e.is(replacedConflict)) out.push(replacedConflict.of(e.value));
    if (e.is(setRanges)) out.push(setRanges.of(tr.startState.field(outputField).ranges));
  }
  return out;
});

/** The transaction writing `text` over conflict `index`; null when there is no such conflict. */
export function replaceConflictSpec(state: EditorState, index: number, text: string): TransactionSpec | null {
  const r = state.field(outputField).ranges[index];
  if (!r) return null;
  return { changes: { from: r.from, to: r.to, insert: text }, effects: replacedConflict.of(index) };
}
