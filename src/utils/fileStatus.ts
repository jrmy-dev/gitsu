import type { FileStatusKind } from '../types';

/** Backend FileStatus (externally tagged enum) plus the pseudo-states of the working tree. */
export type WorkdirStatus = FileStatusKind | 'Untracked' | 'Conflicted';

export type StatusCode = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U' | '!' | '?';

export function statusCode(status: WorkdirStatus | null | undefined): StatusCode {
  if (status && typeof status === 'object') {
    if ('Renamed' in status) return 'R';
    if ('Copied' in status) return 'C';
    return '?';
  }
  switch (status) {
    case 'Added':      return 'A';
    case 'Modified':   return 'M';
    case 'Deleted':    return 'D';
    case 'Typechange': return 'T';
    case 'Untracked':  return 'U';
    case 'Conflicted': return '!';
    default:           return '?';
  }
}

const TITLES: Record<StatusCode, string> = {
  A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', C: 'Copied',
  T: 'Type changed', U: 'Untracked', '!': 'Conflicted', '?': 'Unknown',
};

export function statusTitle(status: WorkdirStatus | null | undefined): string {
  const code = statusCode(status);
  if (status && typeof status === 'object' && 'Renamed' in status) return `Renamed from ${status.Renamed}`;
  return TITLES[code];
}

/** CSS-safe class suffix for a status code ('!' and '?' are not valid in class names). */
export function statusClass(status: WorkdirStatus | null | undefined): string {
  const code = statusCode(status);
  return code === '!' ? 'X' : code === '?' ? 'Q' : code;
}

/** "src/a (a folder)" -> path and reason, without nested parentheses. */
function splitUncovered(entry: string): { path: string; reason: string | null } {
  const m = /^(.*) \(([^()]*)\)$/.exec(entry);
  return m ? { path: m[1], reason: m[2].replace(/^not restorable:\s*/i, '') } : { path: entry, reason: null };
}

/** "src/a · a folder": the dialog puts each entry on its own line, so no typed bullet. */
function uncoveredLine(entry: string): string {
  const { path, reason } = splitUncovered(entry);
  return reason ? `${path} · ${reason}` : path;
}

/** A discard confirmation's ending in its dialog slots: a lead sentence, the paths it cannot restore (mono detail), the Undo note. */
export interface DiscardUndoParts { lead?: string; detail?: string; note?: string }

/** See `discardUndoNote` for the arguments. */
export function discardUndoParts(uncovered: readonly string[], total = 1, plural = total > 1, named = total <= 1): DiscardUndoParts {
  if (uncovered.length === 0) return { note: `Undo can bring ${plural ? 'them' : 'it'} back until you quit Gitsu.` };
  // One file whose message already names it: only the reason is new.
  if (named && uncovered.length === 1) {
    const { reason } = splitUncovered(uncovered[0]);
    return { lead: reason ? `This cannot be undone (${reason}).` : 'This cannot be undone.' };
  }
  const detail = uncovered.map(uncoveredLine).join('\n');
  if (total <= 1 || uncovered.length >= total) return { lead: 'This cannot be undone:', detail };
  return { lead: 'Cannot be restored by Undo:', detail, note: 'The other files can be restored until you quit Gitsu.' };
}

/**
 * The lines ending a discard confirmation: what Undo can do, or what it cannot bring back.
 * `plural` picks it / them; it defaults to `total > 1` but one file's "changes" also read as plural.
 * `named`: the message already names the file. Discard all counts files ("1 tracked file"), so it lists the path.
 */
export function discardUndoNote(uncovered: readonly string[], total = 1, plural = total > 1, named = total <= 1): string {
  const { lead, detail, note } = discardUndoParts(uncovered, total, plural, named);
  return [lead, detail, note].filter(Boolean).join('\n');
}

export interface DiscardPrompt {
  title: string;
  message: string;
  confirmLabel: string;
}

/**
 * Wording for discarding one working-tree entry. Discarding the staged side restores
 * HEAD, which for a file that HEAD doesn't have means deleting it — say so.
 */
export function discardPrompt(path: string, status: WorkdirStatus, staged: boolean, uncovered: readonly string[] = []): DiscardPrompt {
  const name = path.split('/').pop() || path;
  const undo = discardUndoNote(uncovered);
  const undoChanges = discardUndoNote(uncovered, 1, true);
  // "Permanently" only when Undo really cannot bring the file back.
  const deleteLabel = uncovered.length === 0 ? 'Delete file' : 'Delete permanently';
  if (status === 'Untracked') {
    return {
      title: `Delete ${name}?`,
      message: `${path} is not tracked by Git and is deleted from disk, not moved to the trash.\n${undo}`,
      confirmLabel: deleteLabel,
    };
  }
  if (staged && statusCode(status) === 'A') {
    return {
      title: `Delete ${name}?`,
      message: `${path} is not in the last commit, so discarding it removes it from the index and deletes it from disk.\n${undo}`,
      confirmLabel: deleteLabel,
    };
  }
  if (staged) {
    return {
      title: `Discard all changes to ${name}?`,
      message: `Staged and unstaged changes to ${path} are lost; the file goes back to its last committed state.\n${undoChanges}`,
      confirmLabel: 'Discard',
    };
  }
  return {
    title: `Discard changes to ${name}?`,
    message: `Unstaged changes to ${path} are lost.\n${undoChanges}`,
    confirmLabel: 'Discard',
  };
}
