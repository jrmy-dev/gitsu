/** Why `raw` is not a valid auto-fetch interval in seconds, or null. */
export function fetchIntervalError(raw: string): string | null {
  const v = raw.trim();
  if (!/^\d+$/.test(v)) return 'Enter a whole number of seconds';
  const n = Number(v);
  if (n > 0 && n < 30) return 'Minimum is 30 seconds (or 0 to disable)';
  if (n > 86400) return 'Maximum is 86400 seconds (24 hours)';
  return null;
}

/** Parses a number typed with either a decimal point or a decimal comma; null when not numeric. */
export function parseLocaleNumber(raw: string): number | null {
  const v = raw.trim().replace(',', '.');
  if (!/^-?\d*\.?\d+$|^-?\d+\.$/.test(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Locale-independent text form of a number (always a decimal point). */
export function formatPlainNumber(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

/** Turns a raw provider error into a readable sentence, keeping the HTTP code as detail. */
export function friendlyAiError(raw: string): string {
  const code = /\b([45]\d{2})\b/.exec(raw)?.[1];
  const detail = code ? ` (HTTP ${code})` : '';
  if (code === '401' || code === '403') return `The API key was rejected${detail}. Check that it is correct and has access to this model.`;
  if (code === '404') return `Model or endpoint not found${detail}. Check the model id and base URL.`;
  if (code === '429') return `Rate limit or quota reached${detail}. Try again later or check your credits.`;
  if (code && code.startsWith('5')) return `The provider is having trouble${detail}. Try again later.`;
  if (/timed? ?out/i.test(raw)) return 'The provider did not answer in time. Check your connection and base URL.';
  if (/connect|resolve|dns|network|unreachable|refused/i.test(raw)) return 'Could not reach the provider. Check your connection and base URL.';
  return raw;
}
