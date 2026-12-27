// State of the built-in merge tool: one resolution per conflict of a diff3 result, the
// output text built from it, conflict ranges kept in step with edits of the output, and the
// checks done before saving. Pure, so other resolvers (e.g. suggestions) can drive it.
import type { Diff3Result, MergeRegion } from './diff3';
import { applyEol, detectEol } from './textFile';

/**
 * How one conflict is resolved: chosen lines of A and B (indexes within the conflict's lines
 * of that side) in the given order, or a replacement text.
 */
export type Resolution =
  | { type: 'lines'; a: number[]; b: number[]; order: 'ab' | 'ba' }
  | { type: 'text'; text: string };

export type TakeChoice = 'a' | 'b' | 'ab' | 'ba' | 'none';

export interface MergeLabels { a: string; b: string }

export interface MergeToolState {
  /** One entry per conflict; null while unresolved (the output keeps its markers). */
  resolutions: (Resolution | null)[];
  /** Conflict shown / targeted by the take actions. */
  current: number;
}

export type MergeToolAction =
  | { type: 'take'; index: number; choice: TakeChoice }
  | { type: 'takeAll'; choice: 'a' | 'b'; skip?: number[] }
  | { type: 'toggleLine'; index: number; side: 'a' | 'b'; line: number }
  | { type: 'setText'; index: number; text: string }
  | { type: 'unresolve'; index: number }
  | { type: 'navigate'; dir: 1 | -1 }
  | { type: 'goto'; index: number }
  | { type: 'reset' };

/** Character range of a conflict in the output text. */
export interface TextRange { from: number; to: number }

/** A replacement in old-document coordinates: [from, to) became `insert` characters. */
export interface TextChange { from: number; to: number; insert: number }

const MARKER_LINE = /^(<{7}|={7}|>{7})(?: |\r?$)/m;

/** Symlinks (0o120000) and submodules (0o160000) are not text the merge tool may rewrite. */
export function isRegularFileMode(mode: number | undefined): boolean {
  return mode === undefined || mode === 0 || (mode & 0o170000) === 0o100000;
}

export function conflictRegions(result: Diff3Result): MergeRegion[] {
  return result.regions.filter(r => r.kind === 'conflict');
}

export function initialState(result: Diff3Result): MergeToolState {
  return { resolutions: new Array(result.conflicts).fill(null), current: 0 };
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

export function takeResolution(region: MergeRegion, choice: TakeChoice): Resolution {
  const na = region.a.end - region.a.start;
  const nb = region.b.end - region.b.start;
  switch (choice) {
    case 'a': return { type: 'lines', a: range(na), b: [], order: 'ab' };
    case 'b': return { type: 'lines', a: [], b: range(nb), order: 'ab' };
    case 'ab': return { type: 'lines', a: range(na), b: range(nb), order: 'ab' };
    case 'ba': return { type: 'lines', a: range(na), b: range(nb), order: 'ba' };
    case 'none': return { type: 'lines', a: [], b: [], order: 'ab' };
  }
}

/** The take button matching a resolution, 'lines' for a partial pick, null when unresolved. */
export function resolutionChoice(region: MergeRegion, res: Resolution | null): TakeChoice | 'lines' | 'text' | null {
  if (!res) return null;
  if (res.type === 'text') return 'text';
  const allA = res.a.length === region.a.end - region.a.start;
  const allB = res.b.length === region.b.end - region.b.start;
  if (!res.a.length && !res.b.length) return 'none';
  if (allA && !res.b.length) return 'a';
  if (allB && !res.a.length) return 'b';
  if (allA && allB) return res.order;
  return 'lines';
}

function toggleIn(list: number[], n: number): number[] {
  return list.includes(n) ? list.filter(x => x !== n) : [...list, n].sort((x, y) => x - y);
}

export function mergeToolReducer(result: Diff3Result, state: MergeToolState, action: MergeToolAction): MergeToolState {
  const regions = conflictRegions(result);
  const count = regions.length;
  const set = (index: number, res: Resolution | null): MergeToolState => {
    if (index < 0 || index >= count) return state;
    const resolutions = state.resolutions.slice();
    resolutions[index] = res;
    return { ...state, resolutions, current: index };
  };
  switch (action.type) {
    case 'take':
      return set(action.index, takeResolution(regions[action.index], action.choice));
    case 'takeAll':
      return {
        ...state,
        resolutions: regions.map((r, i) => (action.skip?.includes(i) ? state.resolutions[i] : takeResolution(r, action.choice))),
      };
    case 'toggleLine': {
      const prev = state.resolutions[action.index];
      const base = prev?.type === 'lines' ? prev : { type: 'lines' as const, a: [], b: [], order: 'ab' as const };
      return set(action.index, { ...base, [action.side]: toggleIn(base[action.side], action.line) });
    }
    case 'setText':
      return set(action.index, { type: 'text', text: action.text });
    case 'unresolve':
      return set(action.index, null);
    case 'navigate':
      if (!count) return state;
      return { ...state, current: (state.current + action.dir + count) % count };
    case 'goto':
      return action.index >= 0 && action.index < count ? { ...state, current: action.index } : state;
    case 'reset':
      return initialState(result);
  }
}

/** Conflicts whose resolution object changed between two states. */
export function changedConflicts(prev: MergeToolState, next: MergeToolState): number[] {
  const out: number[] = [];
  next.resolutions.forEach((r, i) => { if (r !== prev.resolutions[i]) out.push(i); });
  return out;
}

export function eolOf(result: Diff3Result): string {
  const sample = result.a.slice(0, 200).join('') || result.b.slice(0, 200).join('');
  return detectEol(sample, 'lf') === 'crlf' ? '\r\n' : '\n';
}

/** Concatenates lines, adding a line break after a last line that had none when more follows. */
export function joinLines(lines: readonly string[], eol: string, terminate = false): string {
  let out = '';
  for (let i = 0; i < lines.length; i++) {
    out += lines[i];
    const more = i < lines.length - 1 || terminate;
    if (more && !lines[i].endsWith('\n')) out += eol;
  }
  return out;
}

/** Text of a conflict in the output: its resolution, or Git-style markers while unresolved. */
export function chunkText(result: Diff3Result, region: MergeRegion, res: Resolution | null, labels: MergeLabels, eol: string): string {
  const aLines = result.a.slice(region.a.start, region.a.end);
  const bLines = result.b.slice(region.b.start, region.b.end);
  if (!res) {
    return `<<<<<<< ${labels.a}${eol}${joinLines(aLines, eol, true)}=======${eol}${joinLines(bLines, eol, true)}>>>>>>> ${labels.b}${eol}`;
  }
  if (res.type === 'text') return res.text;
  const pickedA = res.a.filter(i => i < aLines.length).map(i => aLines[i]);
  const pickedB = res.b.filter(i => i < bLines.length).map(i => bLines[i]);
  const last = result.regions[result.regions.length - 1] === region;
  return joinLines(res.order === 'ab' ? [...pickedA, ...pickedB] : [...pickedB, ...pickedA], eol, !last);
}

/** The whole output and the range of every conflict in it. */
export function buildOutput(result: Diff3Result, resolutions: readonly (Resolution | null)[], labels: MergeLabels): { text: string; ranges: TextRange[] } {
  const eol = eolOf(result);
  let text = '';
  const ranges: TextRange[] = [];
  for (const region of result.regions) {
    const chunk = region.kind === 'conflict'
      ? chunkText(result, region, resolutions[region.conflict] ?? null, labels, eol)
      : joinLines(region.lines, eol);
    if (chunk && text && !text.endsWith('\n')) text += eol;
    if (region.kind === 'conflict') ranges.push({ from: text.length, to: text.length + chunk.length });
    text += chunk;
  }
  return { text, ranges };
}

// ── Editor copy ──────────────────────────────────────────────────────────────
// CodeMirror stores every line break as one character, so the output it edits is the
// LF form of the merge, with offsets shifted accordingly; line endings come back on save.

export function toEditorText(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** Offsets of `text` converted to offsets in `toEditorText(text)` (each CRLF counts once). */
export function toEditorOffsets(text: string, offsets: readonly number[]): number[] {
  const crlf: number[] = [];
  for (let i = text.indexOf('\r\n'); i >= 0; i = text.indexOf('\r\n', i + 2)) crlf.push(i);
  return offsets.map(pos => {
    let before = 0;
    while (before < crlf.length && crlf[before] < pos - 1) before++;
    // A position between CR and LF (never produced for ranges) maps to the line break.
    if (before < crlf.length && crlf[before] === pos - 1) before++;
    return pos - before;
  });
}

/** `buildOutput` in the editor's form: LF text and offsets. */
export function buildEditorOutput(result: Diff3Result, resolutions: readonly (Resolution | null)[], labels: MergeLabels): { text: string; ranges: TextRange[] } {
  const out = buildOutput(result, resolutions, labels);
  const flat = toEditorOffsets(out.text, out.ranges.flatMap(r => [r.from, r.to]));
  return { text: toEditorText(out.text), ranges: out.ranges.map((_, i) => ({ from: flat[2 * i], to: flat[2 * i + 1] })) };
}

/** `chunkText` in the editor's form. */
export function editorChunkText(result: Diff3Result, region: MergeRegion, res: Resolution | null, labels: MergeLabels): string {
  return toEditorText(chunkText(result, region, res, labels, '\n'));
}

/**
 * The file to write from the editor's text: the merge's line ending (CRLF when the sides use
 * it), then the working file's when the blobs are LF and the checkout is CRLF.
 */
export function outputForSave(editorText: string, result: Diff3Result, workingFile: string): string {
  const text = eolOf(result) === '\r\n' ? editorText.replace(/\n/g, '\r\n') : editorText;
  return contentForSave(text, workingFile);
}

/**
 * Maps a position through ordered, non-overlapping changes. A position touching a change
 * goes before (`assoc` < 0) or after (`assoc` > 0) the inserted text.
 */
export function mapPos(pos: number, changes: readonly TextChange[], assoc: -1 | 1): number {
  let delta = 0;
  for (const c of changes) {
    if (pos < c.from) break;
    if (pos > c.to) { delta += c.insert - (c.to - c.from); continue; }
    return c.from + delta + (assoc < 0 ? 0 : c.insert);
  }
  return pos + delta;
}

/**
 * Keeps the conflict ranges on their text. Text typed at a range's edge stays outside it, so a
 * later take never swallows it; only the replacement of conflict `replaced` (a take, or its
 * undo) sets that range to the new text.
 */
export function mapRanges(ranges: readonly TextRange[], changes: readonly TextChange[], replaced: number | null = null): TextRange[] {
  if (!changes.length) return ranges.slice();
  return ranges.map((r, i) => {
    if (i === replaced) return { from: mapPos(r.from, changes, -1), to: mapPos(r.to, changes, 1) };
    const from = mapPos(r.from, changes, 1);
    return { from, to: Math.max(from, mapPos(r.to, changes, -1)) };
  });
}

/**
 * Conflicts whose text in the output is not what their resolution (or markers) would write:
 * edited by hand. `text` and `ranges` are the editor's.
 */
export function handEditedConflicts(result: Diff3Result, state: MergeToolState, text: string, ranges: readonly TextRange[], labels: MergeLabels): number[] {
  const regions = conflictRegions(result);
  const out: number[] = [];
  ranges.forEach((r, i) => {
    const region = regions[i];
    if (region && text.slice(r.from, r.to) !== editorChunkText(result, region, state.resolutions[i] ?? null, labels)) out.push(i);
  });
  return out;
}

export function hasMarkers(text: string): boolean {
  return MARKER_LINE.test(text);
}

/** Number of `<<<<<<<` conflict blocks left in a text. */
export function countMarkerBlocks(text: string): number {
  const m = text.match(/^<{7}(?: |\r?$)/gm);
  return m ? m.length : 0;
}

export type ConflictStatus = 'unresolved' | 'resolved' | 'edited';

/**
 * Unresolved while the output still has markers there (also after an undo of a take), else
 * resolved with a take or edited by hand.
 */
export function conflictStatus(res: Resolution | null, outputSlice: string): ConflictStatus {
  if (hasMarkers(outputSlice)) return 'unresolved';
  return res ? 'resolved' : 'edited';
}

/**
 * Drops the resolution of conflicts whose markers are back in the output (undo of a take), so
 * the take buttons and counters follow the text. Returns `state` itself when nothing changed.
 */
export function reconcileResolutions(state: MergeToolState, text: string, ranges: readonly TextRange[]): MergeToolState {
  let resolutions: (Resolution | null)[] | null = null;
  ranges.forEach((r, i) => {
    if (state.resolutions[i] && hasMarkers(text.slice(r.from, r.to))) {
      resolutions ??= state.resolutions.slice();
      resolutions[i] = null;
    }
  });
  return resolutions ? { ...state, resolutions } : state;
}

/**
 * The content to write: the output with the line endings of the working file when the merge
 * was computed from LF blobs and the file is checked out with CRLF (core.autocrlf).
 */
export function contentForSave(output: string, workingFile: string): string {
  if (output.includes('\r\n') || !output.includes('\n')) return output;
  return detectEol(workingFile, 'lf') === 'crlf' ? output.replace(/\n/g, '\r\n') : output;
}

// ── Suggestions ──────────────────────────────────────────────────────────────

/**
 * The conflict whose A and B lines are exactly `ours` and `theirs` (a conflict block of the
 * working file), or null when none or several match: the merge tool may split the file's
 * conflicts differently from Git.
 */
export function conflictForSides(result: Diff3Result, ours: string, theirs: string): number | null {
  const a = toEditorText(ours);
  const b = toEditorText(theirs);
  const hits = conflictRegions(result).filter(r =>
    toEditorText(joinLines(result.a.slice(r.a.start, r.a.end), '\n', true)) === a
    && toEditorText(joinLines(result.b.slice(r.b.start, r.b.end), '\n', true)) === b);
  return hits.length === 1 ? hits[0].conflict : null;
}

/** A suggested replacement of a whole conflict block, as the output text of conflict `index`. */
export function suggestionChunk(result: Diff3Result, index: number, resolution: string): string {
  const text = toEditorText(resolution);
  const region = conflictRegions(result)[index];
  const last = region && result.regions[result.regions.length - 1] === region;
  const lastLine = (lines: string[], r: { start: number; end: number }) => (r.end > r.start ? lines[r.end - 1] : '\n');
  // The file ends inside this conflict without a final line break: keep it that way.
  if (last && !lastLine(result.a, region.a).endsWith('\n') && !lastLine(result.b, region.b).endsWith('\n')) {
    return text.replace(/\n$/, '');
  }
  return text;
}

// ── Side vocabulary ──────────────────────────────────────────────────────────
// One naming everywhere: the side kept in place is "Current", the one brought in is "Incoming".

export interface SideRoles { current: string; incoming: string }

/** A rebase replays your commit on top of the upstream, so Current is the upstream there. */
export function sideRoles(operation: string): SideRoles {
  return operation === 'rebase'
    ? { current: 'Current (upstream)', incoming: 'Incoming (your commit)' }
    : { current: 'Current', incoming: 'Incoming' };
}

/**
 * The part of a side label that adds to its role name, for display: "Current branch 'main'" becomes "“main”".
 * Display only: marker lines keep the backend's raw label, so the saved file stays ASCII.
 */
export function sideDetail(label: string): string {
  const rest = sideRest(label).replace(SIDE_NOTE, '');
  // The backend quotes only the value right after the role: anchored, so quotes inside a commit subject are left alone,
  // and greedy up to the quote that ends the value, so an apostrophe inside it does not split it.
  // Curly quotes set off a name; a "sha subject" value already reads as one unit and drops them.
  return rest.replace(/^'(.*)'$/, (_, value: string) => (/\s/.test(value) ? value : `“${value}”`));
}

/**
 * The backend's note after a quoted value ("(with the commits already rebased)"), without its parentheses, or ''.
 * It goes to the pane title's tooltip: in the header it pushed the commit subject out of view. Only a parenthetical
 * right after the closing quote is a note: a subject's own "(#24)" stays in the value.
 */
export function sideNote(label: string): string {
  return SIDE_NOTE.exec(sideRest(label))?.[1] ?? '';
}

const SIDE_NOTE = /(?<=')\s+\(([^()]+)\)$/;
const sideRest = (label: string) => label.replace(/^(?:Current branch|Current|Incoming|Upstream|Your commit)(?=\s|$)\s*/i, '').trim();

/** A side detail split into its leading commit id (set as code) and the rest, or no id. */
export function splitSideSha(detail: string): { sha: string | null; rest: string } {
  // A digit is required, as in the dialogs' SHA rule, so a word like "defaced" stays text.
  const m = /^((?=[0-9a-f]*\d)[0-9a-f]{7,40})(?=\s|$)(.*)$/.exec(detail);
  return m ? { sha: m[1], rest: m[2] } : { sha: null, rest: detail };
}

/** One-line key to the markers of a conflicted file, in the names the rest of the resolver uses. */
export function editLegend(roles: SideRoles): string {
  return `<<<<<<< to ======= is ${roles.current}, ======= to >>>>>>> is ${roles.incoming}. Delete the marker lines.`;
}

export type MarkerLineKind = 'marker' | 'current' | 'incoming' | 'base' | null;

/** Role of every line of `text` (LF-separated) relative to the conflict markers it contains. */
export function markerLineKinds(text: string): MarkerLineKind[] {
  return markerKindsOfLines(text.split('\n'));
}

/** `markerLineKinds` over lines already split (an editor document iterates them without building one string). */
export function markerKindsOfLines(lines: Iterable<string>): MarkerLineKind[] {
  let zone: 'current' | 'base' | 'incoming' | null = null;
  return Array.from(lines, (line): MarkerLineKind => {
    if (/^<{7}(?: |\r?$)/.test(line)) { zone = 'current'; return 'marker'; }
    if (zone === 'current' && /^\|{7}(?: |\r?$)/.test(line)) { zone = 'base'; return 'marker'; }
    if (zone && zone !== 'incoming' && /^={7}\r?$/.test(line)) { zone = 'incoming'; return 'marker'; }
    if (zone === 'incoming' && /^>{7}(?: |\r?$)/.test(line)) { zone = null; return 'marker'; }
    return zone;
  });
}

/**
 * The editor holds LF text; the file keeps the line ending it came with, so editing a CRLF file
 * never rewrites every line. A file that mixes both is written back with its dominant one.
 */
export function editorTextCodec(initial: string): { toEditor: (text: string) => string; fromEditor: (text: string) => string } {
  const eol = detectEol(initial, 'lf');
  return { toEditor: toEditorText, fromEditor: (text) => applyEol(text, eol) };
}
