import { createSignal } from 'solid-js';

/**
 * Set by whoever hands the commit to the composer (the conflict resolver, the repository banner). A signal, not a
 * one-shot focus: the composer stays in its one-line conflicted state until the status refresh lands, so the subject
 * input may not exist yet when the request is made.
 */
export const [composerFocusRequested, setComposerFocusRequested] = createSignal(false);
export const requestComposerFocus = () => setComposerFocusRequested(true);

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
  /** Unresolved conflicted files: committing is refused until they are resolved. */
  conflictedCount?: number;
  /** A rebase that did not stop to edit a commit: the backend refuses commits until it continues. */
  rebasing?: boolean;
  /** Working tree status: until it is read (or when reading failed) an empty list proves nothing. */
  status?: 'loading' | 'error' | 'ready';
  /** Label of the stopped operation (see `repoStateLabel`): the backend refuses any commit during a bisect. */
  operation?: string | null;
}

/** Why Commit is disabled, or null. A clean tree is reported before a missing message. */
export function commitDisabledReason(i: CommitReasonInput): string | null {
  if (!i.hasRepo) return 'No repository open';
  if (i.unreadable) return 'This repository cannot be read';
  if (i.busy) return 'Working…';
  if ((i.conflictedCount ?? 0) > 0) return i.conflictedCount === 1 ? 'Resolve the conflicted file first' : `Resolve the ${i.conflictedCount} conflicted files first`;
  if (i.rebasing) return 'Continue the rebase from the banner';
  if (i.operation === 'bisecting') return 'Finish or abort the bisect first';
  if (!i.amend && !i.concluding && i.stagedCount === 0 && i.changesCount === 0) {
    // While the status loads, the staging panel says so once: the composer keeps Commit disabled without repeating it.
    if (i.status === 'loading') return null;
    return i.status === 'error' ? 'Working tree status unavailable' : 'Nothing to commit';
  }
  if (!i.subject.trim() && !i.concluding) return i.amend ? 'Enter the amended commit message' : 'Enter a commit message';
  return null;
}

const CONCLUDING_OPERATIONS = ['merging', 'cherry-picking', 'reverting'];

const OPERATION_NAMES: Record<string, string> = { merging: 'a merge', 'cherry-picking': 'a cherry-pick', reverting: 'a revert', bisecting: 'a bisect' };

/**
 * Why Amend is unavailable, or null. The backend refuses to amend during a merge, cherry-pick,
 * revert or bisect, refuses any commit during a rebase that did not stop to edit a commit, and
 * has nothing to amend on an unborn branch (`hasCommits` false; null while unknown does not block).
 */
export function amendBlockedReason(operation: string | null, rebasing: boolean, hasCommits: boolean | null = null): string | null {
  if (rebasing) return 'Continue the rebase from the banner';
  const name = operation ? OPERATION_NAMES[operation] : undefined;
  if (name) return `Cannot amend while ${name} is in progress`;
  return hasCommits === false ? 'No commit to amend yet' : null;
}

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

const CONCLUDING_NAMES: Record<string, string> = { merging: 'merge', 'cherry-picking': 'cherry-pick', reverting: 'revert' };

/** Name of the operation a commit concludes ("merge", "cherry-pick", "revert"), or null. */
export function concludingName(operation: string | null): string | null {
  return operation ? CONCLUDING_NAMES[operation] ?? null : null;
}

/**
 * The draft a concluding commit is built from: freeform, since neither a conventional prefix nor a gitmoji
 * belongs in Git's merge line.
 */
export function concludingDraft<T extends { template: string }>(d: T, concluding: boolean): T {
  return concluding ? { ...d, template: 'freeform' } : d;
}

/** Git's prepared message (MERGE_MSG) as a draft: the first line is the subject, the rest the description. */
export function preparedMessageDraft(message: string): { subject: string; body: string } {
  const [first, ...rest] = message.replace(/\r\n/g, '\n').trim().split('\n');
  return { subject: first.trim(), body: rest.join('\n').trim() };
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
  /** The operation this commit concludes ("merge", "cherry-pick", "revert"): it names the commit, not the file count. */
  concluding?: string | null;
}

/** Short button label; the skip-hooks state lives on its own checkbox, not in the label. */
export function commitButtonLabel(i: CommitLabelInput): string {
  const suffix = i.push ? ' and push' : '';
  if (i.amend) return `Amend last commit${suffix}`;
  if (i.concluding) return `Commit ${i.concluding}${suffix}`;
  if (i.stagedCount === 0 && i.changesCount > 0) return `Stage and commit ${i.changesCount} file${i.changesCount > 1 ? 's' : ''}${suffix}`;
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
  return i.fromAi && i.subject.trim() ? 'Regenerate' : 'Suggest with AI';
}

/** Why the AI suggestion is unavailable on a clean tree, or null. Amending still has a diff to read. */
export function aiDisabledReason(i: { amend: boolean; stagedCount: number; changesCount: number }): string | null {
  return !i.amend && i.stagedCount === 0 && i.changesCount === 0 ? 'Nothing to summarize' : null;
}

/** Plain sentence for a provider's HTTP failure; other errors keep their own text (the raw text stays in the tooltip). */
export function aiErrorSummary(raw: string, provider: string): string {
  // Backend shapes (ai/client.rs api_error): "… rejected the API key (401) …", "…: rate limited (429) …", "… API error 503",
  // plus "returned 429" / "status 503"; a bare number elsewhere in the text is not a status.
  const m = /\((401|403|429)\)|API error (5\d\d)\b|\b(?:returned|status|HTTP)\s*:?\s*(401|403|429|5\d\d)\b/i.exec(raw);
  const code = m?.[1] ?? m?.[2] ?? m?.[3];
  if (!code) return raw;
  if (code === '401' || code === '403') return `${provider} rejected the API key.`;
  if (code === '429') return `${provider} is rate limiting requests. Try again in a minute.`;
  return `${provider} is unavailable right now.`;
}
