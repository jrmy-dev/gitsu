import { afterEach, describe, expect, it } from 'vitest';
import type { PR } from '../types';
import { accountArgs, parseRemoteUrl, setCustomHosts } from '../utils/shellUtils';
import { checkServerUrl } from '../components/SelfHostedServers';
import {
  appendIssues, applyTemplate, type Issue, isBranchPushed, prBranchChoices, mergeBlockReason, mergeBlockerNotice, prActionPhrase, branchOfRefGroup, canDeleteBranch, createLimiter, launchKey, launchpadView, pruneSnoozed, repoKey, type AccountItem, defaultBaseBranch, filterPrs, issueScopeSupported, parseLabels, pillReload, type PrScope, localBranchForPr, prCheckoutSource, prNoun, prRef, repoTarget, statusClass, templateLabel, toggleIn,
  friendlyError, mergeChecksWarning,
} from '../utils/hosting';
import { formatUntilTimestamp } from '../utils/dateFormat';

describe('self-hosted remotes', () => {
  afterEach(() => setCustomHosts([]));

  it('recognizes configured hosts only, with their host for the API', () => {
    expect(parseRemoteUrl('https://git.corp/team/app.git')).toBeNull();
    setCustomHosts([{ provider: 'gitlab', host: 'git.corp' }, { provider: 'github', host: 'ghe.corp:8443' }]);
    expect(parseRemoteUrl('https://git.corp/team/sub/app.git')).toEqual({ provider: 'gitlab', owner: 'team/sub', name: 'app', host: 'git.corp' });
    expect(parseRemoteUrl('git@git.corp:team/app.git')?.host).toBe('git.corp');
    expect(parseRemoteUrl('https://ghe.corp:8443/o/r.git')).toEqual({ provider: 'github', owner: 'o', name: 'r', host: 'ghe.corp:8443' });
    expect(parseRemoteUrl('https://git.corp.evil.io/team/app.git')).toBeNull();
    expect(parseRemoteUrl('https://github.com/o/r.git')).toEqual({ provider: 'github', owner: 'o', name: 'r' });
  });

  it('builds account arguments', () => {
    expect(accountArgs({ provider: 'github' })).toEqual({ provider: 'github', host: null });
    expect(accountArgs({ provider: 'gitlab', host: 'git.corp' })).toEqual({ provider: 'gitlab', host: 'git.corp' });
  });

  it('checks server addresses before sending them', () => {
    expect(checkServerUrl('')).toMatch(/Enter/);
    expect(checkServerUrl('http://git.corp')).toMatch(/https/);
    expect(checkServerUrl('ssh://git.corp')).toMatch(/https/);
    expect(checkServerUrl('https://git.corp')).toBeNull();
    expect(checkServerUrl('git.corp')).toBeNull();
  });
});

describe('pull request helpers', () => {
  it('names the local branch of a pull request', () => {
    expect(localBranchForPr('feat/x', false, 'me', 1)).toBe('feat/x');
    expect(localBranchForPr('feat/x', true, 'jane.doe', 1)).toBe('jane.doe-feat/x');
    expect(localBranchForPr('main', true, 'team/sub', 1)).toBe('team-sub-main');
    // A deleted fork's branch name could be any branch of this repository.
    expect(localBranchForPr('develop', true, null, 12)).toBe('pr-12-develop');
  });

  it('fetches forks from their own remote', () => {
    const pr = { number: 5, head_branch: 'feat' };
    expect(prCheckoutSource({ pr, is_fork: false, head_owner: 'o', head_clone_url: 'https://h/o/r.git' }, 'github', 'upstream'))
      .toEqual({ base_remote: 'upstream', pr_ref: 'refs/pull/5/head', fork: null, same_repo: true, branch: 'feat', number: 5 });
    expect(prCheckoutSource({ pr, is_fork: true, head_owner: 'jane', head_clone_url: 'https://h/jane/r.git' }, 'gitlab', 'origin'))
      .toEqual({ base_remote: 'origin', pr_ref: 'refs/merge-requests/5/head', fork: ['jane', 'https://h/jane/r.git'], same_repo: false, branch: 'feat', number: 5 });
    // Deleted fork: only the service's ref has the head.
    expect(prCheckoutSource({ pr, is_fork: true, head_owner: null, head_clone_url: null }, 'github', 'origin'))
      .toMatchObject({ pr_ref: 'refs/pull/5/head', fork: null, same_repo: false });
    expect(prCheckoutSource({ pr, is_fork: false, head_owner: 't', head_clone_url: 'x' }, 'bitbucket', 'origin').pr_ref).toBeNull();
  });

  it('formats references and statuses', () => {
    expect(prRef('gitlab', 4)).toBe('!4');
    expect(prRef('github', 4)).toBe('#4');
    expect(prNoun('gitlab')).toBe('merge request');
    expect(statusClass('Failure')).toBe('fail');
    expect(statusClass(undefined)).toBe('unknown');
    expect(repoTarget({ provider: 'gitlab', owner: 'g/s', name: 'a', host: 'git.corp' })).toEqual({ provider: 'gitlab', host: 'git.corp', owner: 'g/s', name: 'a' });
  });
});

describe('pull request creation helpers', () => {
  const tpl = (name: string, path: string, body: string) => ({ name, path, body });
  const all = [tpl('Default', '.github/pull_request_template.md', '## Summary'), tpl('bug', '.github/PULL_REQUEST_TEMPLATE/bug.md', '## Bug'), tpl('bug', '.gitlab/merge_request_templates/bug.md', '## MR bug')];

  it('fills an empty or untouched description and asks before replacing typed text', () => {
    expect(applyTemplate('', all[1], all)).toBe('## Bug');
    expect(applyTemplate('## Summary\n', all[1], all)).toBe('## Bug');
    expect(applyTemplate('my notes', all[1], all)).toBeNull();
  });

  it('labels templates with their folder when names repeat', () => {
    expect(templateLabel(all[0], all)).toBe('Default');
    expect(templateLabel(all[2], all)).toBe('bug (.gitlab/merge_request_templates/bug.md)');
  });

  it('toggles picked items', () => {
    expect(toggleIn(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleIn(['a', 'b'], 'a')).toEqual(['b']);
    const u = (id: string) => ({ id, login: id });
    expect(toggleIn([u('1')], u('1'), (x, y) => x.id === y.id)).toEqual([]);
  });

  it('picks the default base branch', () => {
    const b = (name: string, is_local: boolean, sha = 's') => ({ name, is_local, target_sha: sha }) as never;
    expect(defaultBaseBranch([b('origin/HEAD', false, 'x'), b('origin/develop', false, 'x'), b('origin/main', false, 'y')], 'main')).toBe('develop');
    expect(defaultBaseBranch([b('master', true)], 'trunk')).toBe('master');
  });
});

describe('pull request filters and pills', () => {
  const pr = (n: number, extra: Partial<PR> = {}): PR => ({
    id: String(n), number: n, title: `PR ${n}`, description: null, state: 'Open', author: 'Ann', head_branch: `feat/${n}`, base_branch: 'main',
    url: '', created_at: 0, updated_at: 0, draft: false, head_sha: null, author_login: 'ann', assignees: [], reviewers: [], labels: [], from_fork: false, ...extra,
  });
  const list = [pr(1), pr(2, { author_login: 'bob', author: 'Bob', reviewers: ['Ann'] }), pr(3, { author_login: 'cid', assignees: ['ann'], labels: ['ui'] })];

  it('filters by scope relative to the account', () => {
    const nums = (scope: PrScope, me: string | null = 'ann') => filterPrs(list, { scope, query: '', me }).map(p => p.number);
    expect(nums('all')).toEqual([1, 2, 3]);
    expect(nums('mine')).toEqual([1]);
    expect(nums('review')).toEqual([2]);
    expect(nums('assigned')).toEqual([3]);
    expect(nums('mine', null)).toEqual([]);
  });

  it('searches title, branch, author, labels and number', () => {
    const q = (query: string) => filterPrs(list, { scope: 'all', query, me: null }).map(p => p.number);
    expect(q('#2')).toEqual([2]);
    expect(q('bob')).toEqual([2]);
    expect(q('feat/3 ui')).toEqual([3]);
    expect(q('nothing')).toEqual([]);
  });

  it('finds the branch of a graph ref group', () => {
    expect(branchOfRefGroup({ kind: 'branch', local: 'feat/x', remotes: ['origin/feat/x'] })).toBe('feat/x');
    expect(branchOfRefGroup({ kind: 'remote', remotes: ['origin/feat/y'] })).toBe('feat/y');
    expect(branchOfRefGroup({ kind: 'tag', remotes: [] })).toBeNull();
  });

  it('reloads pills from the cache on a repository switch and from the service after a fetch', () => {
    expect(pillReload(null, { repoId: null, lastFetch: null })).toBe('none');
    expect(pillReload(null, { repoId: 'a', lastFetch: 1 })).toBe('cached');
    expect(pillReload({ repoId: 'a', lastFetch: 1 }, { repoId: 'b', lastFetch: 1 })).toBe('cached');
    expect(pillReload({ repoId: 'a', lastFetch: 1 }, { repoId: 'a', lastFetch: 1 })).toBe('none');
    expect(pillReload({ repoId: 'a', lastFetch: 1 }, { repoId: 'a', lastFetch: 2 })).toBe('refresh');
  });
});

describe('issue helpers', () => {
  it('knows which filters each service answers', () => {
    expect(issueScopeSupported('github', 'mentioned')).toBe(true);
    expect(issueScopeSupported('gitlab', 'mentioned')).toBe(false);
    expect(issueScopeSupported('bitbucket', 'assigned')).toBe(true);
  });
  it('parses comma separated labels', () => {
    expect(parseLabels(' bug, ui ,,docs, bug')).toEqual(['bug', 'ui', 'docs']);
    expect(parseLabels('')).toEqual([]);
  });
  it('appends the next page without repeating issues already shown', () => {
    const issue = (number: number): Issue => ({ number, title: `#${number}`, body: null, state: 'open', author: 'ann', assignees: [], labels: [], milestone: null, comments: 0, url: '', created_at: 0, updated_at: 0, repo: null });
    const shown = [issue(9), issue(8), issue(7)];
    // #7 slid onto the next page after an issue was updated in between.
    expect(appendIssues(shown, [issue(7), issue(6), issue(5)]).map(i => i.number)).toEqual([9, 8, 7, 6, 5]);
    expect(appendIssues(shown, [])).toEqual(shown);
  });
});

describe('launchpad view', () => {
  const item = (n: number, extra: Partial<AccountItem> = {}): AccountItem => ({
    kind: 'pr', repo: 'o/r', number: n, title: `T${n}`, url: '', author: 'bob', updated_at: n, draft: false, groups: ['authored'],
    checks: null, review: null, labels: [], head_branch: null, provider: 'github', host: null, ...extra,
  });
  const items = [item(1), item(2, { groups: ['review'] }), item(3, { kind: 'issue', groups: ['assigned'] }), item(4, { repo: 'x/y', provider: 'gitlab', host: 'git.corp' })];
  const opts = { kind: 'pr' as const, group: 'all' as const, query: '', repos: null, showSnoozed: false, now: 100 };
  const nums = (list: AccountItem[]) => list.map(i => i.number);

  it('filters by kind, group, repository and text, newest first', () => {
    const empty = { pinned: [], snoozed: {} };
    expect(nums(launchpadView(items, empty, opts))).toEqual([4, 2, 1]);
    expect(nums(launchpadView(items, empty, { ...opts, group: 'review' }))).toEqual([2]);
    expect(nums(launchpadView(items, empty, { ...opts, kind: 'issue' }))).toEqual([3]);
    expect(nums(launchpadView(items, empty, { ...opts, repos: new Set([repoKey('gitlab', 'git.corp', 'X/Y')]) }))).toEqual([4]);
    expect(nums(launchpadView(items, empty, { ...opts, query: 't1' }))).toEqual([1]);
  });

  it('puts pinned items first and hides snoozed ones until they expire', () => {
    const k1 = launchKey(items[0]);
    const k2 = launchKey(items[1]);
    const state = { pinned: [k1], snoozed: { [k2]: 200 } };
    expect(nums(launchpadView(items, state, opts))).toEqual([1, 4]);
    expect(nums(launchpadView(items, state, { ...opts, showSnoozed: true }))).toEqual([1, 4, 2]);
    expect(nums(launchpadView(items, state, { ...opts, now: 300 }))).toEqual([1, 4, 2]);
    expect(pruneSnoozed({ a: 50, b: 150 }, 100)).toEqual({ b: 150 });
  });
});

describe('workspace overview counts', () => {
  it('runs at most N tasks at once', async () => {
    const limit = createLimiter(2);
    let running = 0;
    let peak = 0;
    const task = (v: number) => limit(async () => {
      running++; peak = Math.max(peak, running);
      await new Promise(r => setTimeout(r, 5));
      running--;
      return v;
    });
    const failing = limit(async () => { throw new Error('x'); });
    const results = await Promise.all([task(1), task(2), task(3), task(4), failing.catch(() => -1)]);
    expect(results).toEqual([1, 2, 3, 4, -1]);
    expect(peak).toBe(2);
  });
});

describe('merge safety', () => {
  it('offers to delete the head branch only for a branch known to be in this repository', () => {
    expect(canDeleteBranch({ is_fork: false, head_clone_url: 'https://h/o/r.git' })).toBe(true);
    expect(canDeleteBranch({ is_fork: true, head_clone_url: 'https://h/j/r.git' })).toBe(false);
    expect(canDeleteBranch({ is_fork: false, head_clone_url: null })).toBe(false);
  });
});

describe('pull request state wording and merge availability', () => {
  it('words the header after the state', () => {
    expect(prActionPhrase('Open')).toBe('wants to merge');
    expect(prActionPhrase('Draft')).toBe('wants to merge');
    expect(prActionPhrase('Merged')).toBe('merged');
    expect(prActionPhrase('Closed')).toBe('proposed merging');
  });

  it('blocks Merge on drafts and real conflicts only', () => {
    expect(mergeBlockReason({ state: 'Open' }, { mergeable: true })).toBeNull();
    expect(mergeBlockReason({ state: 'Open' }, { mergeable: null })).toBeNull();
    expect(mergeBlockReason({ state: 'Open' }, { mergeable: false, has_conflicts: true })).toMatch(/conflicts/);
    expect(mergeBlockReason({ state: 'Draft' }, { mergeable: true })).toMatch(/ready for review/);
    expect(mergeBlockReason({ state: 'Draft' }, { mergeable: true }, 'merge request')).toBe('Mark this merge request ready for review before merging.');
  });

  it('does not call failed checks untested', () => {
    expect(mergeChecksWarning('Failure')).not.toMatch(/untested/);
    expect(mergeChecksWarning('Failure')).toBe('You can still merge: the changes that failed the checks land in the base branch.');
  });

  it('shows a rate limit as a wait, other failures as errors', () => {
    expect(friendlyError('HTTP 429 Too Many Requests').wait).toBe(true);
    expect(friendlyError('HTTP 503').wait).toBeFalsy();
  });

  it('turns the reset time into the hint instead of a generic wait', () => {
    const f = friendlyError('GitHub API rate limit exceeded (resets in 12 minutes)');
    expect(f.hint).toBe('Requests resume in 12 minutes.');
    expect(f.detail).toBe('');
    expect(friendlyError('HTTP 429 Too Many Requests').hint).toMatch(/few minutes/);
    expect(friendlyError('HTTP 429 Too Many Requests').detail).toMatch(/429/);
  });

  it('names a locked repository and a deleted resource', () => {
    const lock = friendlyError("Unable to create 'C:/r/.git/index.lock': File exists. Another git process seems to be running");
    expect(lock.title).toBe('The repository is busy');
    expect(lock.wait).toBe(true);
    expect(lock.detail).toBe('');
    expect(friendlyError('HTTP 404 Not Found').gone).toBe(true);
    expect(friendlyError('HTTP 503').gone).toBeFalsy();
  });

  it('gives a snooze end its time of day within 48 hours in the relative format', () => {
    const now = new Date(2026, 11, 25, 9, 0).getTime() / 1000;
    const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime() / 1000;
    expect(formatUntilTimestamp(at(25, 14, 5), { format: 'relative', nowSecs: now })).toBe('14:05');
    expect(formatUntilTimestamp(at(26, 9), { format: 'relative', nowSecs: now })).toBe('Sat 09:00');
    expect(formatUntilTimestamp(at(28, 9), { format: 'relative', nowSecs: now })).toBe('2026-12-28');
    expect(formatUntilTimestamp(at(25, 14, 5), { format: 'iso', nowSecs: now })).toBe('2026-12-25 14:05');
  });

  it('keeps Merge enabled for GitLab rule blockers and says why', () => {
    const gitlab = { mergeable: false, has_conflicts: false, merge_blocker: 'It needs approval before it can be merged.' };
    expect(mergeBlockReason({ state: 'Open' }, gitlab)).toBeNull();
    expect(mergeBlockerNotice(gitlab)).toContain('needs approval');
    expect(mergeBlockerNotice({ mergeable: false })).toMatch(/Not mergeable yet/);
    expect(mergeBlockerNotice({ mergeable: false, has_conflicts: true })).toBeNull();
    expect(mergeBlockerNotice({ mergeable: true })).toBeNull();
  });
});

describe('pull request form branches', () => {
  const list = [
    { name: 'main', is_local: true }, { name: 'feat/x', is_local: true },
    { name: 'origin/main', is_local: false }, { name: 'origin/HEAD', is_local: false }, { name: 'origin/feat/y', is_local: false },
  ];
  it('offers local and remote names once, without the remote prefix', () => {
    expect(prBranchChoices(list)).toEqual(['main', 'feat/x', 'feat/y']);
  });
  it('knows whether the head exists on a remote', () => {
    expect(isBranchPushed(list, 'main')).toBe(true);
    expect(isBranchPushed(list, 'feat/y')).toBe(true);
    expect(isBranchPushed(list, 'feat/x')).toBe(false);
    expect(isBranchPushed(list, '')).toBe(false);
  });
});
