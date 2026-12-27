import { describe, expect, it } from 'vitest';
import { hostingLinkReason, linkUnavailableReason, suggestRemoteName, urlProtocol, validateRemoteName, validateRemoteUrl } from '../utils/remotes';

describe('remote validation', () => {
  it('accepts usual names and refuses invalid or taken ones', () => {
    for (const ok of ['origin', 'upstream', 'my-fork', 'team/fork', 'jrmy.dev']) expect(validateRemoteName(ok)).toBeNull();
    for (const bad of ['', '-x', 'a b', 'a..b', 'a~b', 'a:b', 'x.lock', '/a', 'a/']) expect(validateRemoteName(bad)).not.toBeNull();
    expect(validateRemoteName('origin', ['origin'])).toMatch(/already exists/);
    expect(validateRemoteName('team/fork', ['team'])).toMatch(/Overlaps the remote “team”/);
    expect(validateRemoteName('team', ['team/fork'])).toMatch(/Overlaps the remote “team\/fork”/);
    expect(validateRemoteName('teammate', ['team'])).toBeNull();
  });

  it('accepts clone URL forms and refuses command-running helpers', () => {
    for (const ok of ['https://github.com/a/b.git', 'ssh://git@host:2222/a/b.git', 'git@github.com:a/b.git', 'file:///srv/r.git', '../origin.git', 'C:/repos/o.git']) {
      expect(validateRemoteUrl(ok)).toBeNull();
    }
    for (const bad of ['', 'ext::sh -c x', 'fd::17', 'EXT::x', 'ftp://h/a', '-uhttps://x', 'foo::bar']) expect(validateRemoteUrl(bad)).not.toBeNull();
    expect(validateRemoteUrl('', false)).toBeNull();
  });

  it('suggests the owner as remote name and detects the protocol', () => {
    expect(suggestRemoteName('octocat/hello', ['origin'])).toBe('octocat');
    expect(suggestRemoteName('octocat/hello', ['octocat'])).toBe('octocat-2');
    expect(urlProtocol('git@github.com:a/b.git')).toBe('ssh');
    expect(urlProtocol('ssh://git@h/a')).toBe('ssh');
    expect(urlProtocol('https://github.com/a/b')).toBe('https');
  });
});

describe('summarizeOutcomes', () => {
  it('lists successes and failures per remote', async () => {
    const { summarizeOutcomes } = await import('../utils/remotes');
    expect(summarizeOutcomes([{ remote: 'origin', error: null }, { remote: 'fork', error: null }], 'Pushed to')).toEqual({ ok: true, title: 'Pushed to origin, fork' });
    const s = summarizeOutcomes([{ remote: 'origin', error: null }, { remote: 'fork', error: 'rejected' }], 'Pushed to');
    expect(s.ok).toBe(false);
    expect(s.title).toBe('1 of 2 remotes failed');
    expect(s.detail).toBe('Pushed to origin\nfork: rejected');
  });
});

describe('linkUnavailableReason', () => {
  const origin = { name: 'origin', url: 'x', push_url: null, hosted: false };
  it('reads as a plain sentence when no remote is hosted', () => {
    expect(linkUnavailableReason([origin], null)).toBe('origin is not on GitHub, GitLab or Bitbucket');
    expect(linkUnavailableReason([origin, { ...origin, name: 'fork' }], null)).toBe('No GitHub, GitLab or Bitbucket remote');
  });
  it('names the remote that cannot be linked', () => {
    expect(linkUnavailableReason([origin], 'origin')).toBe('origin is not on GitHub, GitLab or Bitbucket');
  });
  it('stays available when any remote is hosted', () => {
    expect(linkUnavailableReason([origin, { ...origin, name: 'fork', hosted: true }], null)).toBeNull();
  });
});

describe('hostingLinkReason', () => {
  const hosted = { name: 'origin', url: 'x', push_url: null, hosted: true };
  it('says what to fix first: the remote, then its host, then the upstream', () => {
    expect(hostingLinkReason([], null, false)).toBe('No remote');
    expect(hostingLinkReason([{ ...hosted, hosted: false }], null, false)).toBe('origin is not on GitHub, GitLab or Bitbucket');
    expect(hostingLinkReason([hosted], null, false)).toBe('No upstream branch');
    expect(hostingLinkReason([hosted], 'origin', true)).toBeNull();
  });
  it('trusts remotes known from tracking branches when the remote list is empty', () => {
    expect(hostingLinkReason([], 'origin', true, ['origin'])).toBeNull();
    expect(hostingLinkReason([], null, false, ['origin'])).toBe('No upstream branch');
  });
});

describe('shortLinkReason', () => {
  it('shortens the hosted-remote sentence for the menu hint and leaves other reasons alone', async () => {
    const { shortLinkReason } = await import('../utils/remotes');
    expect(shortLinkReason('No GitHub, GitLab or Bitbucket remote')).toBe('No hosting remote');
    expect(shortLinkReason('origin is not on GitHub, GitLab or Bitbucket')).toBe('Not on a hosting service');
    expect(shortLinkReason('No remote')).toBe('No remote');
    expect(shortLinkReason(undefined)).toBeUndefined();
  });
});
