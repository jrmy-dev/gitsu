// Undo of a discard is best effort: what a snapshot cannot hold (links, folders, very large or
// unreadable files) is deleted for good, and a backup that cannot be written means no undo at all.
import { invoke } from '@tauri-apps/api/core';
import { showToast } from '../components/Toast';

/** What the backend reports after a discard. */
export interface UndoCoverage {
  /** Paths Undo cannot bring back, each with its reason. */
  uncovered: string[];
  /** The backup could not be written: Undo cannot restore any of this discard. */
  warning: string | null;
}

/** Paths of the planned discard that Undo will not cover. A failed check is reported as "not covered". */
export async function discardCoverage(repoId: string | null, paths: readonly string[]): Promise<string[]> {
  if (!repoId) return [];
  try {
    return await invoke<string[]>('cmd_discard_coverage', { repoId, paths });
  } catch {
    return paths.map(p => `${p} (could not be checked)`);
  }
}

/** Tells the user, after a discard ran, what Undo cannot restore. Silent when everything is covered. */
export function reportUndoCoverage(result: UndoCoverage | null | undefined): void {
  if (!result) return;
  if (result.warning) {
    showToast('Undo is not available for this discard', 'warn', result.warning);
  } else if (result.uncovered.length) {
    showToast('Some discarded files cannot be restored', 'warn', result.uncovered.join('; '));
  }
}
