export interface CommitReasonInput {
  hasRepo: boolean;
  /** The repository could not be read (its history failed to load). */
  unreadable?: boolean;
  busy: boolean;
  amend: boolean;
  subject: string;
  stagedCount: number;
  changesCount: number;
  /** A merge, cherry-pick or revert with every conflict resolved: an empty message commits with Git's own. */
  concluding?: boolean;
}

/** Why Commit is disabled, or null. A clean tree is reported before a missing message. */
export function commitDisabledReason(i: CommitReasonInput): string | null {
  if (!i.hasRepo) return 'No repository open';
  if (i.unreadable) return 'This repository cannot be read';
  if (i.busy) return 'Working…';
  if (!i.amend && !i.concluding && i.stagedCount === 0 && i.changesCount === 0) return 'Nothing to commit';
  if (!i.subject.trim() && !i.concluding) return i.amend ? 'Enter the amended commit message' : 'Enter a commit message';
  return null;
}

const CONCLUDING_OPERATIONS = ['merging', 'cherry-picking', 'reverting'];

export interface ConcludingInput {
  /** Label of the stopped operation (see `repoStateLabel`), null when none or unknown. */
  operation: string | null;
  amend: boolean;
  conflictedCount: number;
  stagedCount: number;
  changesCount: number;
}

/**
 * The operation can end with a commit whose message Git prepared. A merge may be empty; an empty
 * cherry-pick or revert is refused by the backend, so it keeps the "Nothing to commit" reason.
 */
export function isConcluding(i: ConcludingInput): boolean {
  if (i.amend || i.conflictedCount > 0 || !i.operation || !CONCLUDING_OPERATIONS.includes(i.operation)) return false;
  return i.operation === 'merging' || i.stagedCount > 0 || i.changesCount > 0;
}

/** Commit with Git's prepared message: only while concluding and with nothing typed. */
export function usesPreparedMessage(concluding: boolean, subject: string, body: string): boolean {
  return concluding && !subject.trim() && !body.trim();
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

export interface AiButtonInput {
  streaming: boolean;
  /** The current subject came from an AI suggestion that has not been retyped since. */
  fromAi: boolean;
}

/** "Regenerate" only makes sense once the message was generated; hand-typed text keeps "Suggest". */
export function aiButtonLabel(i: AiButtonInput & { subject: string }): string {
  if (i.streaming) return 'Generating…';
  return i.fromAi && i.subject.trim() ? '↻ Regenerate' : 'Suggest with AI';
}

/** Why the AI suggestion is unavailable on a clean tree, or null. Amending still has a diff to read. */
export function aiDisabledReason(i: { amend: boolean; stagedCount: number; changesCount: number }): string | null {
  return !i.amend && i.stagedCount === 0 && i.changesCount === 0 ? 'Nothing to summarise' : null;
}
