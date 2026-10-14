import { showToast } from '../components/Toast';

/**
 * Tauri commands reject with the raw `Err(String)` from Rust, not an Error —
 * so `e.message` is undefined. Always go through this to get readable text.
 */
export function errorMessage(e: unknown, fallback = 'Operation failed'): string {
  if (typeof e === 'string') return e || fallback;
  if (e instanceof Error) return e.message || fallback;
  if (e && typeof e === 'object' && 'message' in e && typeof (e as any).message === 'string') {
    return (e as any).message || fallback;
  }
  return e == null ? fallback : String(e);
}

/**
 * Shows an error toast with the real backend message. Lines after the first (e.g. a failed
 * hook's output) go in the toast's expandable details.
 */
export function toastError(e: unknown, title?: string) {
  const msg = errorMessage(e);
  const nl = msg.indexOf('\n');
  const head = nl < 0 ? msg : msg.slice(0, nl).trim();
  const detail = nl < 0 ? undefined : msg.slice(nl + 1).trim() || undefined;
  if (title) showToast(title, 'error', head, detail);
  else showToast(head, 'error', undefined, detail);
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
