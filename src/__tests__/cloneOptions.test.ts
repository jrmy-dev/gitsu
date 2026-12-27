import { describe, expect, it } from 'vitest';
import {
  EMPTY_CLONE_OPTIONS, cloneOptionsError, cloneUsesCli, filterHostedRepos, formatBytes, formatCloneProgress, sinceDateError, toClonePayload,
  type CloneProgress, type HostedRepo,
} from '../utils/cloneOptions';

describe('clone options', () => {
  it('builds the payload from the form', () => {
    expect(toClonePayload(EMPTY_CLONE_OPTIONS)).toEqual({
      depth: null, since: null, branch: null, single_branch: false, sparse: [], recurse_submodules: false, blobless: false, extra_flags: [],
    });
    const p = toClonePayload({ depth: '0', since: ' 2026-01-01 ', branch: ' dev ', singleBranch: true, sparse: '/src/\r\n\n docs ', recurseSubmodules: true, blobless: true, extraFlags: ' --no-tags  --jobs=4 ' });
    expect(p).toEqual({ depth: null, since: '2026-01-01', branch: 'dev', single_branch: true, sparse: ['src', 'docs'], recurse_submodules: true, blobless: true, extra_flags: ['--no-tags', '--jobs=4'] });
    expect(toClonePayload({ ...EMPTY_CLONE_OPTIONS, depth: '5' }).depth).toBe(5);
  });

  it('validates like the backend', () => {
    const base = toClonePayload(EMPTY_CLONE_OPTIONS);
    expect(cloneOptionsError(base)).toBeNull();
    expect(cloneOptionsError({ ...base, depth: 1, since: '2026-01-01' })).toMatch(/either/);
    expect(cloneOptionsError({ ...base, sparse: ['../x'] })).toMatch(/not a folder/);
    expect(cloneOptionsError({ ...base, sparse: ['src/*.rs'] })).toMatch(/not a folder/);
  });

  it('accepts only real calendar days as the history date', () => {
    const base = toClonePayload(EMPTY_CLONE_OPTIONS);
    expect(cloneOptionsError({ ...base, since: '2026-02-28' })).toBeNull();
    expect(cloneOptionsError({ ...base, since: '2026-13-45' })).toBe('2026-13-45 is not a valid date');
    expect(cloneOptionsError({ ...base, since: '2026-02-30' })).toBe('2026-02-30 is not a valid date');
    expect(cloneOptionsError({ ...base, since: '01/02/2026' })).toBe('Enter the date as YYYY-MM-DD');
    expect(sinceDateError(null)).toBeNull();
  });

  it('quotes a refused flag with typographic quotes', () => {
    const base = toClonePayload(EMPTY_CLONE_OPTIONS);
    expect(cloneOptionsError({ ...base, extra_flags: ['--upload-pack=evil'] })).toBe('“--upload-pack=evil” is not an allowed clone flag');
  });

  it('only allows listed extra flags', () => {
    const base = toClonePayload(EMPTY_CLONE_OPTIONS);
    for (const ok of ['--no-tags', '--jobs=8', '--filter=tree:0', '--filter=blob:limit=1m']) {
      expect(cloneOptionsError({ ...base, extra_flags: [ok] })).toBeNull();
    }
    for (const bad of ['--upload-pack=x', '-c', '--config=a=b', '--jobs=0', '--jobs=65', '--filter=blob:limit=1mm', '--origin=x']) {
      expect(cloneOptionsError({ ...base, extra_flags: [bad] })).toMatch(/not an allowed/);
    }
    expect(cloneOptionsError({ ...base, blobless: true, extra_flags: ['--filter=tree:0'] })).toMatch(/Only one/);
    expect(cloneUsesCli({ ...base, blobless: true }, 'https://h/r.git')).toBe(true);
    expect(cloneUsesCli({ ...base, extra_flags: ['--no-tags'] }, 'https://h/r.git')).toBe(true);
  });

  it('knows which clones need the Git CLI', () => {
    const base = toClonePayload(EMPTY_CLONE_OPTIONS);
    const https = 'https://github.com/o/r.git';
    expect(cloneUsesCli(base, https)).toBe(false);
    expect(cloneUsesCli({ ...base, depth: 1 }, https)).toBe(false);
    expect(cloneUsesCli({ ...base, depth: 1 }, 'file:///C:/r.git')).toBe(true);
    expect(cloneUsesCli({ ...base, depth: 1 }, 'git@github.com:o/r.git')).toBe(false);
    expect(cloneUsesCli({ ...base, since: '2026-01-01' }, https)).toBe(true);
    expect(cloneUsesCli({ ...base, sparse: ['src'] }, https)).toBe(true);
    expect(cloneUsesCli({ ...base, single_branch: true }, https)).toBe(true);
    expect(cloneUsesCli({ ...base, single_branch: true, branch: 'main' }, https)).toBe(false);
  });

  it('formats progress', () => {
    const p: CloneProgress = {
      clone_id: 'x', phase: 'receiving', received_objects: 450, total_objects: 1200, indexed_deltas: 0, total_deltas: 0,
      received_bytes: 1_572_864, percent: 37,
    };
    expect(formatCloneProgress(p)).toBe('Receiving objects 37% (450/1,200) · 1.5 MiB');
    expect(formatCloneProgress({ ...p, phase: 'resolving', indexed_deltas: 3, total_deltas: 10, percent: 30 })).toBe('Resolving deltas 30% (3/10)');
    expect(formatCloneProgress({ ...p, phase: 'checkout', percent: null })).toBe('Checking out files');
    expect(formatCloneProgress({ ...p, phase: 'cli', percent: null })).toBe('Cloning with the Git CLI…');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(150 * 1024 * 1024)).toBe('150 MiB');
  });

  it('filters account repositories by every word', () => {
    const r = (full_name: string, description: string | null = null): HostedRepo => ({
      full_name, description, private: false, https_url: '', ssh_url: '', web_url: '', updated_at: null,
    });
    const list = [r('jrmy-dev/gitsu', 'Git client'), r('jrmy-dev/web'), r('team/api', 'REST API for gitsu')];
    expect(filterHostedRepos(list, '').length).toBe(3);
    expect(filterHostedRepos(list, 'gitsu').map(x => x.full_name)).toEqual(['jrmy-dev/gitsu', 'team/api']);
    expect(filterHostedRepos(list, 'jrmy client').map(x => x.full_name)).toEqual(['jrmy-dev/gitsu']);
  });
});
