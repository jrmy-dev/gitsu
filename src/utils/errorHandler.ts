import { showToast } from '../components/Toast';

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
    const raw = error instanceof Error ? error.message : String(error);
    const message = parseErrorMessage(raw);
    showToast(message, 'error');
    return null;
  }
}

function parseErrorMessage(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes('not found') || lower.includes('no such')) return 'Repository not found. Check the path.';
  if (lower.includes('permission')) return 'Permission denied. Check your access.';
  if (lower.includes('network')) return 'Network error. Check your connection.';
  if (lower.includes('timeout')) return 'Request timed out. Try again.';
  return raw;
}
