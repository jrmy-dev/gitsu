/**
 * Validates a branch or tag name against git's check-ref-format rules.
 * Returns a human-readable error, or null when the name is valid.
 */
export function validateRefName(raw: string, kind: 'branch' | 'tag' = 'branch'): string | null {
  const name = raw.trim();
  if (!name) return `${kind === 'branch' ? 'Branch' : 'Tag'} name is required`;
  if (name !== raw) return 'Name cannot start or end with spaces';
  if (name === '@') return 'Name cannot be "@"';
  if (name.startsWith('-')) return 'Name cannot start with "-"';
  if (name.startsWith('/') || name.endsWith('/')) return 'Name cannot start or end with "/"';
  if (name.endsWith('.')) return 'Name cannot end with "."';
  if (name.includes('..')) return 'Name cannot contain ".."';
  if (name.includes('//')) return 'Name cannot contain "//"';
  if (name.includes('@{')) return 'Name cannot contain "@{"';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f~^:?*[\\]/.test(name)) return 'Name cannot contain ~ ^ : ? * [ \\ or control characters';
  if (/\s/.test(name)) return 'Name cannot contain spaces';
  for (const part of name.split('/')) {
    if (part.startsWith('.')) return 'A path component cannot start with "."';
    if (part.endsWith('.lock')) return 'A path component cannot end with ".lock"';
  }
  if (kind === 'branch' && name === 'HEAD') return '"HEAD" is not a valid branch name';
  return null;
}
