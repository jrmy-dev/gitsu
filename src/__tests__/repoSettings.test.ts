import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { settingsFromBackend } from '../stores/appStore';
import { DEFAULT_REPO_SETTINGS, resolveRepoSettings } from '../stores/repoSettings';
import { withoutHidden } from '../utils/repoManagement';

describe('repository settings resolution', () => {
  const global = settingsFromBackend({ skip_hooks_by_default: true, pull_mode: 'rebase', gpg_sign_commits: true, gpg_sign_tags: false }, null);

  it('follows the global settings and the built-in defaults when nothing is set', () => {
    expect(resolveRepoSettings(global, DEFAULT_REPO_SETTINGS)).toEqual({
      skip_hooks_by_default: true,
      pull_mode: 'rebase',
      gpg_sign_commits: true,
      gpg_sign_tags: false,
      lfs_auto_pull: true,
      auto_update_submodules: false,
      fetch_submodules: false,
      conflict_targets: [],
    });
  });

  it('lets repository values win, including false', () => {
    const repo = {
      ...DEFAULT_REPO_SETTINGS,
      skip_hooks: false,
      pull_mode: 'ff-only' as const,
      sign_commits: false,
      sign_tags: true,
      lfs_auto_pull: false,
      auto_update_submodules: true,
      fetch_submodules: false,
      conflict_targets: ['release/2.0'],
    };
    expect(resolveRepoSettings(global, repo)).toEqual({
      skip_hooks_by_default: false,
      pull_mode: 'ff-only',
      gpg_sign_commits: false,
      gpg_sign_tags: true,
      lfs_auto_pull: false,
      auto_update_submodules: true,
      fetch_submodules: false,
      conflict_targets: ['release/2.0'],
    });
  });

  it('uses the global submodule and conflict prediction settings as fallbacks', () => {
    const g = settingsFromBackend({ submodule_auto_update: true, submodule_fetch_recursive: true, conflict_prediction_targets: 'main, develop' }, null);
    const r = resolveRepoSettings(g, DEFAULT_REPO_SETTINGS);
    expect([r.auto_update_submodules, r.fetch_submodules, r.conflict_targets]).toEqual([true, true, ['main', 'develop']]);
    const own = resolveRepoSettings(g, { ...DEFAULT_REPO_SETTINGS, auto_update_submodules: false, conflict_targets: ['trunk'] });
    expect([own.auto_update_submodules, own.fetch_submodules, own.conflict_targets]).toEqual([false, true, ['trunk']]);
  });
});

describe('hidden repositories', () => {
  it('leaves out hidden paths, compared like the rest of the library', () => {
    const list = [{ path: 'C:\\Code\\App', name: 'App' }, { path: '/home/me/lib', name: 'lib' }];
    expect(withoutHidden(list, new Set(['c:/code/app']))).toEqual([list[1]]);
    expect(withoutHidden(list, new Set())).toBe(list);
  });
});
