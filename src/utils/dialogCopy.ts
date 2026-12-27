// Wording shared by confirmation and prompt dialogs, so the same target reads the same way everywhere.

import type { CommitType } from '../types';

export function plural(n: number, singular: string, pluralForm = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralForm}`;
}

/** First line of a commit message, shortened for a one-line label. */
export function commitSubject(message: string, max = 72): string {
  const line = message.split('\n', 1)[0].trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

const COMMIT_TYPES = new Set(['feat', 'fix', 'chore', 'docs', 'refactor', 'test', 'style', 'perf', 'ci', 'build', 'revert']);

/**
 * A conventional subject split into its parts (`fix(api)!: retry` -> type fix, scope api, breaking, text retry);
 * `prefix` is the part before the colon. An unknown type leaves the subject whole.
 */
export function conventionalSubject(subject: string): { type: CommitType; scope: string; text: string; breaking: boolean; prefix: string } {
  // The breaking-change "!" is captured so a row still says what the subject says.
  const m = /^((\w+)(?:\(([^)]*)\))?(!)?):\s*(.*)$/.exec(subject);
  const type = m && COMMIT_TYPES.has(m[2].toLowerCase()) ? (m[2].toLowerCase() as CommitType) : null;
  return type && m
    ? { type, scope: m[3] ?? '', text: m[5], breaking: !!m[4], prefix: m[1] }
    : { type: null, scope: '', text: subject, breaking: false, prefix: '' };
}

/** `abc1234 Fix the build`: a commit identified by its short SHA and subject. */
export function commitLabel(sha: string, message?: string): string {
  const subject = message ? commitSubject(message) : '';
  return subject ? `${sha.slice(0, 7)} ${subject}` : sha.slice(0, 7);
}

/**
 * The one confirm pattern. Title: a question naming the object. Body, in this order: what happens,
 * what is lost, whether it can be undone. Buttons: Cancel, then a verb-first primary, styled as danger
 * when something is lost or history is rewritten.
 */
export interface ConfirmCopy {
  title: string;
  message: string;
  detail?: string;
  /** Label of the `detail` block. */
  detailLabel?: string;
  /** Emphasised risk sentence, after the detail. */
  warning?: string;
  /** Secondary last line (the Undo note). */
  note?: string;
  confirmLabel: string;
  dangerConfirm?: boolean;
  /** A risk worth reading but nothing lost: amber icon, normal primary, Cancel focused. */
  warn?: boolean;
}

/** A branch, tag or stash name inside a sentence: always curly-quoted, never bare or straight-quoted. */
export function refLabel(name: string): string {
  return `“${name}”`;
}

/**
 * Joins the parts of a confirm body: what happens on the first line, then what is lost and whether Undo helps
 * as one quieter paragraph (ConfirmDialog styles every line after the first as secondary).
 */
export function confirmBody(parts: { happens: string; lost?: string | null; undo: string }): string {
  return [parts.happens, [parts.lost, parts.undo].filter(Boolean).join(' ')].filter(Boolean).join('\n');
}

// dangerConfirm only when something is lost that Undo cannot bring back: red would otherwise stop meaning data loss.
export const NOT_UNDOABLE ='This cannot be undone.';

export function dropCommitsPrompt(shas: string[], messages: string[] = []): ConfirmCopy {
  const one = shas.length === 1;
  return {
    title: one ? 'Drop this commit?' : `Drop these ${shas.length} commits?`,
    message: confirmBody({
      happens: `${one ? 'The commit is' : 'The commits are'} removed from the branch history.`,
      lost: `${one ? 'Its changes are' : 'Their changes are'} no longer on the branch.`,
      undo: `Undo can bring ${one ? 'it' : 'them'} back.`,
    }),
    detail: shas.map((s, i) => commitLabel(s, messages[i])).join('\n'),
    confirmLabel: one ? 'Drop commit' : `Drop ${shas.length} commits`,
  };
}

/** `upstream`: the branch it tracks, named in the body; without one the body says nothing about a remote branch. */
export function deleteBranchPrompt(name: string, force: boolean, upstream?: string | null): ConfirmCopy {
  return {
    title: `Delete branch ${refLabel(name)}?`,
    message: confirmBody({
      happens: upstream ? `The local branch is deleted. Its remote branch ${refLabel(upstream)} is kept.` : 'The local branch is deleted.',
      lost: force ? 'Commits that are only on this branch are no longer reachable.' : 'Nothing is lost: its commits are already merged elsewhere.',
      undo: 'Undo can bring the branch back.',
    }),
    confirmLabel: force ? 'Force delete branch' : 'Delete branch',
    dangerConfirm: force,
  };
}

export function removeRemotePrompt(remote: string, branchCount: number): ConfirmCopy {
  return {
    title: `Remove remote ${refLabel(remote)}?`,
    message: confirmBody({
      happens: `The remote is removed from this repository, with its ${plural(branchCount, 'remote branch', 'remote branches')}.`,
      lost: 'Local branches that tracked it lose their upstream. Nothing is deleted on the server.',
      undo: 'Undo can add the remote back.',
    }),
    confirmLabel: 'Remove remote',
    // Undo adds the remote back: stated because confirmDestructive defaults to danger.
    dangerConfirm: false,
  };
}

export function deleteRemoteBranchPrompt(branch: string, remote: string): ConfirmCopy {
  return {
    title: `Delete branch ${refLabel(branch)} on ${remote}?`,
    message: confirmBody({
      happens: `The branch is deleted on ${remote}.`,
      lost: 'It disappears for everyone who uses that remote.',
      undo: 'Gitsu cannot undo this; push the branch again to recreate it.',
    }),
    confirmLabel: 'Delete remote branch',
    dangerConfirm: true,
  };
}

export function deleteRemoteTagPrompt(tag: string, remotes: string[]): ConfirmCopy {
  return {
    title: `Delete tag ${refLabel(tag)} on ${remotes.join(', ')}?`,
    message: confirmBody({
      happens: `The tag is deleted on ${remotes.length === 1 ? 'that remote' : 'those remotes'}. The local tag is kept.`,
      lost: `It disappears for everyone who uses ${remotes.length === 1 ? 'that remote' : 'those remotes'}.`,
      undo: 'Gitsu cannot undo this; push the tag again to recreate it.',
    }),
    confirmLabel: 'Delete remote tag',
    dangerConfirm: true,
  };
}

export type ResetMode = 'soft' | 'mixed' | 'hard';

export function resetPrompt(mode: ResetMode, sha: string, message?: string): ConfirmCopy {
  const body = {
    soft: { lost: 'Nothing is lost: the changes after it stay staged.', undo: 'Undo can move the branch back.' },
    mixed: { lost: 'Nothing is lost: the changes after it stay in the working tree, unstaged.', undo: 'Undo can move the branch back.' },
    hard: {
      lost: 'Uncommitted changes are discarded, and the commits after it leave the branch.',
      undo: 'Undo can move the branch back, but it cannot restore uncommitted changes.',
    },
  }[mode];
  const name = `${mode[0].toUpperCase()}${mode.slice(1)} reset`;
  return {
    title: `${name} to ${sha.slice(0, 7)}?`,
    message: confirmBody({ happens: 'The current branch is moved to this commit.', ...body }),
    detail: commitLabel(sha, message),
    confirmLabel: name,
    dangerConfirm: mode === 'hard',
  };
}

export function revertCommitsPrompt(shas: string[], messages: string[] = []): ConfirmCopy {
  const one = shas.length === 1;
  return {
    title: one ? 'Revert this commit?' : `Revert these ${shas.length} commits?`,
    message: confirmBody({
      happens: one
        ? 'A new commit is created that undoes the changes of this commit.'
        : 'One new commit per selected commit is created, newest first, each undoing the changes of its commit.',
      lost: one ? 'Nothing is lost: the original commit stays in the history.' : 'Nothing is lost: the original commits stay in the history.',
      undo: one ? 'Undo can remove the new commit.' : 'Undo can remove the new commits.',
    }),
    detail: shas.map((s, i) => commitLabel(s, messages[i])).join('\n'),
    confirmLabel: one ? 'Revert commit' : `Revert ${shas.length} commits`,
  };
}

export interface ConflictHint { note: string | null; files: string[] }

/** Files of a conflict prediction, for the monospace detail box of the merge and rebase confirms. */
export function conflictFilesDetail(files: string[], max = 8): string | undefined {
  if (!files.length) return undefined;
  const shown = files.slice(0, max);
  return [...shown, ...(files.length > max ? [`and ${files.length - max} more`] : [])].join('\n');
}

export function mergePrompt(from: string, into: string, conflict: ConflictHint): ConfirmCopy {
  const files = conflict.files.length;
  return {
    title: `Merge ${refLabel(from)} into ${refLabel(into)}?`,
    message: confirmBody({
      // With files, the prediction is the label of the file list; a note without files ("No conflicts expected.") stays here.
      happens: [`The commits of ${refLabel(from)} are brought into ${refLabel(into)} with a merge commit, or by moving the branch forward when possible.`, files ? null : conflict.note].filter(Boolean).join(' '),
      lost: 'Nothing is lost.',
      undo: `Undo can move ${refLabel(into)} back.`,
    }),
    detail: conflictFilesDetail(conflict.files),
    detailLabel: files ? `Likely conflicts in ${plural(files, 'file')}` : undefined,
    confirmLabel: 'Merge',
  };
}

/**
 * `pushed`: whether some replayed commits are already on the upstream (`upstream` names it). False drops the
 * force-push warning; null (unknown) keeps the generic one.
 */
export function rebasePrompt(
  current: string, onto: string, replayed: string, conflict: ConflictHint, one = false,
  pushed: boolean | null = null, upstream?: string,
): ConfirmCopy {
  const files = conflict.files.length;
  return {
    title: `Rebase ${refLabel(current)} onto ${refLabel(onto)}?`,
    // Undo reads the HEAD reflog: it only works while the rebase is the last operation, and it refuses to drop pushed commits.
    message: confirmBody({
      happens: `${replayed} of ${refLabel(current)} ${one ? 'is' : 'are'} replayed on top of ${refLabel(onto)} and ${one ? 'gets a new SHA' : 'get new SHAs'}.${files || !conflict.note ? '' : ` ${conflict.note}`}`,
      lost: 'Nothing is lost.',
      undo: 'Undo can restore the old commits while the rebase is your last action and they are not pushed.',
    }),
    detail: conflictFilesDetail(conflict.files),
    detailLabel: files ? `Likely conflicts in ${plural(files, 'file')}` : undefined,
    warning: pushed === false ? undefined
      : pushed && upstream ? `Some of these commits are already on ${upstream}: you will have to force push afterwards.`
      : 'A branch that was already pushed needs a force push afterwards.',
    confirmLabel: 'Rebase',
    // Nothing is lost, so no danger; the force-push risk is worth a pause only when pushed commits may be replayed.
    warn: pushed !== false,
  };
}

/** Confirm for writing files back from a commit. The undo journal does not record restores, so the note says so. */
export function restoreFilesPrompt(what: string, revLabel: string, count: number): ConfirmCopy {
  const one = count === 1;
  return {
    title: `Restore ${what}?`,
    message: confirmBody({
      happens: `The working tree and the index get ${one ? 'the file' : 'the files'} as in ${revLabel}.${one ? '' : ' A file absent there is deleted.'}`,
      lost: one ? 'It has no uncommitted changes, so no work is lost.' : 'None of them has uncommitted changes, so no work is lost.',
      undo: 'Undo does not cover this.',
    }),
    confirmLabel: 'Restore',
    // No uncommitted work is overwritten: stated because confirmDestructive defaults to danger.
    dangerConfirm: false,
  };
}

/**
 * The backend's undo description as a plain sentence ("Undo the reset: move “main” back to abc" -> "Move “main” back
 * to abc."). The operation is already the dialog title, so the "Undo commit <label> ·" and "Undo the …:" prefixes go
 * too, and straight quotes (older backends, still in the journal) become curly ones.
 */
export function undoSentence(description: string): string | null {
  const text = description
    .replace(/^Undo (?:'[^']*'|“[^”]*”|commit [\s\S]*?|the [^:·]*?)(?::| ·)\s*(?=move\b)/, '')
    .replace(/^Undo '[^']*':\s*/, '')
    .replace(/'([^']+)'/g, '“$1”')
    .trim();
  if (!text) return null;
  const sentence = `${text[0].toUpperCase()}${text.slice(1)}`;
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

/** Name of a stash as people wrote it: its message without Git's "On <branch>:" prefix, else its reference. */
export function stashName(stash: { index: number; message: string }): string {
  const text = stash.message.replace(/^(WIP on|On) [^:]+: /, '').trim();
  return text || `stash@{${stash.index}}`;
}

export function dropStashPrompt(stash: { index: number; message: string }): ConfirmCopy {
  return {
    title: `Drop stash ${refLabel(stashName(stash))}?`,
    message: confirmBody({
      happens: `stash@{${stash.index}} is deleted.`,
      lost: 'The changes it holds are lost.',
      undo: NOT_UNDOABLE,
    }),
    confirmLabel: 'Drop stash',
    dangerConfirm: true,
  };
}

export function deleteTagPrompt(name: string): ConfirmCopy {
  return {
    title: `Delete tag ${refLabel(name)}?`,
    message: confirmBody({
      happens: 'The local tag is deleted. Copies already pushed to a remote are not affected.',
      lost: 'The commit it points to is not touched.',
      undo: 'Gitsu cannot undo this; create the tag again on the same commit to restore it.',
    }),
    confirmLabel: 'Delete tag',
    dangerConfirm: true,
  };
}

/** Primary button of the SSH host / TLS certificate prompts: short, the host is named in the text above. */
export function trustLabel(kind: 'host' | 'certificate'): string {
  return kind === 'host' ? 'Trust host' : 'Trust certificate';
}

/** What "Forget saved credentials" removes, for its confirmation and its disabled reason. */
export function savedCredentialsSummary(hosts: number, accounts: number): string {
  const parts = [];
  if (hosts) parts.push(`the saved logins of ${plural(hosts, 'host')} in the Git credential helper`);
  if (accounts) parts.push(`${plural(accounts, 'connected account token', 'connected account tokens')} in the OS keychain`);
  return parts.join(' and ');
}

export function forgetCredentialsPrompt(hosts: number, accounts: number) {
  // The backend counts accounts without naming their providers: name none rather than all three when one is connected.
  const accountsSentence = accounts === 1
    ? 'The connected account is disconnected, and the self-hosted servers added for it are removed from the list. '
    : accounts > 1 ? 'The connected accounts are disconnected, and the self-hosted servers added for them are removed from the list. ' : '';
  return {
    title: 'Forget saved credentials?',
    // The consequence leads; the scope follows as one quieter paragraph ("forget" already implies being asked again).
    message: `Gitsu removes ${savedCredentialsSummary(hosts, accounts)}. Git on the command line and Git Credential Manager forget those logins too.\n${accountsSentence}Only logins Gitsu recorded when it saved them are removed. AI provider keys and SSH keys are kept.`,
    confirmLabel: 'Forget credentials',
  };
}

/** Toast after forgetting: what was removed, and what failed. */
export function forgetCredentialsResult(r: { hosts: string[]; accounts: number; errors: string[] }): { title: string; detail?: string } {
  const done = savedCredentialsSummary(r.hosts.length, r.accounts);
  if (r.errors.length) return { title: 'Some credentials could not be forgotten', detail: [done ? `Removed ${done}.` : '', ...r.errors].filter(Boolean).join('\n') };
  return { title: done ? 'Saved credentials forgotten' : 'No saved credentials', detail: r.hosts.length ? r.hosts.join(', ') : undefined };
}

/**
 * Aborting a merge, rebase, cherry-pick, revert or patch application: one wording for the banner and
 * the resolver. `operation` is the lower-case noun ("merge"); `branch` is where the operation runs.
 */
export function abortCopy(operation: string, branch?: string | null): ConfirmCopy {
  // A rebase runs on a detached HEAD, so the repository's current label is never the rebased branch.
  const where = branch && branch !== 'HEAD' && operation !== 'rebase' ? refLabel(branch) : 'the branch';
  if (operation === 'patch application') {
    return {
      title: 'Abort applying the patches?',
      message: `Your conflict resolutions are discarded and ${where} goes back to how it was before the patches were applied.`,
      confirmLabel: 'Abort patch application',
      dangerConfirm: true,
    };
  }
  return {
    title: `Abort the ${operation}?`,
    message: `Your conflict resolutions are discarded and ${where} goes back to how it was before the ${operation}.`,
    confirmLabel: `Abort ${operation}`,
    dangerConfirm: true,
  };
}
