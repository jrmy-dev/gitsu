// Palette actions of the hosting integrations (issues, pull requests).
import type { AppAction } from './registry';
import { activeRepoId, getActiveRepo } from '../stores/repoStore';
import { openIssues } from '../hosting/issues';
import { openPipelines } from '../hosting/pipelines';
import { openPullRequest } from '../hosting/pullRequests';
import { branchPr, pillRemote } from '../stores/branchPrStore';
import { showToast } from '../components/Toast';
import { openModal, setPrPanelOpen } from '../stores/appStore';

function ready(): true | string {
  const r = getActiveRepo();
  if (!r) return 'Open a repository first';
  return r.missing ? 'The repository folder was not found' : true;
}

function openBranchPr(): void {
  const branch = getActiveRepo()?.branch;
  const pr = branch ? branchPr(branch) : null;
  const src = pillRemote();
  if (!pr || !src || src.repoId !== activeRepoId()) {
    showToast('No pull request for this branch', 'info', branch ? `None found for ${branch}.` : undefined);
    return;
  }
  openPullRequest({ repoId: src.repoId, remote: src.remote, number: pr.number });
}

export const HOSTING_ACTIONS: AppAction[] = [
  { id: 'hosting.launchpad', title: 'Launchpad…', category: 'Remote', keywords: ['launchpad', 'my pull requests', 'my issues', 'review', 'inbox', 'dashboard'], run: () => { setPrPanelOpen(false); openModal('launchpad'); } },
  { id: 'hosting.launchpad.wip', title: 'Launchpad: work in progress…', category: 'Remote', keywords: ['work in progress', 'wip', 'uncommitted', 'unpushed', 'launchpad', 'repositories'], run: () => { setPrPanelOpen(false); openModal('launchpad', { tab: 'wip' }); } },
  { id: 'hosting.issues', title: 'Issues…', category: 'Remote', keywords: ['issue', 'bug', 'ticket', 'github', 'gitlab', 'bitbucket'], needsRepo: true, enabled: ready, run: () => openIssues() },
  { id: 'hosting.pipelines', title: 'Pipelines…', category: 'Remote', keywords: ['pipeline', 'ci', 'actions', 'workflow', 'build', 'jobs', 'logs', 'github', 'gitlab'], needsRepo: true, enabled: ready, run: () => openPipelines() },
  { id: 'hosting.pipelines.branch', title: 'Pipelines of the current branch…', category: 'Remote', keywords: ['pipeline', 'ci', 'actions', 'build', 'branch'], needsRepo: true, enabled: ready, run: () => openPipelines({ branch: getActiveRepo()?.branch ?? undefined }) },
  { id: 'hosting.newIssue', title: 'New issue…', category: 'Remote', keywords: ['issue', 'create', 'bug', 'report'], needsRepo: true, enabled: ready, run: () => openIssues({ create: true }) },
  { id: 'hosting.branchPr', title: "Open the current branch's pull request", category: 'Remote', keywords: ['pull request', 'merge request', 'pr', 'mr', 'review'], needsRepo: true, enabled: ready, run: openBranchPr },
];
