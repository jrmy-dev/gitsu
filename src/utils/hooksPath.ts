// The "Hooks directory" field of the repository settings: what to write to `core.hooksPath`.

/** What saving does to `core.hooksPath`: nothing when unchanged, the trimmed folder, or null to unset it. */
export function hooksPathUpdate(saved: string | null, field: string): { write: boolean; value: string | null } {
  const next = field.trim() || null;
  return { write: next !== (saved?.trim() || null), value: next };
}

/** Placeholder of the empty field: where hooks come from when this repository does not set the key. */
export function hooksPathPlaceholder(effective: string | null, scope: string | null): string {
  return effective ? `Same as your ${scope === 'system' ? 'system' : 'global'} Git config: ${effective}` : 'Default: .git/hooks';
}
