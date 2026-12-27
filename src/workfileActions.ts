// Working-tree file actions shared by the staging panel, the diff panel, file history and the
// command palette: ignore rules, create / rename / delete, mode changes, restore from a commit.
import { invoke } from '@tauri-apps/api/core';
import { confirm, promptText, type ConfirmOptions } from './components/ConfirmDialog';
import { showToast } from './components/Toast';
import { exclusive } from './gitActions';
import { openFileView } from './stores/fileViewStore';
import { appSettings } from './stores/appStore';
import { openInEditor } from './externalTools';
import { confirmDestructive } from './utils/destructive';
import { restoreFilesPrompt } from './utils/dialogCopy';
import { errorMessage, toastError } from './utils/errorHandler';
import type { IgnorePlan, IgnoreTarget } from './types';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Runs `fn` as the repository's single mutating operation, reporting a failure as a toast. */
async function mutate(repoId: string, op: string, errorTitle: string, fn: () => Promise<unknown>): Promise<boolean> {
  let ok = false;
  await exclusive(repoId, op, async () => {
    try { await fn(); ok = true; } catch (e) { toastError(e, errorTitle); }
  });
  return ok;
}

// ── Ignore ───────────────────────────────────────────────────────────────────

export interface IgnoreChoice { target: IgnoreTarget; label: string }

/** The ignore targets that make sense for `path` (no extension → no `*.ext`, root → no folder). */
export function ignoreChoices(path: string): IgnoreChoice[] {
  const slash = path.lastIndexOf('/');
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const out: IgnoreChoice[] = [{ target: 'file', label: 'This file' }];
  if (dot > 0 && dot < name.length - 1) out.push({ target: 'extension', label: `All *${name.slice(dot)} files` });
  if (slash > 0) out.push({ target: 'folder', label: `Folder ${path.slice(0, slash)}/` });
  return out;
}

/** Confirm of "Ignore and stop tracking": the files stay on disk, so it is a normal confirm, not a danger one. */
export function untrackPrompt(plan: IgnorePlan): ConfirmOptions {
  return {
    title: `Ignore and stop tracking ${plural(plan.tracked.length, 'file')}?`,
    message: plan.tracked.length === 1
      ? `“${plan.pattern}” is added to ${plan.file}, and the file is removed from the index (kept on disk). Committing records its deletion from the repository.`
      : `“${plan.pattern}” is added to ${plan.file}, and the files it covers are removed from the index (kept on disk). Committing records their deletion from the repository.`,
    detail: plan.tracked.slice(0, 20).join('\n') + (plan.tracked.length > 20 ? `\n… and ${plan.tracked.length - 20} more` : ''),
    confirmLabel: 'Ignore and stop tracking',
  };
}

/**
 * Adds an ignore rule for `path`. `untrack` also removes the covered tracked files from the
 * index (they stay on disk) after a confirmation listing them.
 */
export async function ignorePath(
  repoId: string, path: string, target: IgnoreTarget, opts: { untrack?: boolean; localOnly?: boolean } = {},
): Promise<boolean> {
  const localOnly = !!opts.localOnly;
  let plan: IgnorePlan;
  try {
    plan = await invoke<IgnorePlan>('cmd_ignore_plan', { repoId, path, target, localOnly });
  } catch (e) {
    toastError(e, 'Cannot ignore');
    return false;
  }
  const untrack = !!opts.untrack && plan.tracked.length > 0;
  if (untrack) {
    const ok = await confirm(untrackPrompt(plan));
    if (!ok) return false;
  }
  return mutate(repoId, 'ignore', 'Ignore failed', async () => {
    await invoke('cmd_ignore_path', { repoId, path, target, localOnly, untrack });
    showToast(`Ignored ${plan.pattern}`, 'success', untrack ? `${plan.file} · ${plural(plan.tracked.length, 'file')} no longer tracked` : plan.file);
  });
}

// ── Create, rename, delete ───────────────────────────────────────────────────

/** Repository-relative path typed by the user: forward slashes, no leading `./` or `/`. */
export function normalizeTypedPath(text: string): string {
  return text.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').replace(/\/{2,}/g, '/');
}

export function typedPathError(text: string): string | null {
  const p = normalizeTypedPath(text);
  if (!p) return 'Enter a path';
  if (p.endsWith('/')) return 'Enter a file name, not a folder';
  if (p.split('/').some(s => s === '..' || s === '.' || s.toLowerCase() === '.git')) return 'The path must stay inside the repository';
  if (/^[a-zA-Z]:/.test(p)) return 'Enter a path relative to the repository';
  return null;
}

/** Prompts for a path (prefilled with `folder/`), creates the empty file and opens it in the
 *  external editor when one is chosen in Settings › Tools, else in Gitsu's editor. */
export async function newFile(repoId: string, folder = ''): Promise<boolean> {
  const typed = await promptText({
    title: 'New file',
    label: 'Path, relative to the repository',
    initial: folder ? `${folder.replace(/\/+$/, '')}/` : '',
    placeholder: 'src/new-file.ts',
    confirmLabel: 'Create',
    validate: typedPathError,
  });
  if (!typed) return false;
  let created = '';
  const ok = await mutate(repoId, 'new file', 'Could not create the file', async () => {
    created = await invoke<string>('cmd_create_file', { repoId, path: normalizeTypedPath(typed) });
  });
  if (!ok) return false;
  if (appSettings().external_editor) void openInEditor(repoId, created);
  else void openFileView(repoId, created, 'file', { edit: true });
  return ok;
}

/** Prompts for a new path and moves the file or folder (tracked files are moved in the index too). */
export async function renamePath(repoId: string, path: string): Promise<boolean> {
  const typed = await promptText({
    title: 'Rename or move',
    label: `New path of ${path}`,
    initial: path,
    confirmLabel: 'Rename',
    validate: v => typedPathError(v) ?? (normalizeTypedPath(v) === path ? 'Enter a different path' : null),
  });
  if (!typed) return false;
  const to = normalizeTypedPath(typed);
  return mutate(repoId, 'rename', `Could not rename ${path}`, async () => {
    await invoke('cmd_rename_path', { repoId, from: path, to });
    showToast(`Renamed to ${to}`, 'success');
  });
}

/** True for the backend's "the OS trash refused it" error. */
export function isTrashUnavailable(message: string): boolean {
  return message.startsWith('Cannot move to the trash');
}

/**
 * Confirm of a move to the OS trash: recoverable, so not a danger confirm. Gitsu's Undo does not journal it, so the
 * sentence points at the system trash.
 */
export function trashPrompt(path: string): ConfirmOptions {
  return {
    title: `Move ${path.split('/').pop() || path} to the trash?`,
    message: 'It can be restored from the system trash.',
    confirmLabel: 'Move to trash',
    dangerConfirm: false,
  };
}

/** Moves a file or folder to the OS trash; when that is impossible, offers a permanent delete. */
export async function deletePath(repoId: string, path: string): Promise<boolean> {
  const ok = await confirmDestructive(trashPrompt(path));
  if (!ok) return false;
  let fallback = false;
  const done = await exclusive(repoId, 'delete', async () => {
    try {
      await invoke('cmd_delete_path', { repoId, path });
      showToast(`Moved ${path} to the trash`, 'success');
    } catch (e) {
      if (isTrashUnavailable(errorMessage(e))) fallback = true;
      else toastError(e, `Could not delete ${path}`);
    }
  });
  if (!done || !fallback) return done && !fallback;
  const permanent = await confirm({
    title: 'Delete permanently?',
    message: `${path} cannot be moved to the trash here. Delete it permanently? This cannot be undone.`,
    confirmLabel: 'Delete permanently',
    dangerConfirm: true,
  });
  if (!permanent) return false;
  return mutate(repoId, 'delete', `Could not delete ${path}`, async () => {
    await invoke('cmd_delete_path', { repoId, path, permanent: true });
    showToast(`Deleted ${path}`, 'success');
  });
}

// ── Mode changes ─────────────────────────────────────────────────────────────

/** "+x" / "−x" for a 100644 ↔ 100755 change. */
export function modeBadge(mode: { old: number; new: number }): string {
  return (mode.new & 0o111) !== 0 ? '+x' : '−x';
}

export function modeTitle(mode: { old: number; new: number }): string {
  return `File mode ${mode.old.toString(8)} → ${mode.new.toString(8)} (${(mode.new & 0o111) !== 0 ? 'made executable' : 'no longer executable'})`;
}

export function stageModeChange(repoId: string, path: string, staged: boolean): Promise<boolean> {
  return mutate(repoId, 'staging', `Could not ${staged ? 'unstage' : 'stage'} the mode change`, () =>
    invoke(staged ? 'cmd_unstage_mode_change' : 'cmd_stage_mode_change', { repoId, path }));
}

export async function disableFileMode(repoId: string): Promise<boolean> {
  const ok = await confirm({
    title: 'Set core.fileMode=false?',
    message: 'Git stops comparing the executable bit of files in this repository (its .git/config). Windows file systems have no executable bit, so this is what Git for Windows sets when it creates a repository. Executable bits already committed are kept.',
    confirmLabel: 'Set core.fileMode=false',
  });
  if (!ok) return false;
  return mutate(repoId, 'config', 'Could not change core.fileMode', async () => {
    await invoke('cmd_disable_filemode', { repoId });
    showToast('core.fileMode set to false for this repository', 'success');
  });
}

// ── Restore from a commit ────────────────────────────────────────────────────

export interface RestoreRequest {
  repoId: string;
  /** Revision to read the files from (a SHA, `<sha>^` for the version before a commit). */
  rev: string;
  /** Shown in messages ("abc1234", "before abc1234"). */
  revLabel: string;
  paths: string[];
  /** Path of each file in `rev` when it differs (renamed since). */
  sources?: string[];
}

/**
 * Writes the files as they are in `rev` to the index and the working tree. Files with
 * uncommitted changes are listed and only overwritten after a confirmation.
 */
export async function restoreFiles(req: RestoreRequest): Promise<boolean> {
  const { repoId, rev, revLabel, paths } = req;
  if (!paths.length) return false;
  let dirty: string[];
  try {
    dirty = await invoke<string[]>('cmd_restore_conflicts', { repoId, paths });
  } catch (e) {
    toastError(e, 'Cannot restore');
    return false;
  }
  const what = paths.length === 1 ? paths[0]! : plural(paths.length, 'file');
  const ok = dirty.length
    ? await confirm({
      title: 'Overwrite uncommitted changes?',
      message: `Restoring ${what} from ${revLabel} replaces the uncommitted changes of ${plural(dirty.length, 'file')}. They cannot be recovered, and Undo does not cover this.`,
      detail: dirty.slice(0, 20).join('\n') + (dirty.length > 20 ? `\n… and ${dirty.length - 20} more` : ''),
      confirmLabel: 'Overwrite and restore',
      dangerConfirm: true,
    })
    : await confirmDestructive(restoreFilesPrompt(what, revLabel, paths.length));
  if (!ok) return false;
  return mutate(repoId, 'restore', 'Restore failed', async () => {
    await invoke('cmd_restore_files', { repoId, rev, paths, sources: req.sources ?? null, force: dirty.length > 0 });
    showToast(`Restored ${what} from ${revLabel}`, 'success', 'The change is staged.');
  });
}
