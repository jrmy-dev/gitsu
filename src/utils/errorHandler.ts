import { showToast, type ToastOptions } from '../components/Toast';

/**
 * Tauri commands reject with the raw `Err(String)` from Rust, not an Error —
 * so `e.message` is undefined. Always go through this to get readable text.
 */
export function errorMessage(e: unknown, fallback = 'Operation failed'): string {
  return stripOsErrorCode(rawErrorMessage(e, fallback)) || fallback;
}

function rawErrorMessage(e: unknown, fallback: string): string {
  if (typeof e === 'string') return e || fallback;
  if (e instanceof Error) return e.message || fallback;
  if (e && typeof e === 'object' && 'message' in e && typeof (e as any).message === 'string') {
    return (e as any).message || fallback;
  }
  return e == null ? fallback : String(e);
}

/** Rust's io errors end in " (os error 5)": a code the sentence before it already explains. */
export function stripOsErrorCode(text: string): string {
  return text.replace(/\s*\(os error \d+\)\s*$/, '');
}

/** Plain-language form of the git/transport failures users hit most; null when the text is already readable. */
export function plainGitError(raw: string): string | null {
  // Hook output is the user's own text: never relabel it as a network or auth problem.
  if (/\bhooks?\b/i.test(raw)) return null;
  const lines = raw.split('\n');
  const transport = [lines[0], ...lines.filter(l => /^\s*(fatal|error|remote):|^\s*!\s*\[/i.test(l))].join('\n');
  return classifyTransport(transport);
}

/** Hides `user:token@` in remote URLs before text is shown. */
export function redactUserinfo(text: string): string {
  return text.replace(/(https?:\/\/)[^@/\s]*@/gi, '$1***@');
}

export const REJECTED_PUSH = 'The remote has new commits. Pull first, then push again.';

function classifyTransport(raw: string): string | null {
  const host = /https?:\/\/(?:[^@/\s]*@)?([^/'\s:]+)/i.exec(raw)?.[1];
  if (/could not resolve host|name or service not known|temporary failure in name resolution/i.test(raw)) {
    return `Cannot reach ${host ?? 'the remote'}. Check your connection.`;
  }
  if (/connection (timed out|refused|reset)|operation timed out|failed to connect/i.test(raw)) {
    return `Cannot reach ${host ?? 'the remote'}. Check your connection or try again later.`;
  }
  if (/\[rejected\].*\((fetch first|non-fast-forward)\)|updates were rejected because/i.test(raw)) {
    return REJECTED_PUSH;
  }
  if (/authentication failed|could not read username|invalid username or password|permission denied \(publickey\)/i.test(raw)) {
    return `Authentication failed${host ? ` for ${host}` : ''}. Check your account or SSH key.`;
  }
  return null;
}

/**
 * Shows an error toast with the real backend message. Lines after the first (e.g. a failed
 * hook's output) go in the toast's expandable details.
 */
export function toastError(e: unknown, title?: string, opts?: ToastOptions) {
  const msg = errorMessage(e);
  const plain = plainGitError(msg);
  const toast = (t: string, meta: string | undefined, detail: string | undefined) =>
    (opts ? showToast(t, 'error', meta, detail, undefined, opts) : showToast(t, 'error', meta, detail));
  if (plain) {
    // The raw git output stays available behind "Show output".
    const safe = redactUserinfo(msg);
    if (title) toast(title, plain, safe); else toast(plain, undefined, safe);
    return;
  }
  const nl = msg.indexOf('\n');
  const head = nl < 0 ? msg : msg.slice(0, nl).trim();
  const detail = nl < 0 ? undefined : msg.slice(nl + 1).trim() || undefined;
  if (title) toast(title, head, detail);
  else toast(head, undefined, detail);
}

export async function withErrorHandling<T>(
  fn: () => Promise<T>,
  successMessage?: string
): Promise<T | null> {
  try {
    const result = await fn();
    if (successMessage) {
      showToast(successMessage, 'success');
    }
    return result;
  } catch (error) {
    toastError(error);
    return null;
  }
}
