// Parser for the unified-diff text produced by the backend (libgit2 `DiffFormat::Patch`
// with the +/-/space origin re-prefixed). Shared by commit diffs (cmd_get_diff) and
// working-tree diffs (cmd_get_workdir_diff), so line numbers are derived here from
// the @@ headers instead of trusting per-line DTOs.

export type DiffLineKind = 'add' | 'del' | 'ctx';

export interface DiffLine {
  kind:       DiffLineKind;
  content:    string;
  oldNo:      number | null;
  newNo:      number | null;
  /** Set when the line is followed by "\ No newline at end of file". */
  noNewline?: boolean;
}

export interface DiffHunk {
  header:   string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  /** Text after the closing @@ (usually the enclosing function signature). */
  section:  string;
  lines:    DiffLine[];
}

export type FileDiffStatus = 'added' | 'deleted' | 'modified' | 'renamed';

export interface FileDiff {
  oldPath:   string | null;
  newPath:   string | null;
  /** Path used to match status entries: new path, or old path for deletions. */
  path:      string;
  status:    FileDiffStatus;
  binary:    boolean;
  /** The backend cut this file's diff at its display limit: later lines are missing. */
  truncated?: boolean;
  hunks:     DiffHunk[];
  additions: number;
  deletions: number;
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

function stripCR(s: string): string {
  return s.endsWith('\r') ? s.slice(0, -1) : s;
}

const C_ESCAPES: Record<string, number> = {
  a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92,
};

/**
 * Decodes a git C-quoted path ("caf\303\251.txt"): octal escapes are UTF-8 bytes, so
 * non-ASCII names must be rebuilt byte by byte, not char by char.
 */
export function unquoteGitPath(p: string): string {
  if (p.length < 2 || !p.startsWith('"') || !p.endsWith('"')) return p;
  const inner = p.slice(1, -1);
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\' || i + 1 >= inner.length) {
      const cp = inner.codePointAt(i)!;
      const s = String.fromCodePoint(cp);
      bytes.push(...encoder.encode(s));
      i += s.length - 1;
      continue;
    }
    const next = inner[i + 1];
    const oct = /^[0-7]{3}/.exec(inner.slice(i + 1, i + 4));
    if (oct) {
      bytes.push(parseInt(oct[0], 8) & 0xff);
      i += 3;
    } else if (next in C_ESCAPES) {
      bytes.push(C_ESCAPES[next]);
      i += 1;
    } else {
      bytes.push(92);
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

const unquote = unquoteGitPath;

/** Marker the backend writes when it cuts a diff ("\ Diff truncated: ..."). */
const TRUNCATED_RE = /^\\ Diff truncated/;

function stripPrefix(p: string): string | null {
  const raw = unquote(p.replace(/\t.*$/, ''));
  if (raw === '/dev/null') return null;
  return raw.startsWith('a/') || raw.startsWith('b/') ? raw.slice(2) : raw;
}

/** "diff --git a/x b/y" — ambiguous with spaces; assume a/ and b/ halves are equal length when possible. */
function pathsFromGitHeader(line: string): [string | null, string | null] {
  const rest = line.slice('diff --git '.length);
  const quoted = rest.match(/^("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/);
  if (quoted) return [stripPrefix(quoted[1]), stripPrefix(quoted[2])];
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half) && rest[half] === ' ') {
    return [stripPrefix(rest.slice(0, half)), stripPrefix(rest.slice(half + 1))];
  }
  const idx = rest.indexOf(' b/');
  if (idx > 0) return [stripPrefix(rest.slice(0, idx)), stripPrefix(rest.slice(idx + 1))];
  return [null, null];
}

export function parseUnifiedDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  if (!text) return files;

  const rows = text.split('\n');
  let file: FileDiff | null = null;
  let hunk: DiffHunk | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  let oldNo = 0;
  let newNo = 0;

  /** The cut ends the hunk; the whole-output cut is preceded by an extra empty row. */
  const markTruncated = (prevRow: string | undefined) => {
    if (!file) return;
    file.truncated = true;
    const last = hunk?.lines[hunk.lines.length - 1];
    if (hunk && last && prevRow !== undefined && stripCR(prevRow) === '' && last.kind === 'ctx' && last.content === '') {
      hunk.lines.pop();
    }
    hunk = null;
    oldLeft = newLeft = 0;
  };

  const finishFile = () => {
    if (!file) return;
    file.path = file.newPath ?? file.oldPath ?? '';
    if (file.status === 'modified' && file.oldPath && file.newPath && file.oldPath !== file.newPath) {
      file.status = 'renamed';
    }
    files.push(file);
  };

  for (let i = 0; i < rows.length; i++) {
    const row = stripCR(rows[i]);
    const inHunkBody = hunk !== null && (oldLeft > 0 || newLeft > 0);

    if (inHunkBody) {
      const c = row[0];
      if (c === '+' || c === '-' || c === ' ' || row === '') {
        const content = row.slice(1);
        if (c === '+') {
          hunk!.lines.push({ kind: 'add', content, oldNo: null, newNo: newNo++ });
          newLeft--; file!.additions++;
        } else if (c === '-') {
          hunk!.lines.push({ kind: 'del', content, oldNo: oldNo++, newNo: null });
          oldLeft--; file!.deletions++;
        } else {
          hunk!.lines.push({ kind: 'ctx', content, oldNo: oldNo++, newNo: newNo++ });
          oldLeft--; newLeft--;
        }
        continue;
      }
      if (c === '\\') {
        if (TRUNCATED_RE.test(row)) {
          markTruncated(rows[i - 1]);
          continue;
        }
        const last = hunk!.lines[hunk!.lines.length - 1];
        if (last) last.noNewline = true;
        continue;
      }
      // Anything else means the counts lied; fall through to header parsing.
    }

    if (row.startsWith('diff --git ')) {
      finishFile();
      const [a, b] = pathsFromGitHeader(row);
      file = { oldPath: a, newPath: b, path: '', status: 'modified', binary: false, hunks: [], additions: 0, deletions: 0 };
      hunk = null; oldLeft = newLeft = 0;
      continue;
    }

    if (row.startsWith('\\')) {
      if (TRUNCATED_RE.test(row)) { markTruncated(rows[i - 1]); continue; }
      const last = hunk?.lines[hunk.lines.length - 1];
      if (last) last.noNewline = true;
      continue;
    }

    const m = HUNK_RE.exec(row);
    if (m) {
      if (!file) {
        file = { oldPath: null, newPath: null, path: '', status: 'modified', binary: false, hunks: [], additions: 0, deletions: 0 };
      }
      const oldStart = parseInt(m[1], 10);
      const oldCount = m[2] === undefined ? 1 : parseInt(m[2], 10);
      const newStart = parseInt(m[3], 10);
      const newCount = m[4] === undefined ? 1 : parseInt(m[4], 10);
      hunk = { header: row, oldStart, oldCount, newStart, newCount, section: m[5] ?? '', lines: [] };
      file.hunks.push(hunk);
      oldLeft = oldCount; newLeft = newCount;
      oldNo = oldStart; newNo = newStart;
      continue;
    }

    if (!file) continue;

    if (row.startsWith('--- ')) { file.oldPath = stripPrefix(row.slice(4)); continue; }
    if (row.startsWith('+++ ')) { file.newPath = stripPrefix(row.slice(4)); continue; }
    if (row.startsWith('new file mode')) { file.status = 'added'; file.oldPath = null; continue; }
    if (row.startsWith('deleted file mode')) { file.status = 'deleted'; file.newPath = null; continue; }
    if (row.startsWith('rename from ')) { file.oldPath = unquote(row.slice(12)); file.status = 'renamed'; continue; }
    if (row.startsWith('rename to ')) { file.newPath = unquote(row.slice(10)); file.status = 'renamed'; continue; }
    if (row.startsWith('Binary files ') || row.startsWith('GIT binary patch')) { file.binary = true; continue; }
  }
  finishFile();

  for (const f of files) {
    if (f.status === 'modified' && f.oldPath === null && f.newPath !== null) f.status = 'added';
    if (f.status === 'modified' && f.newPath === null && f.oldPath !== null) { f.status = 'deleted'; f.path = f.oldPath; }
  }
  return files;
}

export function diffLineCount(file: FileDiff): number {
  let n = 0;
  for (const h of file.hunks) n += h.lines.length;
  return n;
}

interface HunkDTOLike {
  header: string;
  lines: { content: string; kind: 'add' | 'del' | null }[];
  binary?: boolean;
  truncated?: boolean;
}

/** Binary / truncated flags carried by cmd_get_commit_hunks output. */
export function hunkFlags(dtos: HunkDTOLike[]): { binary: boolean; truncated: boolean } {
  return { binary: dtos.some(d => d.binary), truncated: dtos.some(d => d.truncated) };
}

/**
 * Converts cmd_get_commit_hunks output (HunkJson) into DiffHunks with line numbers
 * derived from each @@ header. Line content arrives with its trailing newline.
 * Binary placeholders (no header, no lines) are dropped: see hunkFlags.
 */
export function fromHunkDTOs(dtos: HunkDTOLike[]): DiffHunk[] {
  return dtos.filter(dto => !dto.binary).map(dto => {
    const m = HUNK_RE.exec(stripCR(dto.header.trim()));
    const oldStart = m ? parseInt(m[1], 10) : 0;
    const oldCount = m ? (m[2] === undefined ? 1 : parseInt(m[2], 10)) : 0;
    const newStart = m ? parseInt(m[3], 10) : 0;
    const newCount = m ? (m[4] === undefined ? 1 : parseInt(m[4], 10)) : 0;
    let oldNo = oldStart;
    let newNo = newStart;
    const lines: DiffLine[] = dto.lines.map(l => {
      const content = stripCR(l.content.endsWith('\n') ? l.content.slice(0, -1) : l.content);
      if (l.kind === 'add') return { kind: 'add', content, oldNo: null, newNo: newNo++ };
      if (l.kind === 'del') return { kind: 'del', content, oldNo: oldNo++, newNo: null };
      return { kind: 'ctx', content, oldNo: oldNo++, newNo: newNo++ };
    });
    return { header: dto.header, oldStart, oldCount, newStart, newCount, section: m?.[5] ?? '', lines };
  });
}

/** Totals for a list of hunks. */
export function countChanges(hunks: DiffHunk[]): { additions: number; deletions: number } {
  let additions = 0, deletions = 0;
  for (const h of hunks) for (const l of h.lines) {
    if (l.kind === 'add') additions++;
    else if (l.kind === 'del') deletions++;
  }
  return { additions, deletions };
}

// ── Split view ───────────────────────────────────────────────────────────────

export interface SplitRow {
  left:  DiffLine | null;
  right: DiffLine | null;
}

/** Pairs each run of deletions with the following run of additions, GitKraken-style. */
export function toSplitRows(lines: DiffLine[]): SplitRow[] {
  const out: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.kind === 'ctx') { out.push({ left: l, right: l }); i++; continue; }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].kind === 'del') dels.push(lines[i++]);
    while (i < lines.length && lines[i].kind === 'add') adds.push(lines[i++]);
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) out.push({ left: dels[k] ?? null, right: adds[k] ?? null });
  }
  return out;
}

// ── Line staging ─────────────────────────────────────────────────────────────

/** Collapses new-file line numbers into inclusive [start, end] ranges for cmd_stage_lines. */
export function toLineRanges(lineNumbers: Iterable<number>): [number, number][] {
  const sorted = [...new Set(lineNumbers)].sort((a, b) => a - b);
  const ranges: [number, number][] = [];
  for (const n of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else ranges.push([n, n]);
  }
  return ranges;
}

export function splitPath(path: string): { dir: string; name: string } {
  const idx = path.lastIndexOf('/');
  return idx < 0 ? { dir: '', name: path } : { dir: path.slice(0, idx + 1), name: path.slice(idx + 1) };
}

// ── Line staging plan ────────────────────────────────────────────────────────

/** Identity of a selectable line: "+<new line>" for additions, "-<old line>" for deletions. */
export function lineKey(l: DiffLine): string | null {
  if (l.kind === 'add' && l.newNo != null) return `+${l.newNo}`;
  if (l.kind === 'del' && l.oldNo != null) return `-${l.oldNo}`;
  return null;
}

/**
 * Arguments of cmd_stage_lines: added lines by their new (workdir) number, removed lines
 * by their old (index) number, as separate unambiguous range lists.
 */
export function planLineStaging(selected: Set<string>): { addedRanges: [number, number][]; removedRanges: [number, number][] } {
  const nums = (sign: '+' | '-') => [...selected]
    .filter(k => k.startsWith(sign))
    .map(k => parseInt(k.slice(1), 10))
    .filter(n => !Number.isNaN(n));
  return { addedRanges: toLineRanges(nums('+')), removedRanges: toLineRanges(nums('-')) };
}
