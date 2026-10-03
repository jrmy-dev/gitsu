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

/** Shows an error toast with the real backend message. */
export function toastError(e: unknown, title?: string) {
  const msg = errorMessage(e);
  if (title) showToast(title, 'error', msg);
  else showToast(msg, 'error');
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
