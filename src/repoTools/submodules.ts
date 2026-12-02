// Submodule operations shared by the sidebar and the palette.
import { invoke } from '@tauri-apps/api/core';
import { appSettings, openModal } from '../stores/appStore';
import { commitDraft, setCommitDraft } from '../stores/repoStore';
import { runRepoAction } from '../gitActions';
import { confirm } from '../components/ConfirmDialog';
import { showToast } from '../components/Toast';
import { errorMessage, toastError } from '../utils/errorHandler';
import { plural } from '../utils/dialogCopy';

export interface SubmoduleInfo {
  path: string;
  url: string;
  branch: string;
  sha: string;
  is_initialized: boolean;
  has_changes: boolean;
  /** Commit the repository records for it. */
  recorded_sha: string;
  /** The checked-out commit is not the recorded one (an unstaged pointer change). */
  pointer_changed: boolean;
  /** A pointer change is staged. */
  pointer_staged: boolean;
  /** Uncommitted changes inside the submodule. */
  dirty: boolean;
}

export interface PointerLoss {
  path: string;
  recorded_sha: string;
  current_sha: string;
  details: string[];
}

export interface StagedPointer {
  path: string;
  sha: string;
  message: string;
}

type PointerState = Pick<SubmoduleInfo, 'is_initialized' | 'pointer_changed' | 'pointer_staged' | 'dirty'>;

/** Why "Commit pointer change" is unavailable, or null. */
export function commitPointerBlocker(sub: PointerState): string | null {
  if (!sub.is_initialized) return 'Not initialized: update it first';
  if (sub.pointer_changed) return null;
  return sub.pointer_staged
    ? 'The pointer change is already staged: commit it from the commit panel'
    : 'The checked-out commit is already the recorded one';
}

/** Why "Discard submodule changes" is unavailable, or null. */
export function discardChangesBlocker(sub: PointerState): string | null {
  if (!sub.is_initialized) return 'Not initialized: nothing to discard';
  return sub.pointer_changed || sub.dirty ? null : 'No local changes to discard';
}

const short = (sha: string) => sha.slice(0, 7);

/** The confirmation of "Discard submodule changes", listing what is lost. */
export function discardSubmoduleConfirm(path: string, loss: PointerLoss | undefined) {
  const details = loss?.details ?? [];
  return {
    title: 'Discard submodule changes',
    message: loss
      ? `Reset ${path} to the commit this repository records (${short(loss.recorded_sha)}). Its uncommitted changes and untracked files are deleted, and this cannot be undone.`
      : `Reset ${path} to the commit this repository records. Its uncommitted changes and untracked files are deleted, and this cannot be undone.`,
    detail: details.length ? details.map(d => `• ${d}`).join('\n') : undefined,
    confirmLabel: 'Discard changes',
    dangerConfirm: true,
  };
}

/** The warning before an update moves submodules off a commit nobody recorded. */
export function updateOverPointerConfirm(losses: PointerLoss[]) {
  const one = losses.length === 1;
  return {
    title: one ? 'Update moves a submodule back' : 'Update moves submodules back',
    message: one
      ? `${losses[0].path} is on a commit this repository does not record. Updating checks out the recorded commit instead. To keep the new commit, commit the pointer change first.`
      : `${plural(losses.length, 'submodule')} are on commits this repository does not record. Updating checks out the recorded commits instead. To keep the new commits, commit the pointer changes first.`,
    detail: losses.map(l => `• ${l.path}: ${l.details.join('; ')}`).join('\n'),
    confirmLabel: 'Update anyway',
  };
}

/** Subject of the commit that records these pointers. */
export function pointersMessage(staged: StagedPointer[]): string {
  if (staged.length === 1) return staged[0].message;
  return `Update submodules ${staged.map(s => s.path).join(', ')}`;
}

/** Warns when updating (`path` null: all) would move a submodule off an unrecorded commit. */
export async function confirmUpdateSubmodules(repoId: string, path: string | null): Promise<boolean> {
  let losses: PointerLoss[];
  try {
    losses = await invoke<PointerLoss[]>('cmd_submodule_pointer_loss', { repoId, path, discard: false });
  } catch (e) {
    // Never skip the warning silently: without the inspection, the user decides blind.
    return confirm({
      title: 'Could not check the submodules',
      message: `Updating may move a submodule off a commit this repository does not record, and the check failed: ${errorMessage(e, 'unknown error')}. Update anyway?`,
      confirmLabel: 'Update anyway',
    });
  }
  return losses.length === 0 || confirm(updateOverPointerConfirm(losses));
}

function composeWith(message: string): void {
  const [subject, ...rest] = message.trim().split('\n');
  setCommitDraft(d => ({ ...d, type: '', scope: '', emoji: '', breaking: false, subject, body: rest.join('\n').trim() }));
  setTimeout(() => document.querySelector<HTMLInputElement>('.composer-subject-input')?.focus(), 0);
}

/** Stages the pointer of each moved submodule (just `only` when given) and prefills the composer. */
export async function commitSubmodulePointers(repoId: string, only?: string): Promise<boolean> {
  try {
    const all = await invoke<SubmoduleInfo[]>('cmd_list_submodules', { repoId });
    const targets = all.filter(s => s.is_initialized && s.pointer_changed && (only === undefined || s.path === only));
    if (targets.length === 0) {
      showToast('No submodule pointer to commit', 'info', 'Every checked-out submodule is on its recorded commit.');
      return false;
    }
    const staged: StagedPointer[] = [];
    const failures: string[] = [];
    for (const t of targets) {
      try {
        staged.push(await invoke<StagedPointer>('cmd_stage_submodule_pointer', { repoId, path: t.path }));
      } catch (e) {
        failures.push(`${t.path}: ${errorMessage(e, 'failed')}`);
      }
    }
    if (failures.length) {
      showToast(
        `Could not stage ${plural(failures.length, 'submodule pointer')}`,
        'error',
        `${failures.join('\n')}${staged.length ? `\nAlready staged: ${staged.map(s => s.path).join(', ')}` : ''}`,
      );
    }
    if (staged.length === 0) return false;
    const message = pointersMessage(staged);
    // A draft being written is not replaced: the message is offered instead.
    if (commitDraft().subject.trim() || commitDraft().body.trim()) {
      showToast(`Staged ${plural(staged.length, 'submodule pointer')}`, 'success', `Suggested message: ${message.split('\n')[0]}`);
    } else {
      composeWith(message);
      showToast(`Staged ${plural(staged.length, 'submodule pointer')}`, 'success', 'Review the message and commit from the commit panel.');
    }
    return true;
  } catch (e) {
    toastError(e, 'Could not stage the submodule pointer');
    return false;
  }
}

export async function discardSubmoduleChanges(repoId: string, sub: SubmoduleInfo): Promise<boolean> {
  let loss: PointerLoss | undefined;
  try {
    loss = (await invoke<PointerLoss[]>('cmd_submodule_pointer_loss', { repoId, path: sub.path, discard: true }))[0];
  } catch (e) {
    toastError(e, 'Could not inspect the submodule');
    return false;
  }
  if (!(await confirm(discardSubmoduleConfirm(sub.path, loss)))) return false;
  return runRepoAction(repoId, () => invoke('cmd_discard_submodule_changes', { repoId, path: sub.path }), `Discarded the changes of ${sub.path}`, 'Discard submodule changes failed');
}

/** Repository overrides; null follows the global setting. */
export interface SubmoduleRepoSettings {
  auto_update: boolean | null;
  fetch_recursive: boolean | null;
}

export function requestAddSubmodule(): void {
  openModal('submodule-add');
}

export function requestEditSubmodule(sub: SubmoduleInfo): void {
  openModal('submodule-edit', sub);
}

export function openSubmoduleSettings(): void {
  openModal('submodule-settings');
}

/** The confirmation shown before removing a submodule, listing the work that would be lost. */
export function removeSubmoduleConfirm(sub: SubmoduleInfo, risks: string[]) {
  if (risks.length === 0) {
    return {
      title: 'Remove submodule',
      message: `Remove ${sub.path}? Its folder and its repository under .git/modules are deleted. The removal is staged with .gitmodules: commit it to finish.`,
      detail: sub.url,
      confirmLabel: 'Remove',
      dangerConfirm: true,
    };
  }
  return {
    title: 'Remove submodule and lose its work',
    message: `${sub.path} has work that exists nowhere else. Removing it deletes it for good. Push, commit or keep it first, or remove anyway.`,
    detail: risks.map(r => `• ${r}`).join('\n'),
    confirmLabel: 'Remove anyway',
    dangerConfirm: true,
  };
}

export async function removeSubmodule(repoId: string, sub: SubmoduleInfo): Promise<boolean> {
  let risks: string[];
  try {
    risks = await invoke<string[]>('cmd_submodule_removal_risks', { repoId, path: sub.path });
  } catch (e) {
    toastError(e, 'Could not inspect the submodule');
    return false;
  }
  const ok = await confirm(removeSubmoduleConfirm(sub, risks));
  if (!ok) return false;
  return runRepoAction(repoId, () => invoke('cmd_remove_submodule', { repoId, path: sub.path, force: risks.length > 0 }), `Removed ${sub.path}`, 'Remove submodule failed');
}

/** "my-lib" for "https://host/org/my-lib.git" or "git@host:org/my-lib.git". */
export function submodulePathFromUrl(url: string): string {
  const last = url.trim().replace(/[\\/]+$/, '').split(/[\\/:]/).pop() ?? '';
  return last.replace(/\.git$/i, '');
}

/** Effective value of a repository setting. */
export function effectiveSubmoduleSetting(own: boolean | null, key: 'submodule_auto_update' | 'submodule_fetch_recursive'): boolean {
  return own ?? appSettings()[key];
}
