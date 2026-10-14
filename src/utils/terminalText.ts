// Text Gitsu types into a terminal: quoting follows the session's shell. Mirrors Rust
// `terminal::shell::quote_arg`.

export type ShellKind = 'pwsh' | 'power_shell' | 'cmd' | 'fish' | 'nu' | 'posix';

/** Control characters would act as keystrokes (Ctrl+A, Ctrl+K, Enter…) at the prompt. */
export const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

/**
 * One argument quoted so the shell reads it literally (no expansion, no splitting), or null
 * when that is not possible for this shell (control characters; `%` `!` `"` in cmd.exe,
 * which expands them even inside quotes; a nushell value containing `'#`).
 */
export function quoteForShell(value: string, kind: ShellKind): string | null {
  if (CONTROL_CHARS.test(value)) return null;
  switch (kind) {
    case 'pwsh':
    case 'power_shell':
      // Single-quoted PowerShell strings expand nothing; ' is doubled (typographic quotes too,
      // PowerShell treats them as quote characters).
      return `'${value.replace(/['‘’‚‛]/g, (q) => q + q)}'`;
    case 'cmd':
      return /["%!]/.test(value) ? null : `"${value}"`;
    case 'fish':
      // In fish, \ escapes \ and ' inside single quotes.
      return `'${value.replace(/[\\']/g, (c) => '\\' + c)}'`;
    case 'nu':
      // Nushell single quotes have no escapes; a raw string holds a quote.
      if (!value.includes("'")) return `'${value}'`;
      return value.includes("'#") ? null : `r#'${value}'#`;
    default:
      return `'${value.replace(/'/g, `'\\''`)}'`;
  }
}

/** Paths dropped on a terminal: quoted, space separated, with a trailing space. Paths that
 * cannot be typed safely are left out. */
export function droppedPathsText(paths: readonly string[], kind: ShellKind): string {
  const list = paths.filter(p => p.length > 0).map(p => quoteForShell(p, kind)).filter((q): q is string => q !== null);
  return list.length ? list.join(' ') + ' ' : '';
}

/** Next free "Terminal N" title. */
export function nextSessionTitle(existing: readonly string[], base = 'Terminal'): string {
  const used = new Set(existing);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    if (!used.has(`${base} ${n}`)) return `${base} ${n}`;
  }
}
