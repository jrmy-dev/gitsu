import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const blocked = vi.hoisted(() => ({ reason: null as string | null }));
vi.mock('../stores/operationState', () => ({ stashBlockedReason: () => blocked.reason }));
vi.mock('../components/Toast', () => ({ showToast: vi.fn() }));
vi.mock('../components/ConfirmDialog', () => ({ confirm: vi.fn(), confirmChoice: vi.fn(), promptText: vi.fn(async () => null) }));

import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from '../components/Toast';
import { confirmChoice, promptText } from '../components/ConfirmDialog';
import { dirtyApplyOptions, prepareStashApply, renameStash, stashMessageText, stashPaths } from '../stashActions';
import { Stash } from '../components/modals/Stash';
import { setActiveRepoId, setOpenRepos, type ManagedRepo } from '../stores/repoStore';

describe('dirtyApplyOptions', () => {
  it('applies directly on a clean tree', () => {
    expect(dirtyApplyOptions({ dirty: false, overlapping: [] })).toEqual(['apply']);
  });
  it('offers apply anyway only without overlapping files', () => {
    expect(dirtyApplyOptions({ dirty: true, overlapping: [] })).toEqual(['apply', 'stash-first', 'cancel']);
    expect(dirtyApplyOptions({ dirty: true, overlapping: ['a.txt'] })).toEqual(['stash-first', 'cancel']);
  });
});

describe('stashMessageText', () => {
  it("drops Git's branch prefix", () => {
    expect(stashMessageText('On main: fix the build')).toBe('fix the build');
    expect(stashMessageText('WIP on feat/x: 1234567 subject')).toBe('1234567 subject');
    expect(stashMessageText('custom message: with colon')).toBe('custom message: with colon');
  });
});

describe('stashPaths while a commit is pending', () => {
  it('refuses with a warning before asking for a message', async () => {
    blocked.reason = 'Commit or abort the merge first';
    expect(await stashPaths('r', ['a.txt'])).toBe(false);
    expect(showToast).toHaveBeenCalledWith('Commit or abort the merge first', 'warn');
    expect(promptText).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
  it('asks for a message when nothing blocks the stash', async () => {
    blocked.reason = null;
    vi.mocked(showToast).mockClear();
    expect(await stashPaths('r', ['a.txt'])).toBe(false);
    expect(promptText).toHaveBeenCalledOnce();
    expect(showToast).not.toHaveBeenCalled();
  });
});

describe('stash dialog titles', () => {
  it('names the stash by its message, as the stash list does', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ dirty: true, overlapping: [] });
    vi.mocked(confirmChoice).mockResolvedValueOnce('cancel');
    expect(await prepareStashApply('r', 0, 'Pop', 'On main: fix the build')).toBeNull();
    expect(vi.mocked(confirmChoice).mock.calls[0][0].title).toBe('Pop “fix the build” over uncommitted changes?');
    await renameStash('r', { index: 2, message: 'WIP on main: 1234567 subject' } as never);
    expect(vi.mocked(promptText).mock.calls.at(-1)![0].title).toBe('Rename stash “1234567 subject”');
  });
});

describe('stash dialog while a commit is pending', () => {
  it('refuses with the shared warning instead of stashing the resolved files away', async () => {
    blocked.reason = 'Commit or abort the merge first';
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue({ staged: [], unstaged: [], untracked: [] } as never);
    vi.mocked(showToast).mockClear();
    setOpenRepos([{ id: 'r1', name: 'r', path: '/r', branch: 'main' } as ManagedRepo]);
    setActiveRepoId('r1');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => createComponent(Stash, {}), host);
    await new Promise(r => setTimeout(r, 0));
    [...document.querySelectorAll<HTMLButtonElement>('.btn-primary')].find(b => b.textContent === 'Stash')!.click();
    await new Promise(r => setTimeout(r, 0));
    expect(showToast).toHaveBeenCalledWith('Commit or abort the merge first', 'warn');
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'cmd_stash_create' || cmd === 'cmd_stash_paths')).toBe(false);
    dispose();
    host.remove();
    setActiveRepoId(null);
    setOpenRepos([]);
    blocked.reason = null;
  });
});
