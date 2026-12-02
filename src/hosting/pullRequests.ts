// Pull request operations shared by the pull request panel, the view, the sidebar and the launchpad.
import { invoke } from '@tauri-apps/api/core';
import { closeModal, openModal, setPrPanelOpen } from '../stores/appStore';
import { getActiveRepo, openRepos } from '../stores/repoStore';
import { runRepoAction } from '../gitActions';
import { revealCommitInGraph } from '../components/graph/graphStore';
import { openWorktreeTab } from '../repoTools/worktrees';
import { showToast } from '../components/Toast';
import { toastError } from '../utils/errorHandler';
import { suggestWorktreePath } from '../utils/repoTools';
import { localBranchForPr, prCheckoutSource, prNoun, prRef, type PrDetail } from '../utils/hosting';
import type { RemoteRepoRef } from '../utils/shellUtils';

export interface PrViewProps {
  repoId: string;
  remote: RemoteRepoRef;
  number: number;
}

export function openPullRequest(props: PrViewProps): void {
  setPrPanelOpen(false);
  openModal('pr-view', props);
}

/**
 * Fetches the pull request's head branch into a local branch and checks it out, or opens it in
 * a new worktree next to the repository (its tab opens). Forks are added as a remote.
 */
export async function checkoutPullRequest(repoId: string, remote: RemoteRepoRef, detail: PrDetail, worktree: boolean): Promise<boolean> {
  const repo = openRepos().find(r => r.id === repoId) ?? getActiveRepo();
  const local = localBranchForPr(detail.pr.head_branch, detail.is_fork, detail.head_owner, detail.pr.number);
  const source = prCheckoutSource(detail, remote.provider, remote.remoteName ?? 'origin');
  const path = worktree && repo ? suggestWorktreePath(repo.path, local) : null;
  const ok = await runRepoAction(
    repoId,
    () => invoke<string>('cmd_checkout_pr', { repoId, source, local, worktree: path, interactive: true }),
    worktree ? `Opened ${local} in a new worktree` : `Checked out ${local}`,
    worktree ? 'Could not open the worktree' : `Could not check out the ${prNoun(remote.provider)}`,
  );
  if (ok && path) await openWorktreeTab(path);
  return ok;
}

/** What `cmd_fetch_pr_head` returns (backend `PrHeadFetch`). */
export interface PrHeadFetch { head: string; merge_base: string | null }

/**
 * Fetches the pull request's head when it is not local yet, then selects it in the graph, or
 * (`compare`) opens the compare view of its changes: merge base ... head.
 */
export async function viewPullRequestInGraph(
  repoId: string, remote: RemoteRepoRef, detail: PrDetail, compare: boolean,
): Promise<void> {
  let fetched: PrHeadFetch;
  try {
    fetched = await invoke<PrHeadFetch>('cmd_fetch_pr_head', {
      repoId,
      source: prCheckoutSource(detail, remote.provider, remote.remoteName ?? 'origin'),
      baseSha: detail.base_sha,
      headSha: detail.pr.head_sha,
      interactive: true,
    });
  } catch (e) {
    toastError(e, `Could not fetch the ${prNoun(remote.provider)}`);
    return;
  }
  closeModal();
  if (compare) {
    const base = fetched.merge_base ?? detail.base_sha;
    if (!base) {
      showToast(`No base commit for ${prRef(remote.provider, detail.pr.number)}`, 'info', 'The base branch could not be found locally.');
      return;
    }
    openModal('compare', { base, target: fetched.head });
    return;
  }
  if (!(await revealCommitInGraph(fetched.head))) {
    showToast(`${prRef(remote.provider, detail.pr.number)} is not in the graph`, 'info', 'Its head is fetched: check the branch out to see it.');
  }
}
