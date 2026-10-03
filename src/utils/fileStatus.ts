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
