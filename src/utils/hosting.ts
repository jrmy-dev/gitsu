// Pure helpers and types of the hosting integrations (pull request view, issues, launchpad).
import type { BranchInfo, CommitStatus, PR, StatusState } from '../types';
import type { HostedProvider, RemoteRepoRef } from './shellUtils';

/** A repository on a connected account, as the backend's `RepoTarget` takes it. */
export interface RepoTarget {
  provider: HostedProvider;
  host: string | null;
  owner: string;
  name: string;
}

export function repoTarget(remote: RemoteRepoRef): RepoTarget {
  return { provider: remote.provider, host: remote.host ?? null, owner: remote.owner, name: remote.name };
}

export const PROVIDER_LABEL: Record<HostedProvider, string> = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket' };

/** "Pull request" or GitLab's "merge request". */
export function prNoun(provider: HostedProvider): string {
  return provider === 'gitlab' ? 'merge request' : 'pull request';
}

/** `#12` (GitHub, Bitbucket) or `!12` (GitLab). */
export function prRef(provider: HostedProvider, n: number): string {
  return `${provider === 'gitlab' ? '!' : '#'}${n}`;
}

export interface PrReviewer { login: string; state: 'approved' | 'changes_requested' | 'commented' | 'pending' | 'dismissed' | string }
export interface PrComment { id: string; author: string; body: string; created_at: number }
export interface PrThread {
  id: string;
  path: string | null;
  line: number | null;
  /** First line of a multi-line comment. */
  start_line?: number | null;
  /** The commented code changed since (line positions no longer apply). */
  outdated?: boolean;
  /** Head commit the comment was made on (GitLab): `line` refers to that version. */
  commit?: string | null;
  /** The comment is on a removed line (`line` numbers the old file). */
  old_side?: boolean;
  resolved: boolean;
  comments: PrComment[];
}
export interface PrCheck { name: string; state: StatusState; description: string | null; url: string | null }

export interface PrDetail {
  pr: PR;
  base_sha: string | null;
  head_clone_url: string | null;
  head_owner: string | null;
  is_fork: boolean;
  mergeable: boolean | null;
  /** A real merge conflict. */
  has_conflicts?: boolean;
  /** Why it is not mergeable when that is not a conflict. */
  merge_blocker?: string | null;
  merge_methods: string[];
  milestone: string | null;
  reviewers: PrReviewer[];
  comments: PrComment[];
  threads: PrThread[];
  checks: PrCheck[];
  checks_state: StatusState;
  node_id: string | null;
  /** Parts that could not be loaded or were cut. */
  warnings: string[];
}

export const REVIEW_STATE_LABEL: Record<string, string> = {
  approved: 'Approved',
  changes_requested: 'Changes requested',
  commented: 'Commented',
  pending: 'Review requested',
  dismissed: 'Dismissed',
};

export const MERGE_METHOD_LABEL: Record<string, string> = {
  merge: 'Merge commit',
  squash: 'Squash and merge',
  rebase: 'Rebase and merge',
};

/** The local branch a pull request is checked out into: its own name, prefixed by the fork owner for forks. */
/**
 * The local branch a pull request is checked out into: its own name; prefixed by the fork
 * owner for forks; `pr-<n>-<branch>` when the fork is gone (its name could be any branch here).
 */
export function localBranchForPr(headBranch: string, isFork: boolean, headOwner: string | null, number: number): string {
  if (!isFork) return headBranch;
  if (!headOwner) return `pr-${number}-${headBranch}`;
  const owner = headOwner.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'fork';
  return `${owner}-${headBranch}`;
}

/** What `cmd_checkout_pr` fetches (backend `PrSource`). */
export interface PrSource {
  base_remote: string;
  pr_ref: string | null;
  fork: [string, string] | null;
  same_repo: boolean;
  branch: string;
  number: number;
}

/**
 * The head as the service keeps it (`refs/pull/<n>/head`, `refs/merge-requests/<n>/head`; none on
 * Bitbucket), the fork as a remote when it still exists, the base remote's branch otherwise.
 */
export function prCheckoutSource(
  detail: Pick<PrDetail, 'is_fork' | 'head_owner' | 'head_clone_url'> & { pr: Pick<PR, 'number' | 'head_branch'> },
  provider: HostedProvider,
  baseRemote: string,
): PrSource {
  const n = detail.pr.number;
  const prRef = provider === 'github' ? `refs/pull/${n}/head` : provider === 'gitlab' ? `refs/merge-requests/${n}/head` : null;
  const fork: [string, string] | null = detail.is_fork && detail.head_clone_url ? [detail.head_owner ?? 'fork', detail.head_clone_url] : null;
  return { base_remote: baseRemote, pr_ref: prRef, fork, same_repo: !detail.is_fork, branch: detail.pr.head_branch, number: n };
}

export function statusClass(state: StatusState | null | undefined): string {
  switch (state) {
    case 'Success': return 'ok';
    case 'Failure': return 'fail';
    case 'Pending': return 'pending';
    default: return 'unknown';
  }
}

export function statusLabel(state: StatusState | null | undefined): string {
  switch (state) {
    case 'Success': return 'Checks passed';
    case 'Failure': return 'Checks failed';
    case 'Pending': return 'Checks running';
    default: return 'No checks';
  }
}

/** Verb phrase of the pull request header: the sentence follows the state, not always "wants to merge". */
export function prActionPhrase(state: PR['state']): string {
  switch (state) {
    case 'Merged': return 'merged';
    case 'Closed': return 'proposed merging';
    default: return 'wants to merge';
  }
}

type MergeFacts = { mergeable: boolean | null; has_conflicts?: boolean; merge_blocker?: string | null };

/** Why Merge is unavailable (null when it can be attempted): drafts and real conflicts only. */
export function mergeBlockReason(pr: { state: PR['state'] }, detail: MergeFacts, noun = 'pull request'): string | null {
  if (pr.state === 'Draft') return `Mark this ${noun} ready for review before merging.`;
  if (detail.has_conflicts) return `This ${noun} has merge conflicts: resolve them first.`;
  return null;
}

/** Warning for a pull request the service does not consider mergeable yet, without a conflict; Merge stays enabled. */
export function mergeBlockerNotice(detail: MergeFacts): string | null {
  if (detail.has_conflicts || detail.mergeable !== false) return null;
  return `Not mergeable yet. ${detail.merge_blocker ?? 'The rules of the repository do not allow it yet.'} You can still try.`;
}

const withoutRemote = (name: string) => name.replace(/^[^/]+\//, '');

/** Local and remote branch names (remote prefix removed) offered by the pull request form. */
export function prBranchChoices(branches: Pick<BranchInfo, 'name' | 'is_local'>[]): string[] {
  return [...new Set(branches.filter(b => !b.name.endsWith('/HEAD')).map(b => (b.is_local ? b.name : withoutRemote(b.name))))];
}

/** Whether a branch with this name exists on a remote. */
export function isBranchPushed(branches: Pick<BranchInfo, 'name' | 'is_local'>[], head: string): boolean {
  const name = head.trim();
  return !!name && branches.some(b => !b.is_local && withoutRemote(b.name) === name);
}

/** Warning shown next to the Merge button; merging stays possible. Not shown beside a blocker notice, which already says it. */
export function mergeChecksWarning(state: StatusState | null | undefined): string | null {
  // Only the consequence: the header status and the Checks list already say the checks failed.
  if (state === 'Failure') return 'You can still merge: the changes that failed the checks land in the base branch.';
  if (state === 'Pending') return 'Checks are still running.';
  return null;
}

export function combinedStatus(s: CommitStatus | null | undefined): StatusState {
  return s?.state ?? 'Unknown';
}

/**
 * The repository's default branch: what origin/HEAD points to, else the configured default
 * branch, else main/master when they exist.
 */
export function defaultBaseBranch(branches: BranchInfo[], configured: string): string {
  const remoteHead = branches.find(b => !b.is_local && b.name === 'origin/HEAD');
  if (remoteHead) {
    const twin = branches.find(b => !b.is_local && b.name.startsWith('origin/') && b.name !== 'origin/HEAD' && b.target_sha === remoteHead.target_sha
      && (b.name === `origin/${configured}` || b.name === 'origin/main' || b.name === 'origin/master'))
      ?? branches.find(b => !b.is_local && b.name.startsWith('origin/') && b.name !== 'origin/HEAD' && b.target_sha === remoteHead.target_sha);
    if (twin) return twin.name.slice('origin/'.length);
  }
  const names = new Set(branches.map(b => (b.is_local ? b.name : b.name.replace(/^[^/]+\//, ''))));
  if (configured && names.has(configured)) return configured;
  if (names.has('main')) return 'main';
  if (names.has('master')) return 'master';
  return configured || 'main';
}

export interface UserRef { id: string; login: string; name?: string | null }
export interface PrTemplate { name: string; path: string; body: string }
export interface RepoMetadata {
  users: UserRef[];
  labels: { name: string; color: string | null }[];
  milestones: { id: number; title: string }[];
}

/** Label of a template in the picker: its name, with the folder when names repeat. */
export function templateLabel(t: PrTemplate, all: PrTemplate[]): string {
  return all.filter(o => o.name === t.name).length > 1 ? `${t.name} (${t.path})` : t.name;
}

/**
 * The description after picking a template: the template when the description is empty or is
 * still another template untouched; null when the user typed something (ask before replacing).
 */
export function applyTemplate(current: string, template: PrTemplate, templates: PrTemplate[]): string | null {
  const now = current.trim();
  if (!now || templates.some(t => t.body.trim() === now)) return template.body;
  return null;
}

export function toggleIn<T>(list: T[], item: T, same: (a: T, b: T) => boolean = (a, b) => a === b): T[] {
  return list.some(x => same(x, item)) ? list.filter(x => !same(x, item)) : [...list, item];
}

export type PrScope = 'all' | 'mine' | 'review' | 'assigned';
export type PrStateFilter = 'open' | 'closed' | 'merged' | 'all';

/** Pull requests matching the scope (relative to `me`, the account's login) and the search text. */
export function filterPrs(prs: PR[], opts: { scope: PrScope; query: string; me: string | null }): PR[] {
  const me = opts.me?.toLowerCase() ?? null;
  const words = opts.query.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (list: string[]) => !!me && list.some(l => l.toLowerCase() === me);
  return prs.filter(pr => {
    if (opts.scope === 'mine' && !(me && (pr.author_login || pr.author).toLowerCase() === me)) return false;
    if (opts.scope === 'review' && !has(pr.reviewers)) return false;
    if (opts.scope === 'assigned' && !has(pr.assignees)) return false;
    if (!words.length) return true;
    const text = `#${pr.number} !${pr.number} ${pr.title} ${pr.head_branch} ${pr.base_branch} ${pr.author} ${pr.author_login} ${pr.labels.join(' ')}`.toLowerCase();
    return words.every(w => text.includes(w));
  });
}

export interface BranchPr {
  branch: string;
  number: number;
  state: PR['state'];
  title: string;
  url: string;
  checks: StatusState | null;
}

/** Branch name a graph ref group stands for: the local branch, else the remote branch without its remote. */
export function branchOfRefGroup(g: { kind: string; local?: string; remotes: string[] }): string | null {
  if (g.kind !== 'branch' && g.kind !== 'remote') return null;
  if (g.local) return g.local;
  const first = g.remotes[0];
  const slash = first?.indexOf('/') ?? -1;
  return first && slash > 0 ? first.slice(slash + 1) : null;
}

/** Pills reload from the service after a fetch (the backend cache answers in between). */
export function pillReload(prev: { repoId: string | null; lastFetch: number | null } | null, next: { repoId: string | null; lastFetch: number | null }): 'none' | 'cached' | 'refresh' {
  if (!next.repoId) return 'none';
  if (!prev || prev.repoId !== next.repoId) return 'cached';
  return prev.lastFetch !== next.lastFetch && next.lastFetch !== null ? 'refresh' : 'none';
}

export interface Issue {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  author: string;
  assignees: string[];
  labels: string[];
  milestone: string | null;
  comments: number;
  url: string;
  created_at: number;
  updated_at: number;
  repo: string | null;
}

export interface IssueDetail { issue: Issue; comments: PrComment[]; warnings: string[] }

/** One page of `cmd_list_issues`; `has_more` follows the service's pages, not the issues kept.
 *  `page`: the last service page read. */
export interface IssuePage { issues: Issue[]; has_more: boolean; page: number }

/** The list is sorted by update time: an issue updated between two loads shifts the pages, so
 *  the next page can repeat issues already shown. */
export function appendIssues(shown: Issue[], page: Issue[]): Issue[] {
  const seen = new Set(shown.map(i => i.number));
  return [...shown, ...page.filter(i => !seen.has(i.number))];
}

export type IssueScope = 'all' | 'assigned' | 'created' | 'mentioned';

/** Filters a service cannot answer (GitLab and Bitbucket have no "mentioned" list). */
export function issueScopeSupported(provider: HostedProvider, scope: IssueScope): boolean {
  return scope !== 'mentioned' || provider === 'github';
}

/** "bug, ui ,, docs" → ["bug", "ui", "docs"]. */
export function parseLabels(input: string): string[] {
  return [...new Set(input.split(',').map(s => s.trim()).filter(Boolean))];
}

export interface LaunchItem {
  kind: 'pr' | 'issue';
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string;
  updated_at: number;
  draft: boolean;
  groups: ('review' | 'assigned' | 'authored')[];
  checks: StatusState | null;
  review: string | null;
  labels: string[];
  head_branch: string | null;
}

/** A launchpad item with the account it came from. */
export interface AccountItem extends LaunchItem {
  provider: HostedProvider;
  host: string | null;
}

export type LaunchGroup = 'all' | 'review' | 'assigned' | 'authored';

export function launchKey(i: { provider: HostedProvider; host: string | null; repo: string; kind: string; number: number }): string {
  return `${i.provider}|${i.host ?? ''}|${i.repo.toLowerCase()}|${i.kind}|${i.number}`;
}

/** Same key shape for a repository (`provider|host|owner/name`). */
export function repoKey(provider: HostedProvider, host: string | null | undefined, fullName: string): string {
  return `${provider}|${host ?? ''}|${fullName.toLowerCase()}`;
}

export interface LaunchState {
  pinned: string[];
  /** Item key → Unix seconds until which it is hidden. */
  snoozed: Record<string, number>;
}

export interface LaunchOptions {
  kind: 'pr' | 'issue';
  group: LaunchGroup;
  query: string;
  /** Only these repositories (`repoKey`), when set. */
  repos: Set<string> | null;
  showSnoozed: boolean;
  now: number;
}

/** Items to show: filtered, snoozed ones hidden (unless asked), pinned first, then most recently updated. */
export function launchpadView(items: AccountItem[], state: LaunchState, o: LaunchOptions): AccountItem[] {
  const words = o.query.toLowerCase().split(/\s+/).filter(Boolean);
  const pinned = new Set(state.pinned);
  const shown = items.filter(i => {
    if (i.kind !== o.kind) return false;
    if (o.group !== 'all' && !i.groups.includes(o.group)) return false;
    if (o.repos && !o.repos.has(repoKey(i.provider, i.host, i.repo))) return false;
    const snoozedUntil = state.snoozed[launchKey(i)] ?? 0;
    if (!o.showSnoozed && snoozedUntil > o.now && !pinned.has(launchKey(i))) return false;
    if (!words.length) return true;
    const text = `${i.repo} #${i.number} ${i.title} ${i.author} ${i.labels.join(' ')} ${i.head_branch ?? ''}`.toLowerCase();
    return words.every(w => text.includes(w));
  });
  return shown.sort((a, b) => {
    const pa = pinned.has(launchKey(a)) ? 1 : 0;
    const pb = pinned.has(launchKey(b)) ? 1 : 0;
    return pb - pa || b.updated_at - a.updated_at;
  });
}

/** Snoozes expire on their own: drop the expired ones so storage does not grow forever. */
export function pruneSnoozed(snoozed: Record<string, number>, now: number): Record<string, number> {
  return Object.fromEntries(Object.entries(snoozed).filter(([, until]) => until > now));
}

export const REVIEW_DECISION_LABEL: Record<string, string> = {
  approved: 'Approved',
  changes_requested: 'Changes requested',
  review_required: 'Review required',
};

/** Runs at most `max` of the given tasks at once, the others wait their turn. */
export function createLimiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const queue: (() => void)[] = [];
  const next = () => {
    if (running >= max) return;
    const start = queue.shift();
    if (start) { running++; start(); }
  };
  return <T,>(task: () => Promise<T>) => new Promise<T>((resolve, reject) => {
    queue.push(() => {
      task().then(resolve, reject).finally(() => { running--; next(); });
    });
    next();
  });
}

/** Deleting the head branch after a merge is offered only for a branch known to be in this repository. */
export function canDeleteBranch(d: Pick<PrDetail, 'is_fork' | 'head_clone_url'>): boolean {
  return !d.is_fork && !!d.head_clone_url;
}

/** `wait`: the request will work again by itself (rate limit), so the notice is a warning, not an error. */
/** `gone`: the resource no longer exists, so retrying cannot help. */
export interface FriendlyError { title: string; hint: string; detail: string; reauth: boolean; wait?: boolean; gone?: boolean }

/** Turns a provider or AI error into a short message with the raw text kept as secondary detail. */
export function friendlyError(raw: string): FriendlyError {
  const detail = raw.trim();
  const code = /\b([45]\d\d)\b/.exec(detail)?.[1];
  const has = (re: RegExp) => re.test(detail);
  if (code === '401' || has(/bad credentials|unauthorized|invalid token/i)) {
    return { title: 'Your account needs to be reconnected', hint: 'The saved token was rejected or has expired.', detail, reauth: true };
  }
  if (code === '429' || has(/rate limit|too many requests/i)) {
    // The reset time, when the provider gives one, becomes the hint: the raw line would only repeat it.
    const m = /\bresets? (in|at) ([^)]+)/i.exec(detail);
    return { title: 'Rate limit reached', hint: m ? `Requests resume ${m[1]} ${m[2].trim()}.` : 'Try again in a few minutes.', detail: m ? '' : detail, reauth: false, wait: true };
  }
  if (code === '403') {
    return { title: 'Access denied', hint: 'The account may lack access to this resource, or the token is missing a permission.', detail, reauth: true };
  }
  if (code === '404') {
    return { title: 'Not found', hint: 'It may have been deleted, or your account cannot see it.', detail, reauth: false, gone: true };
  }
  if (code && code.startsWith('5')) {
    return { title: 'The service is having problems', hint: 'This is not caused by Gitsu. Try again in a few minutes.', detail, reauth: false };
  }
  if (has(/locked by another process|index\.lock|another git process/i)) {
    // Title and hint say all of it: the raw lock message only repeated them in Git's words.
    return { title: 'The repository is busy', hint: 'Another Git process is using it. Retry when it finishes.', detail: '', reauth: false, wait: true };
  }
  if (has(/could not reach|did not answer|timed? ?out|network|connection/i)) {
    return { title: 'Could not reach the server', hint: 'Check your connection, then try again.', detail, reauth: false };
  }
  return { title: 'Something went wrong', hint: '', detail, reauth: false };
}

/** What a token form shows when the server refuses or cannot be reached: a sentence, not the raw response. */
export function tokenErrorMessage(label: string, raw: string): string {
  const f = friendlyError(raw);
  if (f.reauth) return `${label} rejected this token. Check that it has the required scopes and has not expired.`;
  return f.hint ? `${f.title}. ${f.hint}` : raw;
}
