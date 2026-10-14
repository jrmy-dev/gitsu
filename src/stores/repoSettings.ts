// Per-repository settings (Repository settings dialog): overrides of the global settings kept
// by the backend in `repo_settings/<hash>.json`. Resolution: repository value, else global
// setting, else built-in default — the same order as `repo_prefs.rs`.

import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { appSettings, type AppSettings, type PullMode } from './appStore';
import { parseTargets } from '../utils/conflictPrediction';

export interface RepoSettings {
  skip_hooks: boolean | null;
  /** Commit template file (absolute, `~/…` or relative to the working tree); replaces `commit.template`. */
  commit_template: string | null;
  /** Update initialized submodules after a checkout or pull. */
  auto_update_submodules: boolean | null;
  /** Fetch initialized submodules after a fetch. */
  fetch_submodules: boolean | null;
  lfs_auto_pull: boolean | null;
  pull_mode: PullMode | null;
  /** Branches conflict prediction compares with; empty: Settings' target branches. */
  conflict_targets: string[];
  sign_commits: boolean | null;
  sign_tags: boolean | null;
  hidden: boolean;
}

export const DEFAULT_REPO_SETTINGS: RepoSettings = {
  skip_hooks: null,
  commit_template: null,
  auto_update_submodules: null,
  fetch_submodules: null,
  lfs_auto_pull: null,
  pull_mode: null,
  conflict_targets: [],
  sign_commits: null,
  sign_tags: null,
  hidden: false,
};

export interface EffectiveSettings {
  skip_hooks_by_default: boolean;
  pull_mode: PullMode;
  gpg_sign_commits: boolean;
  gpg_sign_tags: boolean;
  lfs_auto_pull: boolean;
  auto_update_submodules: boolean;
  fetch_submodules: boolean;
  /** Empty: the remote's default branch (decided by the backend). */
  conflict_targets: string[];
}

/** Pure resolution (exported for tests). */
export function resolveRepoSettings(global: AppSettings, repo: RepoSettings): EffectiveSettings {
  return {
    skip_hooks_by_default: repo.skip_hooks ?? global.skip_hooks_by_default,
    pull_mode: repo.pull_mode ?? global.pull_mode,
    gpg_sign_commits: repo.sign_commits ?? global.gpg_sign_commits,
    gpg_sign_tags: repo.sign_tags ?? global.gpg_sign_tags,
    lfs_auto_pull: repo.lfs_auto_pull ?? true,
    auto_update_submodules: repo.auto_update_submodules ?? global.submodule_auto_update,
    fetch_submodules: repo.fetch_submodules ?? global.submodule_fetch_recursive,
    conflict_targets: repo.conflict_targets.length ? repo.conflict_targets : parseTargets(global.conflict_prediction_targets),
  };
}

const [byRepo, setByRepo] = createSignal<Record<string, RepoSettings>>({});

export function repoSettingsOf(repoId: string | null | undefined): RepoSettings {
  return (repoId && byRepo()[repoId]) || DEFAULT_REPO_SETTINGS;
}

/** Reactive: the settings that apply in `repoId` (global ones when it has none loaded). */
export function effectiveSettings(repoId: string | null | undefined): EffectiveSettings {
  return resolveRepoSettings(appSettings(), repoSettingsOf(repoId));
}

export async function loadRepoSettings(repoId: string): Promise<RepoSettings> {
  const s = await invoke<RepoSettings>('cmd_get_repo_settings', { repoId });
  setByRepo(m => ({ ...m, [repoId]: s }));
  return s;
}

export async function saveRepoSettings(repoId: string, settings: RepoSettings): Promise<RepoSettings> {
  const saved = await invoke<RepoSettings>('cmd_set_repo_settings', { repoId, settings });
  setByRepo(m => ({ ...m, [repoId]: saved }));
  return saved;
}
