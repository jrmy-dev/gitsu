import { describe, expect, it } from 'vitest';
import { diff3Merge } from '../utils/diff3';
import {
  buildOutput, changedConflicts, chunkText, conflictForSides, conflictRegions, conflictStatus, contentForSave, countMarkerBlocks,
  editLegend, editorTextCodec, initialState, mapPos, mapRanges, markerKindsOfLines, markerLineKinds, mergeToolReducer, resolutionChoice, sideDetail, sideNote, sideRoles, splitSideSha, suggestionChunk, type MergeToolState,
} from '../utils/mergeTool';

const L = (...lines: string[]) => lines.map(l => `${l}\n`).join('');
const labels = { a: 'ours', b: 'theirs' };
// Two conflicts separated by a stable line.
const result = diff3Merge(L('1', '2', '3', '4', '5'), L('A1', '2', '3', '4', 'A5'), L('B1', '2', '3', '4', 'B5', 'B6'));

describe('merge tool reducer', () => {
  it('starts unresolved, with markers in the output', () => {
    expect(result.conflicts).toBe(2);
    const s = initialState(result);
    const out = buildOutput(result, s.resolutions, labels);
    expect(out.text).toBe(L('<<<<<<< ours', 'A1', '=======', 'B1', '>>>>>>> theirs', '2', '3', '4',
      '<<<<<<< ours', 'A5', '=======', 'B5', 'B6', '>>>>>>> theirs'));
    expect(countMarkerBlocks(out.text)).toBe(2);
    expect(out.ranges.map(r => out.text.slice(r.from, r.to).split('\n')[0])).toEqual(['<<<<<<< ours', '<<<<<<< ours']);
  });

  it('takes A, B, both orders and none', () => {
    const [c0, c1] = conflictRegions(result);
    let s = initialState(result);
    s = mergeToolReducer(result, s, { type: 'take', index: 0, choice: 'a' });
    expect(chunkText(result, c0, s.resolutions[0], labels, '\n')).toBe(L('A1'));
    s = mergeToolReducer(result, s, { type: 'take', index: 1, choice: 'ba' });
    expect(chunkText(result, c1, s.resolutions[1], labels, '\n')).toBe(L('B5', 'B6', 'A5'));
    expect(resolutionChoice(c1, s.resolutions[1])).toBe('ba');
    s = mergeToolReducer(result, s, { type: 'take', index: 1, choice: 'none' });
    expect(chunkText(result, c1, s.resolutions[1], labels, '\n')).toBe('');
    expect(buildOutput(result, s.resolutions, labels).text).toBe(L('A1', '2', '3', '4'));
    expect(s.current).toBe(1);
  });

  it('builds a partial pick from clicked lines', () => {
    const c1 = conflictRegions(result)[1];
    let s = initialState(result);
    s = mergeToolReducer(result, s, { type: 'toggleLine', index: 1, side: 'b', line: 1 });
    s = mergeToolReducer(result, s, { type: 'toggleLine', index: 1, side: 'a', line: 0 });
    expect(resolutionChoice(c1, s.resolutions[1])).toBe('lines');
    expect(chunkText(result, c1, s.resolutions[1], labels, '\n')).toBe(L('A5', 'B6'));
    s = mergeToolReducer(result, s, { type: 'toggleLine', index: 1, side: 'b', line: 0 });
    expect(resolutionChoice(c1, s.resolutions[1])).toBe('ab');
    s = mergeToolReducer(result, s, { type: 'toggleLine', index: 1, side: 'a', line: 0 });
    expect(resolutionChoice(c1, s.resolutions[1])).toBe('b');
  });

  it('accepts a replacement text, takes all, navigates and resets', () => {
    let s: MergeToolState = initialState(result);
    s = mergeToolReducer(result, s, { type: 'setText', index: 0, text: 'merged\n' });
    expect(buildOutput(result, s.resolutions, labels).text.startsWith('merged\n2\n')).toBe(true);
    const prev = s;
    s = mergeToolReducer(result, s, { type: 'takeAll', choice: 'b', skip: [0] });
    expect(changedConflicts(prev, s)).toEqual([1]);
    expect(s.resolutions[0]).toBe(prev.resolutions[0]);
    s = mergeToolReducer(result, s, { type: 'takeAll', choice: 'b' });
    expect(buildOutput(result, s.resolutions, labels).text).toBe(L('B1', '2', '3', '4', 'B5', 'B6'));
    s = mergeToolReducer(result, s, { type: 'navigate', dir: 1 });
    expect(s.current).toBe(1);
    s = mergeToolReducer(result, s, { type: 'navigate', dir: 1 });
    expect(s.current).toBe(0);
    s = mergeToolReducer(result, s, { type: 'navigate', dir: -1 });
    expect(s.current).toBe(1);
    expect(mergeToolReducer(result, s, { type: 'goto', index: 7 })).toBe(s);
    s = mergeToolReducer(result, s, { type: 'unresolve', index: 1 });
    expect(s.resolutions[1]).toBeNull();
    expect(mergeToolReducer(result, s, { type: 'reset' })).toEqual(initialState(result));
  });

  it('adds the missing line break when a side ends without one', () => {
    const r = diff3Merge('x\n', 'a', 'b');
    const c = conflictRegions(r)[0];
    let s = initialState(r);
    expect(buildOutput(r, s.resolutions, labels).text).toBe(L('<<<<<<< ours', 'a', '=======', 'b', '>>>>>>> theirs'));
    s = mergeToolReducer(r, s, { type: 'take', index: 0, choice: 'ab' });
    expect(chunkText(r, c, s.resolutions[0], labels, '\n')).toBe('a\nb');
  });
});

describe('conflict ranges in the output', () => {
  it('maps positions through changes', () => {
    const changes = [{ from: 2, to: 4, insert: 5 }];
    expect(mapPos(1, changes, 1)).toBe(1);
    expect(mapPos(6, changes, 1)).toBe(9);
    expect(mapPos(2, changes, -1)).toBe(2);
    expect(mapPos(2, changes, 1)).toBe(7);
    expect(mapPos(4, changes, -1)).toBe(2);
  });

  it('keeps text typed at a range edge outside it and shifts the next ones', () => {
    const ranges = [{ from: 0, to: 4 }, { from: 10, to: 12 }];
    expect(mapRanges(ranges, [{ from: 4, to: 4, insert: 3 }])).toEqual([{ from: 0, to: 4 }, { from: 13, to: 15 }]);
    expect(mapRanges(ranges, [{ from: 0, to: 0, insert: 2 }])).toEqual([{ from: 2, to: 6 }, { from: 12, to: 14 }]);
    expect(mapRanges(ranges, [{ from: 2, to: 2, insert: 1 }])).toEqual([{ from: 0, to: 5 }, { from: 11, to: 13 }]); // inside: grows
    expect(mapRanges(ranges, [{ from: 6, to: 8, insert: 0 }])).toEqual([{ from: 0, to: 4 }, { from: 8, to: 10 }]);
  });

  it('replaces one conflict without growing an adjacent one', () => {
    const ranges = [{ from: 0, to: 4 }, { from: 4, to: 9 }, { from: 9, to: 9 }];
    const next = mapRanges(ranges, [{ from: 4, to: 9, insert: 2 }], 1);
    expect(next).toEqual([{ from: 0, to: 4 }, { from: 4, to: 6 }, { from: 6, to: 6 }]);
  });

  it('follows a pick applied to the built output', () => {
    let s = initialState(result);
    const out = buildOutput(result, s.resolutions, labels);
    s = mergeToolReducer(result, s, { type: 'take', index: 0, choice: 'b' });
    const chunk = chunkText(result, conflictRegions(result)[0], s.resolutions[0], labels, '\n');
    const r0 = out.ranges[0];
    const text = out.text.slice(0, r0.from) + chunk + out.text.slice(r0.to);
    const ranges = mapRanges(out.ranges, [{ from: r0.from, to: r0.to, insert: chunk.length }], 0);
    expect(text).toBe(buildOutput(result, s.resolutions, labels).text);
    expect(ranges).toEqual(buildOutput(result, s.resolutions, labels).ranges);
  });
});

describe('saving', () => {
  it('reports markers and conflicts edited by hand', () => {
    expect(countMarkerBlocks('a\n<<<<<<< x\nb\n=======\nc\n>>>>>>> y\n')).toBe(1);
    expect(countMarkerBlocks('a <<<<<<< not a marker\n')).toBe(0);
    expect(conflictStatus(null, '<<<<<<< x\n')).toBe('unresolved');
    expect(conflictStatus(null, 'hand merged\n')).toBe('edited');
    expect(conflictStatus({ type: 'text', text: '' }, '')).toBe('resolved');
  });

  it('writes the working file line endings when the blobs are LF', () => {
    expect(contentForSave('a\nb\n', 'x\r\ny\r\n')).toBe('a\r\nb\r\n');
    expect(contentForSave('a\nb\n', 'x\ny\n')).toBe('a\nb\n');
    expect(contentForSave('a\r\nb\n', 'x\r\ny\r\n')).toBe('a\r\nb\n');
  });
});

describe('files the merge tool edits', () => {
  it('excludes symlinks and submodules', async () => {
    const { isRegularFileMode } = await import('../utils/mergeTool');
    expect(isRegularFileMode(0o100644)).toBe(true);
    expect(isRegularFileMode(0o100755)).toBe(true);
    expect(isRegularFileMode(undefined)).toBe(true);
    expect(isRegularFileMode(0o120000)).toBe(false);
    expect(isRegularFileMode(0o160000)).toBe(false);
  });
});

describe('suggestions in the merge tool', () => {
  it('finds the conflict of a Git conflict block by its sides', () => {
    expect(conflictForSides(result, L('A1'), L('B1'))).toBe(0);
    expect(conflictForSides(result, 'A5\r\n', 'B5\r\nB6\r\n')).toBe(1);
    expect(conflictForSides(result, L('A1'), L('B5'))).toBeNull();
    const twice = diff3Merge(L('1', 'x', '2', 'x'), L('1', 'a', '2', 'a'), L('1', 'b', '2', 'b'));
    expect(twice.conflicts).toBe(2);
    expect(conflictForSides(twice, L('a'), L('b'))).toBeNull();
  });

  it('keeps a missing final line break', () => {
    const r = diff3Merge('1\nx', '1\na', '1\nb');
    expect(suggestionChunk(r, 0, 'merged\n')).toBe('merged');
    expect(suggestionChunk(result, 0, 'merged\r\n')).toBe('merged\n');
  });
});

describe('side vocabulary', () => {
  it('names the rebase sides after what they are', () => {
    expect(sideRoles('merge')).toEqual({ current: 'Current', incoming: 'Incoming' });
    expect(sideRoles('rebase')).toEqual({ current: 'Current (upstream)', incoming: 'Incoming (your commit)' });
  });

  it('does not repeat the role inside the side label', () => {
    expect(sideDetail("Current branch 'main'")).toBe('“main”');
    expect(sideDetail('Incoming 07eb78f feat: x')).toBe('07eb78f feat: x');
    expect(sideDetail('Your commit 1a2b3c4 fix')).toBe('1a2b3c4 fix');
    expect(sideDetail('Current HEAD')).toBe('HEAD');
    expect(sideDetail('Current')).toBe('');
    expect(sideDetail('Cherry-picked commit abc')).toBe('Cherry-picked commit abc');
  });

  it('drops the quotes around a value that is a SHA and a subject', () => {
    expect(sideDetail("Upstream '205c5b6 chore: don't track' (with the commits already rebased)"))
      .toBe("205c5b6 chore: don't track");
    expect(sideDetail("Incoming 07eb78f Merge branches 'a' and 'b'")).toBe("07eb78f Merge branches 'a' and 'b'");
  });

  it('moves the backend note after the value to the tooltip, never a subject of its own', () => {
    expect(sideNote("Upstream '205c5b6 chore: track' (with the commits already rebased)")).toBe('with the commits already rebased');
    expect(sideDetail("Upstream 'main' (with the commits already rebased)")).toBe('“main”');
    expect(sideNote('Incoming 07eb78f feat: x (#26)')).toBe('');
    expect(sideDetail('Incoming 07eb78f feat: x (#26)')).toBe('07eb78f feat: x (#26)');
  });

  it('sets a leading commit id apart from the subject', () => {
    expect(splitSideSha('07eb78f feat: x')).toEqual({ sha: '07eb78f', rest: ' feat: x' });
    expect(splitSideSha('“main”')).toEqual({ sha: null, rest: '“main”' });
    expect(splitSideSha('HEAD')).toEqual({ sha: null, rest: 'HEAD' });
  });

  it('writes the raw label, straight quotes included, into the marker lines', () => {
    const raw = { a: "Current branch 'main'", b: 'Incoming x' };
    expect(chunkText(result, conflictRegions(result)[0], null, raw, '\n').startsWith("<<<<<<< Current branch 'main'\n")).toBe(true);
  });

  it('explains the markers with the same names', () => {
    const legend = editLegend(sideRoles('rebase'));
    expect(legend).toContain('<<<<<<< to ======= is Current (upstream)');
    expect(legend).toContain('======= to >>>>>>> is Incoming (your commit)');
  });
});

describe('markerLineKinds', () => {
  it('tells the sides of a conflict apart', () => {
    expect(markerLineKinds(['a', '<<<<<<< HEAD', 'ours', '=======', 'theirs', '>>>>>>> topic', 'z'].join('\n')))
      .toEqual([null, 'marker', 'current', 'marker', 'incoming', 'marker', null]);
  });

  it('knows the base section of diff3 markers', () => {
    expect(markerLineKinds(['<<<<<<< a', 'o', '||||||| base', 'b', '=======', 't', '>>>>>>> b'].join('\n')))
      .toEqual(['marker', 'current', 'marker', 'base', 'marker', 'incoming', 'marker']);
  });

  it('ignores a separator-looking line outside a conflict', () => {
    expect(markerLineKinds(['Title', '=======', 'text'].join('\n'))).toEqual([null, null, null]);
  });
});

describe('sideDetail word boundary', () => {
  it('only strips a whole role word', () => {
    expect(sideDetail('incoming-fixes')).toBe('incoming-fixes');
    expect(sideDetail('upstream/main')).toBe('upstream/main');
    expect(sideDetail('currentuser')).toBe('currentuser');
    expect(sideDetail('Upstream')).toBe('');
    expect(sideDetail("Upstream 'main' (with the commits already rebased)")).toBe('“main”');
  });
});

describe('markerKindsOfLines', () => {
  it('reads lines from any iterable', () => {
    expect(markerKindsOfLines(new Set(['<<<<<<< a', 'x', '=======', 'y', '>>>>>>> b'])))
      .toEqual(['marker', 'current', 'marker', 'incoming', 'marker']);
  });
});

describe('editorTextCodec', () => {
  it('writes CRLF files back with CRLF, trailing newline included', () => {
    const file = 'a\r\nb\r\n';
    const codec = editorTextCodec(file);
    expect(codec.toEditor(file)).toBe('a\nb\n');
    expect(codec.fromEditor(codec.toEditor(file))).toBe(file);
    expect(codec.fromEditor('a\nb\nc')).toBe('a\r\nb\r\nc');
  });

  it('leaves LF files and a missing trailing newline alone', () => {
    const codec = editorTextCodec('a\nb');
    expect(codec.fromEditor(codec.toEditor('a\nb'))).toBe('a\nb');
    expect(codec.fromEditor('a\nb\n')).toBe('a\nb\n');
  });
});
