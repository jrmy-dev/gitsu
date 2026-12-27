/**
 * Validates a branch or tag name against git's check-ref-format rules.
 * Returns a human-readable error, or null when the name is valid.
 */
export function validateRefName(raw: string, kind: 'branch' | 'tag' = 'branch'): string | null {
  const name = raw.trim();
  if (!name) return `Enter a ${kind} name`;
  if (name !== raw) return 'Name cannot start or end with spaces';
  if (name === '@') return 'Name cannot be “@”';
  if (name.startsWith('-')) return 'Name cannot start with “-”';
  if (name.startsWith('/') || name.endsWith('/')) return 'Name cannot start or end with “/”';
  if (name.endsWith('.')) return 'Name cannot end with “.”';
  if (name.includes('..')) return 'Name cannot contain “..”';
  if (name.includes('//')) return 'Name cannot contain “//”';
  if (name.includes('@{')) return 'Name cannot contain “@{”';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f~^:?*[\\]/.test(name)) return 'Name cannot contain ~ ^ : ? * [ \\ or control characters';
  if (/\s/.test(name)) return 'Name cannot contain spaces';
  for (const part of name.split('/')) {
    if (part.startsWith('.')) return 'A path component cannot start with “.”';
    if (part.endsWith('.lock')) return 'A path component cannot end with “.lock”';
  }
  if (kind === 'branch' && name === 'HEAD') return '“HEAD” is not a valid branch name';
  return null;
}

/** A typed revision as the app shows it: a commit id at 7 characters, a branch, tag or HEAD in full. */
export function revisionLabel(rev: string): string {
  const r = rev.trim();
  return /^[0-9a-f]{7,40}$/i.test(r) ? r.slice(0, 7) : r;
}

/** The backend names a detached HEAD "HEAD"; an empty name only means the repository is not loaded yet. */
export function isDetachedBranch(branch: string | null | undefined): boolean {
  return branch === 'HEAD';
}

/**
 * Label of the checked-out branch. On a detached HEAD it says so, or names the operation stopped
 * on it (`opState` as read by `repoStateLabel`: "rebasing" -> "Rebasing") when that is known.
 */
export function branchLabel(branch: string | null | undefined, opState?: string | null): string {
  if (!isDetachedBranch(branch)) return branch ?? '';
  return opState ? `${opState[0].toUpperCase()}${opState.slice(1)}` : 'Detached HEAD';
}
