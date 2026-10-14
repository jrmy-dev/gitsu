// Patch export and apply flows: commits (format-patch series or one mbox file), working
// changes and stashes through the save dialog; applying opens a preview (ApplyPatchModal).
import { invoke } from '@tauri-apps/api/core';
import { open as dialogOpen, save as dialogSave } from '@tauri-apps/plugin-dialog';
import { openModal } from './stores/appStore';
import { showToast } from './components/Toast';
import { toastError } from './utils/errorHandler';

export type ChangeScope = 'staged' | 'unstaged' | 'all';

const PATCH_FILTERS = [{ name: 'Patch', extensions: ['patch', 'diff', 'mbox', 'eml'] }];

/** File name from a commit subject, like `git format-patch` ("0001-fix-the-thing.patch"). */
export function patchFileName(subject: string, number = 1): string {
  const slug = subject.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 52).replace(/-+$/, '');
  return `${String(number).padStart(4, '0')}-${slug || 'patch'}.patch`;
}

export const SCOPE_LABEL: Record<ChangeScope, string> = { staged: 'staged changes', unstaged: 'unstaged changes', all: 'all working changes' };

/**
 * Exports commits (oldest first): `mode` "file" writes one patch file (an mbox when several),
 * "folder" a numbered series in a chosen folder.
 */
export async function exportCommits(repoId: string, shas: string[], subjects: string[], mode: 'file' | 'folder'): Promise<void> {
  if (!shas.length) return;
  let dest: string | null;
  try {
    dest = mode === 'folder'
      ? await dialogOpen({ directory: true, title: `Folder for ${shas.length} patch files` }) as string | null
      : await dialogSave({
        title: shas.length === 1 ? 'Export commit as patch' : `Export ${shas.length} commits as one patch file`,
        defaultPath: shas.length === 1 ? patchFileName(subjects[0] ?? '') : `${shas.length}-commits.patch`,
        filters: PATCH_FILTERS,
      });
  } catch (e) { toastError(e, 'Could not open the file dialog'); return; }
  if (!dest) return;
  try {
    const files = await invoke<string[]>('cmd_export_commit_patches', { repoId, shas, dest, mbox: mode === 'file' });
    showToast(`Exported ${shas.length} commit${shas.length === 1 ? '' : 's'}`, 'success', mode === 'folder' ? `${files.length} files in ${dest}` : dest);
  } catch (e) {
    toastError(e, 'Export failed');
  }
}

/** Working changes (`scope`) or a stash (`stashIndex`) to a patch file. */
export async function exportChanges(repoId: string, what: { scope: ChangeScope } | { stashIndex: number }): Promise<void> {
  const isStash = 'stashIndex' in what;
  let dest: string | null;
  try {
    dest = await dialogSave({
      title: isStash ? `Export stash@{${what.stashIndex}} as patch` : `Export ${SCOPE_LABEL[what.scope]} as patch`,
      defaultPath: isStash ? `stash-${what.stashIndex}.patch` : `${what.scope}-changes.patch`,
      filters: PATCH_FILTERS,
    });
  } catch (e) { toastError(e, 'Could not open the file dialog'); return; }
  if (!dest) return;
  try {
    await invoke('cmd_export_changes_patch', {
      repoId, dest, scope: isStash ? null : what.scope, stashIndex: isStash ? what.stashIndex : null,
    });
    showToast('Patch exported', 'success', dest);
  } catch (e) {
    toastError(e, 'Export failed');
  }
}

/** Picks a patch file and opens its preview before applying it. */
export async function pickPatchToApply(): Promise<void> {
  let path: string | null;
  try {
    path = await dialogOpen({ title: 'Apply patch', multiple: false, filters: [...PATCH_FILTERS, { name: 'All files', extensions: ['*'] }] }) as string | null;
  } catch (e) { toastError(e, 'Could not open the file dialog'); return; }
  if (path) openModal('apply-patch', { path });
}
