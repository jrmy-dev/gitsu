export interface CommitReasonInput {
  hasRepo: boolean;
  /** The repository could not be read (its history failed to load). */
  unreadable?: boolean;
  busy: boolean;
  amend: boolean;
  subject: string;
  stagedCount: number;
  changesCount: number;
}

/** Why Commit is disabled, or null. A clean tree is reported before a missing message. */
export function commitDisabledReason(i: CommitReasonInput): string | null {
  if (!i.hasRepo) return 'No repository open';
  if (i.unreadable) return 'This repository cannot be read';
  if (i.busy) return 'Working…';
  if (!i.amend && i.stagedCount === 0 && i.changesCount === 0) return 'Nothing to commit';
  if (!i.subject.trim()) return i.amend ? 'Enter the amended commit message' : 'Enter a commit message';
  return null;
}

export interface CommitLabelInput {
  amend: boolean;
  push: boolean;
  stagedCount: number;
  changesCount: number;
}

/** Short button label; the skip-hooks state lives on its own checkbox, not in the label. */
export function commitButtonLabel(i: CommitLabelInput): string {
  const suffix = i.push ? ' & push' : '';
  if (i.amend) return `Amend last commit${suffix}`;
  if (i.stagedCount === 0 && i.changesCount > 0) return `Stage all & commit (${i.changesCount})${suffix}`;
  if (i.stagedCount > 0) return `Commit ${i.stagedCount} file${i.stagedCount > 1 ? 's' : ''}${suffix}`;
  return `Commit${suffix}`;
}
