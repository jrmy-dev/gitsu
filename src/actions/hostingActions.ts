// Palette actions of the hosting integrations (issues, pull requests).
import type { AppAction } from './registry';
import { activeRepoId, getActiveRepo } from '../stores/repoStore';
import { openIssues } from '../hosting/issues';
import { openPipelines } from '../hosting/pipelines';
import { openPullRequest } from '../hosting/pullRequests';
import { branchPr, pillRemote } from '../stores/branchPrStore';
import { showToast } from '../components/Toast';
import { openModal, setPrPanelOpen } from '../stores/appStore';
import { activeRemotes, noApiRemote, noRemoteReason } from '../stores/remotesStore';
import { linkUnavailableReason } from '../utils/remotes';
import { parseRemoteUrl } from '../utils/shellUtils';
import { ensureProviderHosts, providerHosts } from '../stores/hostingStore';

function ready(): true | string {
  const r = getActiveRepo();
  if (!r) return 'Open a repository first';
  return r.missing ? 'The repository folder was not found' : true;
}

/** ready, and a remote on a hosting service: without one these commands could only fail with a toast saying so. */
function hostedReady(): true | string {
  const ok = ready();
  if (ok !== true) return ok;
  const remotes = activeRemotes();
  return noRemoteReason() ?? (remotes && linkUnavailableReason(remotes, null)) ?? true;
}

/**
 * hostedReady, and a remote the hosting API can talk to (GitHub, GitLab, Bitbucket or a connected server).
 * Web links work on more hosts than the API does: a remote can be "hosted" and still fail every API command.
 */
function apiReady(): true | string {
  const ok = hostedReady();
  if (ok !== true) return ok;
  // Connected servers are known once their list is loaded: reading the signal re-runs this check then.
  void ensureProviderHosts();
  providerHosts();
  // Remotes not known yet (loading or failed): stay enabled, as hostedReady does; the run reports a real failure.
  const remotes = activeRemotes();
  return !remotes || remotes.some(r => parseRemoteUrl(r.url)) || 'No GitHub, GitLab or Bitbucket remote';
}

/** apiReady, and a GitHub or GitLab remote: pipelines read GitHub Actions and GitLab CI only. */
function pipelinesReady(): true | string {
  const ok = apiReady();
  if (ok !== true) return ok;
  const remotes = activeRemotes();
  return !remotes || remotes.some(r => { const p = parseRemoteUrl(r.url)?.provider; return p === 'github' || p === 'gitlab'; })
    || 'Pipelines are available for GitHub and GitLab';
}

/** apiReady, and the current branch has a pull request to open. */
function branchPrReady(): true | string {
  const ok = apiReady();
  if (ok !== true) return ok;
  const branch = getActiveRepo()?.branch;
  return branch && branchPr(branch) ? true : 'No pull request for this branch';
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
  { id: 'hosting.launchpad.wip', title: 'Launchpad: Work in progress…', category: 'Remote', keywords: ['work in progress', 'wip', 'uncommitted', 'unpushed', 'launchpad', 'repositories'], run: () => { setPrPanelOpen(false); openModal('launchpad', { tab: 'wip' }); } },
  { id: 'hosting.issues', title: 'Issues…', category: 'Remote', keywords: ['issue', 'bug', 'ticket', 'github', 'gitlab', 'bitbucket'], needsRepo: true, hidden: noApiRemote, enabled: apiReady, run: () => openIssues() },
  { id: 'hosting.pipelines', title: 'Pipelines…', category: 'Remote', keywords: ['pipeline', 'ci', 'actions', 'workflow', 'build', 'jobs', 'logs', 'github', 'gitlab'], needsRepo: true, hidden: noApiRemote, enabled: pipelinesReady, run: () => openPipelines() },
  { id: 'hosting.pipelines.branch', title: 'Pipelines of the current branch…', category: 'Remote', keywords: ['pipeline', 'ci', 'actions', 'build', 'branch'], needsRepo: true, hidden: noApiRemote, enabled: pipelinesReady, run: () => openPipelines({ branch: getActiveRepo()?.branch ?? undefined }) },
  { id: 'hosting.newIssue', title: 'New issue…', category: 'Remote', keywords: ['issue', 'create', 'bug', 'report'], needsRepo: true, hidden: noApiRemote, enabled: apiReady, run: () => openIssues({ create: true }) },
  { id: 'hosting.branchPr', title: "Open the current branch's pull request", category: 'Remote', keywords: ['pull request', 'merge request', 'pr', 'mr', 'review'], needsRepo: true, hidden: noApiRemote, enabled: branchPrReady, run: openBranchPr },
];
