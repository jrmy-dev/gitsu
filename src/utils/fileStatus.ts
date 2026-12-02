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

/** The sentence ending a discard confirmation: what Undo can do, or that it cannot. */
export function discardUndoNote(uncovered: readonly string[], total = 1): string {
  if (uncovered.length === 0) return 'Undo can bring it back until you quit Gitsu.';
  if (total <= 1 || uncovered.length >= total) return `This cannot be undone (${uncovered.join(', ')}).`;
  return `Undo cannot bring back ${uncovered.join(', ')}; the other files can be restored until you quit Gitsu.`;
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
  if (status === 'Untracked') {
    return {
      title: `Delete ${name}?`,
      message: `${path} is not tracked by Git and is deleted from disk, not moved to the trash. ${undo}`,
      confirmLabel: 'Delete permanently',
    };
  }
  if (staged && statusCode(status) === 'A') {
    return {
      title: `Delete ${name}?`,
      message: `${path} is not in the last commit, so discarding it removes it from the index and deletes it from disk. ${undo}`,
      confirmLabel: 'Delete permanently',
    };
  }
  if (staged) {
    return {
      title: `Discard all changes to ${name}?`,
      message: `Staged and unstaged changes to ${path} will be lost; the file goes back to its last committed state. ${undo}`,
      confirmLabel: 'Discard',
    };
  }
  return {
    title: `Discard changes to ${name}?`,
    message: `Unstaged changes to ${path} will be lost. ${undo}`,
    confirmLabel: 'Discard',
  };
}
