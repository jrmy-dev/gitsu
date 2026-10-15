// Wording shared by confirmation and prompt dialogs, so the same target reads the same way everywhere.

export function plural(n: number, singular: string, pluralForm = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralForm}`;
}

/** First line of a commit message, shortened for a one-line label. */
export function commitSubject(message: string, max = 72): string {
  const line = message.split('\n', 1)[0].trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** `abc1234 Fix the build`: a commit identified by its short SHA and subject. */
export function commitLabel(sha: string, message?: string): string {
  const subject = message ? commitSubject(message) : '';
  return subject ? `${sha.slice(0, 7)} ${subject}` : sha.slice(0, 7);
}

export function dropCommitsPrompt(shas: string[], messages: string[] = []) {
  return {
    title: shas.length === 1 ? 'Drop this commit?' : `Drop these ${shas.length} commits?`,
    message: `${shas.length === 1 ? 'Its changes are' : 'Their changes are'} removed from the branch. Undo can restore ${shas.length === 1 ? 'it' : 'them'}.`,
    detail: shas.map((s, i) => commitLabel(s, messages[i])).join('\n'),
    confirmLabel: shas.length === 1 ? 'Drop commit' : `Drop ${shas.length} commits`,
  };
}

/** Lines of the undo confirmation: what is undone, Git's own wording when it adds something, where HEAD goes. */
export function undoDetail(operation: string, description: string, targetSha: string | null): string {
  const lines = [operation];
  if (description && description !== operation) lines.push(description);
  if (targetSha) lines.push(`Back to ${targetSha.slice(0, 7)}`);
  return lines.join('\n');
}

/** Name of a stash as people wrote it: its message without Git's "On <branch>:" prefix, else its reference. */
export function stashName(stash: { index: number; message: string }): string {
  const text = stash.message.replace(/^(WIP on|On) [^:]+: /, '').trim();
  return text || `stash@{${stash.index}}`;
}

export function dropStashPrompt(stash: { index: number; message: string }) {
  return {
    title: 'Drop this stash?',
    message: `“${stashName(stash)}” (stash@{${stash.index}}) is deleted with its changes. This cannot be undone.`,
    confirmLabel: 'Drop stash',
  };
}

export function deleteTagPrompt(name: string) {
  return {
    title: 'Delete this tag?',
    message: `The local tag “${name}” is deleted. Copies already pushed to a remote are not affected.`,
    confirmLabel: 'Delete tag',
  };
}

/** Primary button of the SSH host / TLS certificate prompts: short, the host is named in the text above. */
export function trustLabel(kind: 'host' | 'certificate'): string {
  return kind === 'host' ? 'Trust host' : 'Trust certificate';
}
