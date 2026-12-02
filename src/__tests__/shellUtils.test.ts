import { describe, it, expect } from 'vitest';
import {
  parseRemoteUrl, repoNameFromUrl, joinPath, looksLikeCloneUrl,
  repoStatusChanged, repoStateLabel, formatRelativeSecs, splitRemoteBranch, matchesFilter,
  disambiguateRepoNames, dedupeByPath, middleTruncatePath, pathKey, createInFlightGuard,
} from '../utils/shellUtils';

describe('parseRemoteUrl', () => {
  it('parses GitHub https and ssh remotes', () => {
    expect(parseRemoteUrl('https://github.com/jrmy-dev/gitsu.git')).toEqual({ provider: 'github', owner: 'jrmy-dev', name: 'gitsu' });
    expect(parseRemoteUrl('git@github.com:jrmy-dev/gitsu.git')).toEqual({ provider: 'github', owner: 'jrmy-dev', name: 'gitsu' });
    expect(parseRemoteUrl('ssh://git@github.com/owner/repo')).toEqual({ provider: 'github', owner: 'owner', name: 'repo' });
  });

  it('keeps dots in repo names and nested GitLab groups', () => {
    expect(parseRemoteUrl('https://github.com/o/my.repo.git')?.name).toBe('my.repo');
    expect(parseRemoteUrl('https://gitlab.com/group/sub/proj.git')).toEqual({ provider: 'gitlab', owner: 'group/sub', name: 'proj' });
  });

  it('detects bitbucket and rejects unknown hosts / local paths', () => {
    expect(parseRemoteUrl('git@bitbucket.org:team/app.git')?.provider).toBe('bitbucket');
    expect(parseRemoteUrl('git@ssh.bitbucket.org:team/app.git')).toEqual({ provider: 'bitbucket', owner: 'team', name: 'app' });
    expect(parseRemoteUrl('https://example.com/a/b.git')).toBeNull();
    expect(parseRemoteUrl('https://evilgithub.com/a/b.git')).toBeNull();
    expect(parseRemoteUrl('https://github.com.evil.io/a/b.git')).toBeNull();
    expect(parseRemoteUrl('../origin.git')).toBeNull();
  });
});

describe('clone helpers', () => {
  it('derives the folder name git would create', () => {
    expect(repoNameFromUrl('https://github.com/o/repo.git')).toBe('repo');
    expect(repoNameFromUrl('git@github.com:o/repo.git/')).toBe('repo');
    expect(repoNameFromUrl('C:\\src\\origin.git')).toBe('origin');
    expect(repoNameFromUrl('')).toBe('repo');
  });

  it('joins paths using the parent separator', () => {
    expect(joinPath('C:/Users/me/', 'repo')).toBe('C:/Users/me/repo');
    expect(joinPath('C:\\Users\\me', 'repo')).toBe('C:\\Users\\me\\repo');
    expect(joinPath('/home/me', 'repo')).toBe('/home/me/repo');
  });

  it('recognises clone URLs', () => {
    expect(looksLikeCloneUrl('https://github.com/o/r')).toBe(true);
    expect(looksLikeCloneUrl('git@github.com:o/r.git')).toBe(true);
    expect(looksLikeCloneUrl('C:/repos/origin.git')).toBe(true);
    expect(looksLikeCloneUrl('hello world')).toBe(false);
  });
});

describe('repoStatusChanged', () => {
  const base = { branch: 'main', is_dirty: false, staged_count: 0, unstaged_count: 0, ahead: 0, behind: 0, last_fetch: null };
  it('ignores identical snapshots', () => {
    expect(repoStatusChanged(base, { ...base })).toBe(false);
  });
  it('detects branch, count and availability changes', () => {
    expect(repoStatusChanged(base, { ...base, branch: 'dev' })).toBe(true);
    expect(repoStatusChanged(base, { ...base, unstaged_count: 2, is_dirty: true })).toBe(true);
    expect(repoStatusChanged(base, { ...base, missing: true })).toBe(true);
    expect(repoStatusChanged(null, base)).toBe(true);
  });
  it('detects content changes with the same counts', () => {
    const dirty = { ...base, is_dirty: true, unstaged_count: 1, content_key: 'a' };
    expect(repoStatusChanged(dirty, { ...dirty, content_key: 'b' })).toBe(true);
    expect(repoStatusChanged(dirty, { ...dirty })).toBe(false);
  });
});

describe('repoStateLabel', () => {
  it('maps git2 repository states', () => {
    expect(repoStateLabel('clean')).toBeNull();
    expect(repoStateLabel('Clean')).toBeNull();
    expect(repoStateLabel(undefined)).toBeNull();
    expect(repoStateLabel('merge')).toBe('merging');
    expect(repoStateLabel('RebaseInteractive')).toBe('rebasing');
    expect(repoStateLabel('rebase_merge')).toBe('rebasing');
    expect(repoStateLabel('cherry_pick_sequence')).toBe('cherry-picking');
    expect(repoStateLabel('Bisect')).toBe('bisecting');
    expect(repoStateLabel('cherry-pick')).toBe('cherry-picking');
    expect(repoStateLabel('rebase')).toBe('rebasing');
    expect(repoStateLabel('am')).toBe('applying patches');
  });
});

describe('disambiguateRepoNames', () => {
  it('labels only duplicated names with the first differing parent folder', () => {
    const labels = disambiguateRepoNames([
      { id: '1', name: 'demo', path: 'C:/tmp/fx-a/demo' },
      { id: '2', name: 'demo', path: 'C:\\tmp\\fx-b\\demo' },
      { id: '3', name: 'gitsu', path: 'C:/src/gitsu' },
      { id: '4', name: 'app', path: '/x/same/a/app' },
      { id: '5', name: 'app', path: '/x/same/b/app' },
    ]);
    expect(labels).toEqual({ '1': 'fx-a', '2': 'fx-b', '4': 'a', '5': 'b' });
  });
});

describe('misc', () => {
  it('formats relative times', () => {
    expect(formatRelativeSecs(null)).toBe('never');
    expect(formatRelativeSecs(1000, 1030)).toBe('just now');
    expect(formatRelativeSecs(1000, 1000 + 5 * 60)).toBe('5m ago');
    expect(formatRelativeSecs(1000, 1000 + 3 * 3600)).toBe('3h ago');
    expect(formatRelativeSecs(1000, 1000 + 2 * 86400)).toBe('2d ago');
    expect(formatRelativeSecs(1000, 1000 + 45 * 86400)).toBe('1mo ago');
    expect(formatRelativeSecs(1000, 1000 + 400 * 86400)).toBe('1y ago');
  });

  it('splits remote branch names on the first slash only', () => {
    expect(splitRemoteBranch('origin/feature/api')).toEqual({ remote: 'origin', branch: 'feature/api' });
    expect(splitRemoteBranch('main')).toEqual({ remote: '', branch: 'main' });
    // Nested remote names: the longest known remote wins.
    const remotes = ['team', 'team/fork', 'origin'];
    expect(splitRemoteBranch('team/fork/feature/x', remotes)).toEqual({ remote: 'team/fork', branch: 'feature/x' });
    expect(splitRemoteBranch('team/feature', remotes)).toEqual({ remote: 'team', branch: 'feature' });
    expect(splitRemoteBranch('upstream/main', remotes)).toEqual({ remote: 'upstream', branch: 'main' });
  });

  it('filters case-insensitively', () => {
    expect(matchesFilter('feature/Login', 'login')).toBe(true);
    expect(matchesFilter('main', '  ')).toBe(true);
    expect(matchesFilter('main', 'dev')).toBe(false);
  });
});

describe('recent repository paths', () => {
  it('treats separator and case variants of a Windows path as the same repo', () => {
    expect(pathKey('C:\\Users\\me\\repo\\')).toBe(pathKey('c:/Users/me/repo'));
    expect(pathKey('/home/Me/repo/')).toBe('/home/Me/repo');
  });

  it('dedupes keeping the first (most recent) entry', () => {
    const list = [{ path: 'C:/a/repo', name: 'repo' }, { path: 'C:\\a\\repo', name: 'repo' }, { path: 'C:/b', name: 'b' }];
    expect(dedupeByPath(list).map(r => r.path)).toEqual(['C:/a/repo', 'C:/b']);
  });

  it('middle-truncates long paths but keeps the folder name', () => {
    const p = 'C:/Users/someone/Documents/Github/very/deep/nested/folder/structure/my-project';
    const out = middleTruncatePath(p, 40);
    expect(out.length).toBeLessThanOrEqual(40);
    expect(out.endsWith('\\my-project')).toBe(true);
    expect(out.startsWith('C:\\Users')).toBe(true);
    expect(middleTruncatePath('C:/short', 40)).toBe('C:\\short');
    expect(middleTruncatePath('/home/me/a/b/c/d/e/f/g/h/i/j/k/l/project', 24).endsWith('/project')).toBe(true);
  });
});

describe('createInFlightGuard', () => {
  it('skips a key while its task runs and frees it afterwards, even on failure', async () => {
    const guard = createInFlightGuard();
    let release!: () => void;
    const slow = guard('a', () => new Promise<void>(r => { release = r; }));
    expect(await guard('a', async () => {})).toBe(false);
    expect(await guard('b', async () => {})).toBe(true);
    release();
    expect(await slow).toBe(true);
    await expect(guard('a', async () => { throw new Error('x'); })).rejects.toThrow('x');
    expect(await guard('a', async () => {})).toBe(true);
  });
});
