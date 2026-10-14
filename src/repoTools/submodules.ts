// Submodule operations shared by the sidebar and the palette.
import { invoke } from '@tauri-apps/api/core';
import { appSettings, openModal } from '../stores/appStore';
import { runRepoAction } from '../gitActions';
import { confirm } from '../components/ConfirmDialog';
import { toastError } from '../utils/errorHandler';

export interface SubmoduleInfo {
  path: string;
  url: string;
  branch: string;
  sha: string;
  is_initialized: boolean;
  has_changes: boolean;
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
