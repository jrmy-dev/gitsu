import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createSignal, Show } from 'solid-js';
import { render } from 'solid-js/web';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { invoke } from '@tauri-apps/api/core';
import { RefContextMenu } from '../components/graph/RefContextMenu';
import { CommitContextMenu } from '../components/CommitContextMenu';
import type { RefGroup } from '../components/graph/graphModel';
import { activeModal, closeModal } from '../stores/appStore';
import type { BranchInfo } from '../types';

const mockInvoke = vi.mocked(invoke);

const BRANCHES: BranchInfo[] = [
  { name: 'main', is_local: true, is_head: true, target_sha: 'a1', upstream: 'origin/main', ahead: 0, behind: 0 },
  { name: 'feature', is_local: true, is_head: false, target_sha: 'b2', upstream: 'origin/feature', ahead: 0, behind: 3 },
  { name: 'origin/feature', is_local: false, is_head: false, target_sha: 'c3' },
];
const REMOTES = [
  { name: 'origin', url: 'https://github.com/acme/app.git', push_url: null, hosted: true },
  { name: 'fork', url: 'https://github.com/me/app.git', push_url: null, hosted: true },
];
const UNHOSTED = [{ name: 'origin', url: 'ssh://git@build.local/app.git', push_url: null, hosted: false }];

let host: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'cmd_list_branches') return BRANCHES;
    if (cmd === 'cmd_get_remotes') return REMOTES;
    if (cmd === 'cmd_hosting_link') return 'https://github.com/acme/app/commit/abc';
    return null;
  });
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  host.remove();
  closeModal();
  document.body.innerHTML = '';
});

const flush = () => new Promise(r => setTimeout(r, 0));

function item(label: string): HTMLButtonElement {
  const el = [...document.querySelectorAll<HTMLButtonElement>('.gmenu-item')].find(b => b.querySelector('.gmenu-label')?.textContent === label);
  if (!el) throw new Error(`menu item "${label}" not found`);
  return el;
}

function openRefMenu(group: RefGroup) {
  const [open, setOpen] = createSignal<RefGroup | null>(group);
  dispose = render(() => (
    <Show when={open()}>
      {(g) => <RefContextMenu repoId="r1" sha="b2" groups={[g()]} group={g()} x={0} y={0} onPick={() => {}} onClose={() => setOpen(null)} />}
    </Show>
  ), host);
  return open;
}

describe('graph ref menu', () => {
  it('enables the branch items that need its upstream once loaded, and runs them after closing', async () => {
    const open = openRefMenu({ kind: 'branch', label: 'feature', local: 'feature', remotes: [], isHead: false });
    await vi.waitFor(() => expect(item('Fast-forward to origin/feature').disabled).toBe(false));
    expect(item('Push to all remotes').disabled).toBe(false);
    expect(item('Delete local and origin/feature…').disabled).toBe(false);

    item('Push to…').click();
    await flush();
    expect(open()).toBeNull();
    expect(activeModal()).toEqual({ name: 'push-to', props: { branch: 'feature' } });
  });

  it('opens the merge dialog for the branch and the tag message for a tag', async () => {
    openRefMenu({ kind: 'branch', label: 'feature', local: 'feature', remotes: [], isHead: false });
    await vi.waitFor(() => item('Merge feature into main…'));
    item('Merge feature into main…').click();
    await flush();
    expect(activeModal()).toEqual({ name: 'merge', props: { fromBranch: 'feature' } });
    dispose?.();

    openRefMenu({ kind: 'tag', label: 'v1.0.0', remotes: [], isHead: false });
    await vi.waitFor(() => item('Push v1.0.0 to all remotes'));
    expect(item('Push v1.0.0 to origin')).toBeDefined();
    item('Message…').click();
    await flush();
    expect(activeModal()).toEqual({ name: 'tag-message', props: { name: 'v1.0.0' } });
  });

  it('checks out a remote branch through the diverged checkout when its local branch differs', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'cmd_list_branches') return BRANCHES;
      if (cmd === 'cmd_get_remotes') return REMOTES;
      if (cmd === 'cmd_remote_checkout_status') return { local: 'feature', local_exists: true, same: false, ahead: 0, behind: 1, unpushed: [], is_head: false };
      return null;
    });
    openRefMenu({ kind: 'remote', label: 'origin/feature', remotes: ['origin/feature'], isHead: false });
    await vi.waitFor(() => expect(item('Checkout origin/feature').querySelector('.gmenu-hint')?.textContent).toBe('as feature'));
    item('Checkout origin/feature').click();
    await vi.waitFor(() => expect(activeModal()?.name).toBe('diverged-checkout'));
    expect(mockInvoke).not.toHaveBeenCalledWith('cmd_checkout', expect.anything());
  });
});

describe('commit menu links', () => {
  it('copies the hosting link of the commit', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const [open, setOpen] = createSignal(true);
    dispose = render(() => (
      <Show when={open()}>
        <CommitContextMenu commit={{ sha: 'abc', message_short: 'x', author: 'A', date: 0 }} repoId="r1" x={0} y={0} onClose={() => setOpen(false)} />
      </Show>
    ), host);
    item('Copy link to commit').click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('https://github.com/acme/app/commit/abc'));
    expect(mockInvoke).toHaveBeenCalledWith('cmd_hosting_link', { repoId: 'r1', target: { kind: 'commit', sha: 'abc' }, remote: null });
  });

  it('disables the links when no remote is on a hosting service, saying why', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => (cmd === 'cmd_get_remotes' ? UNHOSTED : null));
    dispose = render(() => <CommitContextMenu commit={{ sha: 'abc', message_short: 'x', author: 'A', date: 0 }} repoId="r1" x={0} y={0} onClose={() => {}} />, host);
    await vi.waitFor(() => expect(item('Copy link to commit').title).toContain('No GitHub, GitLab or Bitbucket remote'));
    expect(item('Copy link to commit').disabled).toBe(true);
    expect(item('Open commit on the web').disabled).toBe(true);
  });
});

describe('ref menu links', () => {
  it('disables the branch links of a remote that is not hosted', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => (cmd === 'cmd_list_branches' ? BRANCHES : cmd === 'cmd_get_remotes' ? UNHOSTED : null));
    openRefMenu({ kind: 'remote', label: 'origin/feature', remotes: ['origin/feature'], isHead: false });
    await vi.waitFor(() => expect(item('Copy link to branch').title).toContain('origin is not on'));
    expect(item('Copy link to branch').disabled).toBe(true);
    expect(item('Open branch on the web').title).toBe('origin is not on GitHub, GitLab or Bitbucket (other servers: Settings › Accounts)');
  });

  it('keeps them for a hosted remote', async () => {
    openRefMenu({ kind: 'remote', label: 'origin/feature', remotes: ['origin/feature'], isHead: false });
    await vi.waitFor(() => expect(item('Copy link to branch').disabled).toBe(false));
  });
});

describe('menus when their data fails to load', () => {
  it('keeps the ref menu on screen instead of throwing to the app error boundary', async () => {
    mockInvoke.mockImplementation(async () => { throw new Error('backend down'); });
    openRefMenu({ kind: 'branch', label: 'feature', local: 'feature', remotes: [], isHead: false });
    await flush();
    await flush();
    expect(item('Push to…').disabled).toBe(true);
  });
});

