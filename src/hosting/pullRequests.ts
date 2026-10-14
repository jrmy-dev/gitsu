// Pull request operations shared by the pull request panel, the view, the sidebar and the launchpad.
import { invoke } from '@tauri-apps/api/core';
import { closeModal, openModal, setPrPanelOpen } from '../stores/appStore';
import { getActiveRepo, openRepos } from '../stores/repoStore';
import { runRepoAction } from '../gitActions';
import { revealCommitInGraph } from '../components/graph/graphStore';
import { openWorktreeTab } from '../repoTools/worktrees';
import { showToast } from '../components/Toast';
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

/** Selects the head commit in the graph (it must be fetched), optionally comparing base and head. */
export async function viewPullRequestInGraph(detail: PrDetail, provider: RemoteRepoRef['provider'], compare: boolean): Promise<void> {
  const head = detail.pr.head_sha;
  if (!head) return;
  closeModal();
  if (!(await revealCommitInGraph(head))) {
    showToast(`${prRef(provider, detail.pr.number)} is not in the graph`, 'info', 'Check it out (or fetch its remote) first.');
    return;
  }
  if (compare && detail.base_sha) openModal('compare', { base: detail.base_sha, target: head });
}
