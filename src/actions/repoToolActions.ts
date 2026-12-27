// Palette actions of the worktree, submodule, GitFlow, sparse checkout and automated bisect tools.
import { invoke } from '@tauri-apps/api/core';
import type { AppAction } from './registry';
import { openModal } from '../stores/appStore';
import { activeRepoId, bisect, getActiveRepo, selectedCommitSha } from '../stores/repoStore';
import { isRepoBusy, runRepoAction } from '../gitActions';
import { asCommitSha } from '../components/graph/graphStore';
import { createWorktreeFrom, repairWorktrees } from '../repoTools/worktrees';
import { commitSubmodulePointers, confirmUpdateSubmodules, openSubmoduleSettings, requestAddSubmodule } from '../repoTools/submodules';
import {
  abortFlow, continueFlow, gitflowStatus, requestGitflowFinish, requestGitflowInit, requestGitflowStart,
} from '../repoTools/gitflow';
import { bisectRun, cancelBisectRun } from '../repoTools/bisectRun';
import { hasCommits } from '../stores/headStore';
import { showToast } from '../components/Toast';

function ready(): true | string {
  const r = getActiveRepo();
  if (!r) return 'Open a repository first';
  if (r.missing) return 'The repository folder was not found';
  return isRepoBusy(r.id) ? 'Another operation is in progress' : true;
}

function flowReady(): true | string {
  const r = ready();
  if (r !== true) return r;
  return gitflowStatus()?.initialized ? true : 'GitFlow is not initialized in this repository';
}

const withRepo = (fn: (repoId: string) => unknown) => () => { const id = activeRepoId(); if (id) void fn(id); };

/**
 * False (after a toast) when the repository has no submodule: `git submodule update` succeeds on an empty set and
 * would report "Submodules updated". No store knows the count, so it is asked at run time; a failed query lets the run go on.
 */
async function hasSubmodules(id: string): Promise<boolean> {
  const subs = await invoke<unknown[]>('cmd_list_submodules', { repoId: id }).catch(() => null);
  if (subs && subs.length === 0) { showToast('No submodules', 'info', 'This repository has no submodules.'); return false; }
  return true;
}

const R = { needsRepo: true } as const;

export const REPO_TOOL_ACTIONS: AppAction[] = [
  // Worktrees
  { id: 'worktree.fromCommit', title: 'Create worktree from selected commit…', category: 'Repository', keywords: ['worktree', 'checkout', 'detached'], ...R, enabled: ready,
    run: () => createWorktreeFrom(asCommitSha(selectedCommitSha()) ?? 'HEAD') },
  { id: 'worktree.repair', title: 'Repair worktrees', category: 'Repository', keywords: ['worktree', 'moved', 'fix links'], ...R, enabled: ready, run: withRepo(repairWorktrees) },

  // Submodules
  { id: 'submodule.add', title: 'Add submodule…', category: 'Repository', keywords: ['submodule', 'gitmodules'], ...R, enabled: ready, run: requestAddSubmodule },
  { id: 'submodule.updateAll', title: 'Update all submodules', category: 'Repository', keywords: ['submodule', 'init', 'recursive'], ...R, enabled: ready,
    run: withRepo(async id => {
      if (!(await hasSubmodules(id))) return;
      if (!(await confirmUpdateSubmodules(id, null))) return;
      await runRepoAction(id, () => invoke('cmd_update_submodules', { repoId: id, path: null, recursive: true, init: true }), 'Submodules updated', 'Submodule update failed');
    }) },
  { id: 'submodule.commitPointers', title: 'Commit submodule pointer changes', category: 'Repository', keywords: ['submodule', 'gitlink', 'pointer', 'stage', 'bump'], ...R, enabled: ready,
    run: withRepo(async id => { if (await hasSubmodules(id)) await commitSubmodulePointers(id); }) },
  { id: 'submodule.settings', title: 'Submodule settings…', category: 'Repository', keywords: ['submodule', 'auto update', 'fetch recursive'], ...R, enabled: ready, run: openSubmoduleSettings },

  // Sparse checkout
  { id: 'sparseCheckout', title: 'Sparse checkout…', category: 'Repository', keywords: ['sparse', 'cone', 'partial', 'monorepo'], ...R, enabled: ready, run: () => openModal('sparse-checkout') },

  // GitFlow
  // One dialog, named for what it does now: set GitFlow up, or change its branch names once set up.
  { id: 'gitflow.init', title: 'GitFlow: Initialize…', category: 'Branch', keywords: ['gitflow', 'git flow', 'develop', 'prefix', 'setup'], ...R,
    // GitFlow creates develop from the current commit: an unborn branch has none yet (the toolbar's rule).
    hidden: () => !!gitflowStatus()?.initialized,
    enabled: () => { const r = ready(); return r === true && hasCommits() === false ? 'Create the first commit first' : r; },
    run: requestGitflowInit },
  { id: 'gitflow.settings', title: 'GitFlow: Settings…', category: 'Branch', keywords: ['gitflow', 'git flow', 'develop', 'prefix'], ...R,
    hidden: () => !gitflowStatus()?.initialized, enabled: ready, run: requestGitflowInit },
  ...(['feature', 'release', 'hotfix'] as const).map((kind): AppAction => ({
    id: `gitflow.start.${kind}`, title: `GitFlow: Start ${kind}…`, category: 'Branch', keywords: ['gitflow', 'git flow', kind], ...R,
    hidden: () => !gitflowStatus()?.initialized, enabled: flowReady,
    run: () => requestGitflowStart(kind),
  })),
  { id: 'gitflow.finish', title: 'GitFlow: Finish current branch…', category: 'Branch', keywords: ['gitflow', 'git flow', 'merge', 'tag'], ...R,
    hidden: () => !gitflowStatus()?.initialized,
    enabled: () => {
      const r = flowReady();
      if (r !== true) return r;
      const cur = gitflowStatus()?.current;
      return cur && cur.kind !== 'support' ? true : 'The checked-out branch is not a feature, release or hotfix';
    },
    run: () => { const cur = gitflowStatus()?.current; if (cur) requestGitflowFinish(cur.kind, cur.name); } },
  { id: 'gitflow.continue', title: 'GitFlow: Continue paused finish', category: 'Branch', keywords: ['gitflow', 'resume', 'conflicts'], ...R,
    hidden: () => !gitflowStatus()?.pending, enabled: ready, run: withRepo(continueFlow) },
  { id: 'gitflow.abort', title: 'GitFlow: Abandon paused finish', category: 'Branch', keywords: ['gitflow', 'abort'], ...R,
    hidden: () => !gitflowStatus()?.pending, enabled: ready, run: withRepo(abortFlow) },

  // Automated bisect
  { id: 'bisect.run', title: 'Bisect: Run a test command automatically…', category: 'Branch', keywords: ['bisect run', 'script', 'test'], ...R,
    enabled: () => (bisect().active ? ready() : 'Start a bisect first'), run: () => openModal('bisect-run') },
  { id: 'bisect.cancelRun', title: 'Bisect: Cancel the running command', category: 'Branch', keywords: ['bisect run', 'stop'], ...R,
    enabled: () => (bisectRun()?.running ? true : 'No bisect command is running'), run: () => { void cancelBisectRun(); } },
];
