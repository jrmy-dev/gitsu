// Stash extras shared by the sidebar, the stash dialog, the staging panel and the palette:
// partial stash, rename, take one file, and the dirty-tree check before applying.
import { invoke } from '@tauri-apps/api/core';
import { confirm, confirmChoice, promptText } from './components/ConfirmDialog';
import { showToast } from './components/Toast';
import { exclusive } from './gitActions';
import { toastError } from './utils/errorHandler';
import type { StashInfo } from './types';

export interface StashApplyCheck { dirty: boolean; overlapping: string[] }
export interface StashFile { path: string; status: 'added' | 'modified' | 'deleted' | 'untracked' }

export type DirtyApplyChoice = 'apply' | 'stash-first' | 'cancel';

/** The choices offered before applying a stash: overlapping files rule out "apply anyway". */
export function dirtyApplyOptions(check: StashApplyCheck): DirtyApplyChoice[] {
  if (!check.dirty) return ['apply'];
  return check.overlapping.length ? ['stash-first', 'cancel'] : ['apply', 'stash-first', 'cancel'];
}

/** The text of a stash message without Git's "On <branch>: " / "WIP on <branch>: " prefix. */
export function stashMessageText(message: string): string {
  return message.replace(/^(WIP on|On) [^:]+: /, '');
}

/**
 * Before applying `stash@{index}` onto a working tree with changes: asks whether to stash those
 * changes first, apply anyway (only when no file overlaps) or cancel. Resolves the index to
 * apply (shifted by one when a stash was created first), or null when cancelled.
 */
export async function prepareStashApply(repoId: string, index: number, verb = 'Apply'): Promise<number | null> {
  let check: StashApplyCheck;
  try {
    check = await invoke<StashApplyCheck>('cmd_stash_apply_check', { repoId, index });
  } catch {
    return index; // The apply itself reports what is wrong.
  }
  const options = dirtyApplyOptions(check);
  if (options.length === 1) return index;
  const stashFirst = async (): Promise<number | null> => {
    let ok = false;
    await exclusive(repoId, 'stash', async () => {
      try {
        await invoke('cmd_stash_create', { repoId, message: `Before applying stash@{${index}}`, includeUntracked: true, keepIndex: false });
        ok = true;
      } catch (e) {
        toastError(e, 'Could not stash your changes');
      }
    });
    return ok ? index + 1 : null;
  };
  if (check.overlapping.length) {
    const ok = await confirm({
      title: 'Your changes touch the same files',
      message: `The stash changes files you have modified. Stash your changes first (they are kept as a new stash), then ${verb.toLowerCase()} stash@{${index}}?`,
      detail: check.overlapping.slice(0, 20).join('\n'),
      confirmLabel: `Stash mine, then ${verb.toLowerCase()}`,
    });
    return ok ? stashFirst() : null;
  }
  // Stashing first is the safe route, so it is the emphasised button; applying over the changes is the extra one.
  const stashMine = await confirmChoice({
    title: `Apply stash@{${index}} over uncommitted changes?`,
    message: `You have uncommitted changes in other files than the stash's.\nStash them first to keep them apart, or ${verb === 'Pop' ? 'apply and drop' : 'apply'} stash@{${index}} on top of them.`,
    confirmLabel: 'Stash my changes first',
    extraLabel: verb === 'Pop' ? 'Apply and drop on top' : 'Apply on top',
  });
  if (stashMine === 'cancel') return null;
  return stashMine === 'confirm' ? stashFirst() : index;
}

/** Stashes `paths` only, after asking for an optional message. */
export async function stashPaths(repoId: string, paths: string[]): Promise<boolean> {
  if (!paths.length) return false;
  const label = paths.length === 1 ? paths[0]! : `${paths.length} files`;
  const message = await promptText({
    title: `Stash ${label}`,
    label: 'Message',
    initial: `WIP: ${label}`,
    confirmLabel: 'Stash',
  });
  if (message === null) return false;
  let ok = false;
  await exclusive(repoId, 'stash', async () => {
    try {
      await invoke('cmd_stash_paths', { repoId, paths, message });
      showToast(`Stashed ${label}`, 'success', message);
      ok = true;
    } catch (e) {
      toastError(e, 'Could not stash');
    }
  });
  return ok;
}

export async function renameStash(repoId: string, stash: StashInfo): Promise<boolean> {
  const message = await promptText({
    title: `Rename stash@{${stash.index}}`,
    label: 'Message',
    initial: stashMessageText(stash.message),
    confirmLabel: 'Rename',
  });
  if (message === null) return false;
  let ok = false;
  await exclusive(repoId, 'stash', async () => {
    try {
      await invoke('cmd_rename_stash', { repoId, index: stash.index, message });
      showToast('Stash renamed', 'success', message);
      ok = true;
    } catch (e) {
      toastError(e, 'Could not rename the stash');
    }
  });
  return ok;
}

/** Writes one file of a stash to the working tree, after confirming when it has local changes. */
export async function takeStashFile(repoId: string, stash: StashInfo, file: StashFile): Promise<boolean> {
  let dirty: string[] = [];
  try {
    dirty = await invoke<string[]>('cmd_restore_conflicts', { repoId, paths: [file.path] });
  } catch { /* the command itself reports a bad path */ }
  const deleting = file.status === 'deleted';
  const ok = await confirm({
    title: deleting ? `Delete ${file.path}?` : `Take ${file.path} from the stash?`,
    message: (deleting
      ? `The stash deletes this file: it is deleted from the working tree.`
      : `The working file is replaced by its version in stash@{${stash.index}}; the stash is kept.`)
      + (dirty.length ? ' Its uncommitted changes will be lost.' : ''),
    confirmLabel: deleting ? 'Delete' : 'Take file',
    dangerConfirm: dirty.length > 0 || deleting,
  });
  if (!ok) return false;
  let done = false;
  await exclusive(repoId, 'stash', async () => {
    try {
      await invoke('cmd_take_stash_file', { repoId, index: stash.index, path: file.path });
      showToast(`Took ${file.path} from stash@{${stash.index}}`, 'success');
      done = true;
    } catch (e) {
      toastError(e, 'Could not take the file');
    }
  });
  return done;
}
