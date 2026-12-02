// Review-comment code suggestions: a ```suggestion fence replaces the commented lines.
// GitHub: the comment covers [start_line, line]. GitLab: "```suggestion:-3+1" widens the range
// by 3 lines above and 1 below the commented line.

export interface Suggestion {
  /** Replacement lines (empty array deletes the commented lines). */
  lines: string[];
  /** Extra lines above / below the commented line (GitLab syntax). */
  before: number;
  after: number;
}

export type BodyPart = { kind: 'text'; text: string } | { kind: 'suggestion'; suggestion: Suggestion };

const OPEN = /^ {0,3}(`{3,})\s*suggestion(?::-(\d+)\+(\d+))?\s*$/;
const CLOSE = /^ {0,3}(`{3,})\s*$/;

/** Splits a comment into Markdown text and suggestion blocks, in order. */
export function splitSuggestions(body: string): BodyPart[] {
  const rows = body.split(/\r?\n/);
  const parts: BodyPart[] = [];
  let text: string[] = [];
  const flush = () => {
    const t = text.join('\n');
    if (t.trim()) parts.push({ kind: 'text', text: t });
    text = [];
  };
  for (let i = 0; i < rows.length; i++) {
    const open = OPEN.exec(rows[i]);
    if (!open) { text.push(rows[i]); continue; }
    let end = -1;
    for (let j = i + 1; j < rows.length; j++) {
      const close = CLOSE.exec(rows[j]);
      if (close && close[1].length >= open[1].length) { end = j; break; }
    }
    if (end < 0) { text.push(rows[i]); continue; }
    flush();
    parts.push({
      kind: 'suggestion',
      suggestion: { lines: rows.slice(i + 1, end), before: Number(open[2] ?? 0), after: Number(open[3] ?? 0) },
    });
    i = end;
  }
  flush();
  return parts;
}

export function hasSuggestion(body: string): boolean {
  return splitSuggestions(body).some(p => p.kind === 'suggestion');
}

export interface LineRange { start: number; end: number }

/** 1-based inclusive lines of the new file a suggestion replaces; null when the thread has no usable position. */
export function suggestionRange(
  provider: 'github' | 'gitlab' | 'bitbucket',
  thread: { line: number | null; start_line?: number | null; old_side?: boolean },
  s: Suggestion,
): LineRange | null {
  if (provider === 'bitbucket' || thread.old_side || !thread.line || thread.line < 1) return null;
  if (provider === 'github') {
    const start = thread.start_line && thread.start_line >= 1 && thread.start_line <= thread.line ? thread.start_line : thread.line;
    return { start, end: thread.line };
  }
  const start = thread.line - s.before;
  return start < 1 ? null : { start, end: thread.line + s.after };
}

const splitLines = (text: string) => text.split(/\r?\n/);

/** The file's lines inside `range`, or null when it is out of bounds. */
export function linesIn(text: string, range: LineRange): string[] | null {
  const rows = splitLines(text);
  // A trailing newline yields a last empty row that is not a line.
  const count = rows.length > 0 && rows[rows.length - 1] === '' ? rows.length - 1 : rows.length;
  return range.end > count ? null : rows.slice(range.start - 1, range.end);
}

/** `text` with the lines of `range` replaced, keeping the file's line ending style. */
export function applySuggestionText(text: string, range: LineRange, lines: string[]): string | null {
  if (linesIn(text, range) === null) return null;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const rows = splitLines(text);
  rows.splice(range.start - 1, range.end - range.start + 1, ...lines);
  return rows.join(eol);
}

export interface SuggestionContext {
  provider: 'github' | 'gitlab' | 'bitbucket';
  outdated: boolean;
  path: string | null;
  range: LineRange | null;
  /** Local branch the pull request is checked out as, and the one currently checked out. */
  prBranch: string;
  currentBranch: string | null;
}

/** Why a suggestion cannot be applied right now (null when it can, pending the content check). */
export function suggestionBlocker(c: SuggestionContext): string | null {
  if (c.provider === 'bitbucket') return 'Bitbucket does not support suggested changes';
  if (!c.path || !c.range) return 'This comment has no line position';
  if (c.outdated) return 'The code changed since this comment: it is outdated';
  if (c.currentBranch !== c.prBranch) return `Check out ${c.prBranch} to apply this suggestion`;
  return null;
}

/** Result of comparing the working tree with the pull request's own version of the lines. */
export function contentBlocker(working: string[] | null, pr: string[] | null): string | null {
  if (pr === null) return 'Fetch the pull request first (View changes in graph)';
  if (working === null) return 'The file is shorter than the commented lines';
  if (working.length !== pr.length || working.some((l, i) => l !== pr[i])) return 'These lines changed locally since the comment';
  return null;
}
