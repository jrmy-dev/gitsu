import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { invoke } from '@tauri-apps/api/core';
import { actionState, getAction, getPicker, type PickerItem } from '../actions/registry';
import '../actions/appActions';
import { REF_ACTIONS, deleteBlocker, fastForwardBlocker } from '../actions/refActions';
import { SETTINGS_ACTIONS } from '../actions/settingsActions';
import { activeModal, closeModal } from '../stores/appStore';
import { setActiveRepoId, setOpenRepos, type ManagedRepo } from '../stores/repoStore';
import { branchLink, forkService, remoteBranchLink, remoteChoices, selectedRows } from '../utils/refActions';
import type { BranchInfo } from '../types';

const mockInvoke = vi.mocked(invoke);

function repo(o: Partial<ManagedRepo> = {}): ManagedRepo {
  return {
    id: 'r1', path: 'C:/src/app', name: 'app', branch: 'main', is_dirty: false, staged_count: 0, unstaged_count: 0,
    ahead: 0, behind: 0, last_fetch: null, opened_at: 0, last_accessed_at: 0, ...o,
  };
}

const branch = (o: Partial<BranchInfo>): BranchInfo => ({ name: 'feature', is_local: true, is_head: false, target_sha: 'a1', upstream: 'origin/feature', ahead: 0, behind: 0, ...o });

const BRANCHES: BranchInfo[] = [
  branch({ name: 'main', is_head: true, upstream: 'origin/main' }),
  branch({ name: 'feature', behind: 2 }),
  branch({ name: 'local-only', upstream: null }),
  branch({ name: 'origin/main', is_local: false, upstream: null }),
  branch({ name: 'origin/feature', is_local: false, upstream: null }),
  branch({ name: 'origin/HEAD', is_local: false, upstream: null }),
  branch({ name: 'up/team/fix', is_local: false, upstream: null }),
];
const REMOTES = [
  { name: 'origin', url: 'https://github.com/acme/app.git', push_url: null },
  { name: 'up', url: 'https://bitbucket.org/acme/app.git', push_url: null },
];

function useRepo(o: Partial<ManagedRepo> = {}) {
  setOpenRepos([repo(o)]);
  setActiveRepoId('r1');
}

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'cmd_list_branches') return BRANCHES;
    if (cmd === 'cmd_get_remotes') return REMOTES;
    if (cmd === 'cmd_list_tags') return [{ name: 'v1.0.0', sha: 'abcdef1234' }];
    return null;
  });
  closeModal();
  setOpenRepos([]);
  setActiveRepoId(null);
});

describe('ref and settings palette actions', () => {
  it('registers every action, the pull modes and the pickers', () => {
    for (const a of [...REF_ACTIONS, ...SETTINGS_ACTIONS]) expect(getAction(a.id)).toBe(a);
    expect(getAction('pullRebase')).toBeDefined();
    expect(getAction('pullFastForward')).toBeDefined();
    expect(getAction('pullMerge')).toBeDefined();
    for (const a of REF_ACTIONS) if (a.picker) expect(getPicker(a.picker)).toBeDefined();
  });

  it('needs a repository for the ref actions', () => {
    for (const a of REF_ACTIONS) expect(actionState(a, false)).toEqual({ enabled: false, reason: 'Open a repository first' });
    expect(actionState(getAction('repoSettings')!, false).enabled).toBe(false);
    expect(actionState(getAction('whatsNew')!, false).enabled).toBe(true);
  });

  it('needs a checked-out branch for branch-only actions', () => {
    useRepo({ branch: 'HEAD' });
    for (const id of ['branch.setUpstream', 'branch.pushTo', 'branch.pushAllRemotes', 'branch.squashMerge', 'link.openBranch', 'branch.fastForward',
      'push', 'forcePush', 'pull', 'pullFastForward', 'pullMerge', 'pullRebase']) {
      expect(actionState(getAction(id)!).reason).toMatch(/detached/);
    }
    expect(actionState(getAction('link.openRepo')!).enabled).toBe(true);
  });

  it('refuses the remote twin of the checked-out branch in the checkout picker', async () => {
    useRepo();
    const rows = await getPicker('checkout')!.load() as PickerItem[];
    const reason = (id: string) => rows.find(r => r.id === id)?.disabledReason;
    expect(reason('l:main')).toBe('Checked out');
    expect(reason('r:origin/main')).toBe('Checked out');
    expect(reason('r:origin/feature')).toBeUndefined();
  });

  it('fast-forwards the current branch only when it is strictly behind', () => {
    useRepo({ behind: 0 });
    expect(actionState(getAction('branch.fastForward')!).reason).toBe('The branch is not behind its upstream');
    useRepo({ behind: 2, ahead: 1 });
    expect(actionState(getAction('branch.fastForward')!).reason).toMatch(/commits not on its upstream/);
    useRepo({ behind: 2 });
    expect(actionState(getAction('branch.fastForward')!).enabled).toBe(true);
  });

  it('opens the dialogs: squash merge, push to, settings tabs, repository settings', () => {
    useRepo();
    getAction('branch.squashMerge')!.run();
    expect(activeModal()).toEqual({ name: 'merge', props: { squash: true } });
    getAction('branch.pushTo')!.run();
    expect(activeModal()).toEqual({ name: 'push-to', props: { branch: null } });
    getAction('settings.appearance')!.run();
    expect(activeModal()).toEqual({ name: 'settings', props: 'appearance' });
    getAction('settings.signing')!.run();
    expect(activeModal()).toEqual({ name: 'settings', props: 'signing' });
    getAction('repoSettings')!.run();
    expect(activeModal()).toEqual({ name: 'repo-settings', props: 'r1' });
  });

  it('opens the add remote dialog with the names in use', async () => {
    useRepo();
    getAction('remote.add')!.run();
    await vi.waitFor(() => expect(activeModal()).toEqual({ name: 'remote', props: { existing: ['origin', 'up'] } }));
  });

  it('offers to fork only remotes on GitHub, GitLab or Bitbucket', async () => {
    useRepo();
    const items = (await getPicker('remote-fork')!.load()) as PickerItem[];
    expect(items.map(i => [i.id, i.disabledReason])).toEqual([['origin', undefined], ['up', undefined]]);
    await getPicker('remote-fork')!.pick(items[0]);
    await vi.waitFor(() => expect(activeModal()).toEqual({ name: 'fork', props: { remoteUrl: REMOTES[0].url, existing: ['origin', 'up'] } }));
  });

  it('lists local branches to fast-forward or delete with the reason they cannot be', async () => {
    useRepo();
    const ff = (await getPicker('branch-fast-forward')!.load()) as PickerItem[];
    expect(ff.map(i => [i.id, i.disabledReason])).toEqual([['main', 'Up to date with origin/main'], ['feature', undefined], ['local-only', 'No upstream']]);
    const del = (await getPicker('branch-delete-remote')!.load()) as PickerItem[];
    expect(del.map(i => [i.id, i.disabledReason])).toEqual([['main', 'Checked out'], ['feature', undefined], ['local-only', 'No upstream']]);
  });

  it('lists remote branches to check out, without the remote HEAD', async () => {
    useRepo();
    const items = (await getPicker('checkout-remote')!.load()) as PickerItem[];
    expect(items.map(i => [i.id, i.detail])).toEqual([
      ['origin/main', 'checks out main'],
      ['origin/feature', 'checks out feature'],
      ['up/team/fix', 'creates a tracking branch'],
    ]);
  });

  it('pushes a picked tag to every remote', async () => {
    useRepo();
    const items = (await getPicker('tag-push')!.load()) as PickerItem[];
    expect(items).toEqual([{ id: 'v1.0.0', label: 'v1.0.0', detail: 'abcdef1', detailMono: true, mono: true }]);
    await getPicker('tag-push')!.pick(items[0]);
    expect(mockInvoke).toHaveBeenCalledWith('cmd_push_tag_remotes', { repoId: 'r1', tag: 'v1.0.0', remotes: null, interactive: true });
  });
});

describe('ref helpers', () => {
  it('explains why a branch cannot be fast-forwarded or deleted', () => {
    expect(fastForwardBlocker(branch({ behind: 1 }))).toBeUndefined();
    expect(fastForwardBlocker(branch({ behind: 1, ahead: 1 }))).toBe('Has commits not on origin/feature');
    expect(fastForwardBlocker(branch({ upstream: null }))).toBe('No upstream');
    // Only ahead: nothing to merge or rebase, so no "has commits not on" wording.
    expect(fastForwardBlocker(branch({ ahead: 2 }))).toBe('Ahead of origin/feature');
    expect(fastForwardBlocker(branch({}))).toBe('Up to date with origin/feature');
    expect(deleteBlocker(branch({ is_head: true }), false)).toBe('Checked out');
    expect(deleteBlocker(branch({ upstream: null }), false)).toBeUndefined();
    expect(deleteBlocker(branch({ upstream: null }), true)).toBe('No upstream');
  });

  it('links a local branch through its upstream and a remote branch through its remote', () => {
    expect(branchLink(branch({ upstream: 'team/fork/feat' }), ['team/fork', 'origin'])).toEqual({ target: { kind: 'branch', name: 'feat' }, remote: 'team/fork' });
    expect(branchLink(branch({ upstream: null }), ['origin'])).toBeNull();
    expect(remoteBranchLink('origin/feature/x', ['origin'])).toEqual({ target: { kind: 'branch', name: 'feature/x' }, remote: 'origin' });
  });

  it('names the fork service of a remote', () => {
    expect(forkService({ name: 'o', url: 'git@github.com:a/b.git', push_url: null })).toBe('GitHub');
    expect(forkService({ name: 'o', url: 'https://gitlab.com/a/b', push_url: null })).toBe('GitLab');
    expect(forkService({ name: 'o', url: 'https://bitbucket.org/a/b', push_url: null })).toBe('Bitbucket');
    expect(forkService({ name: 'o', url: 'https://git.example.com/a/b', push_url: null })).toBeNull();
    expect(forkService(undefined)).toBeNull();
  });

  it('offers each of the first remotes, then all of them', () => {
    expect(remoteChoices([])).toEqual([]);
    expect(remoteChoices(['origin'])).toEqual([['origin']]);
    expect(remoteChoices(['a', 'b', 'c', 'd', 'e'])).toEqual([['a'], ['b'], ['c'], ['d'], null]);
  });

  it('maps a selection over line rows to 1-based lines', () => {
    const el = document.createElement('div');
    for (const [n, text] of ['one', 'two', 'three'].entries()) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = `<span class="ln">${n + 1}</span><span class="code">${text}</span>`;
      el.appendChild(row);
    }
    document.body.appendChild(el);
    const code = (i: number) => el.querySelectorAll('.code')[i].firstChild!;
    const select = (a: Node, ao: number, b: Node, bo: number) => {
      const r = document.createRange();
      r.setStart(a, ao);
      r.setEnd(b, bo);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(r);
    };
    select(code(0), 1, code(1), 2);
    expect(selectedRows(el, '.row')).toEqual({ start: 1, end: 2 });
    // Ending before any text of the last row does not include it.
    select(code(0), 0, el.children[2], 0);
    expect(selectedRows(el, '.row')).toEqual({ start: 1, end: 2 });
    window.getSelection()!.removeAllRanges();
    expect(selectedRows(el, '.row')).toBeNull();
    el.remove();
  });
});
