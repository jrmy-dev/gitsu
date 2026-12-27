// Submodule operations shared by the sidebar and the palette.
import { invoke } from '@tauri-apps/api/core';
import { appSettings, openModal } from '../stores/appStore';
import { commitDraft, setCommitDraft } from '../stores/repoStore';
import { runRepoAction } from '../gitActions';
import { confirm } from '../components/ConfirmDialog';
import { showToast } from '../components/Toast';
import { errorMessage, toastError } from '../utils/errorHandler';
import { NOT_UNDOABLE, plural } from '../utils/dialogCopy';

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
const moved = (l: PointerLoss) => l.current_sha !== l.recorded_sha;
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const sentenceList = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

// The grey plate is for values, never for prose: it shows "path  current → recorded" and the facts are body sentences.
const pointerLine = (l: PointerLoss) => `${l.path}  ${short(l.current_sha)} → ${short(l.recorded_sha)}`;

/** What `loss` destroys besides the pointer move (the plate shows that one), as body sentences led by `who`. */
function lossFacts(loss: PointerLoss): { counts: string[]; failed: string[] } {
  const facts = loss.details.filter(d => !(moved(loss) && d.includes(short(loss.recorded_sha)) && d.includes(short(loss.current_sha))));
  const failed = facts.filter(d => /could not be checked/i.test(d));
  return { counts: facts.filter(d => !failed.includes(d)).map(lowerFirst), failed };
}

function lossSentences(loss: PointerLoss, who: string): string[] {
  const { counts, failed } = lossFacts(loss);
  return [
    ...(counts.length ? [`${who} loses ${sentenceList(counts)}.`] : []),
    ...failed.map(d => (who === 'It' ? `${d}.` : `${who}: ${lowerFirst(d)}.`)),
  ];
}

/** The confirmation of "Discard submodule changes", listing what is lost. */
export function discardSubmoduleConfirm(path: string, loss: PointerLoss | undefined) {
  return {
    title: `Discard the changes in submodule “${path}”?`,
    message: (loss
      ? [
        // A moved pointer shows both commits on the plate: the body does not repeat the recorded SHA. Known counts
        // replace the generic sentence, so what is deleted is said once.
        `${path} is reset to the commit this repository records${moved(loss) ? '' : ` (${short(loss.recorded_sha)})`}. ${lossFacts(loss).counts.length ? `It deletes ${sentenceList(lossFacts(loss).counts)}.` : 'Its uncommitted changes and untracked files are deleted.'} This cannot be undone.`,
        ...lossFacts(loss).failed.map(d => `${d}.`),
      ]
      : [`${path} is reset to the commit this repository records. Its uncommitted changes and untracked files are deleted. This cannot be undone.`]
    ).join('\n'),
    detail: loss && moved(loss) ? pointerLine(loss) : undefined,
    confirmLabel: 'Discard changes',
    dangerConfirm: true,
  };
}

/** The warning before an update moves submodules off a commit nobody recorded. */
export function updateOverPointerConfirm(losses: PointerLoss[]) {
  const one = losses.length === 1;
  // Moving back deletes work only when a submodule has changes to lose: then it is a danger confirm, otherwise a warning.
  const loses = losses.some(l => lossFacts(l).counts.length > 0);
  // "Not undoable" closes the last loss sentence instead of standing alone on a line of its own.
  const lossLines = losses.flatMap(l => lossSentences(l, one ? 'It' : l.path));
  if (loses && lossLines.length) lossLines[lossLines.length - 1] += ` ${NOT_UNDOABLE}`;
  return {
    title: one ? `Move submodule “${losses[0].path}” back to its recorded commit?` : `Move ${losses.length} submodules back to their recorded commits?`,
    message: [
      one
        ? `${losses[0].path} is on a commit this repository does not record. Updating checks out the recorded commit instead. To keep the new commit, commit the pointer change first.`
        : `${plural(losses.length, 'submodule')} are on commits this repository does not record. Updating checks out the recorded commits instead. To keep the new commits, commit the pointer changes first.`,
      ...lossLines,
    ].join('\n'),
    detail: losses.filter(moved).map(pointerLine).join('\n') || undefined,
    // The title asks to move back: the button names the same act.
    confirmLabel: 'Move back and update',
    warn: !loses,
    dangerConfirm: loses,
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
      message: `Updating may move a submodule off a commit this repository does not record, and the check failed: ${errorMessage(e, 'unknown error')}.`,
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
      title: `Remove submodule “${sub.path}”?`,
      // Nothing is lost on this path (no local-only work), so it is not a red confirm; the risk path below stays one.
      message: `Its folder and its repository under .git/modules are deleted, and the removal is staged with .gitmodules: commit it to finish. Nothing is lost: everything in it is on its remote.`,
      detail: sub.url,
      detailLabel: 'URL',
      confirmLabel: 'Remove submodule',
    };
  }
  return {
    title: `Remove submodule “${sub.path}” and lose its work?`,
    message: `It has work that exists nowhere else. Removing it deletes it for good. Push, commit or keep it first, or remove anyway.`,
    detail: risks.join('\n'),
    mono: false,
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
