import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createSignal, Show } from 'solid-js';
import { render } from 'solid-js/web';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { invoke } from '@tauri-apps/api/core';
import { RefContextMenu } from '../components/graph/RefContextMenu';
import { CommitContextMenu } from '../components/CommitContextMenu';
import { MenuItem, MenuShell, SubmenuItem } from '../components/graph/GraphMenu';
import { MultiCommitMenu } from '../components/graph/MultiCommitMenu';
import { rewriteAvailability, type ChainRow, type RewriteKind } from '../components/graph/rewrite';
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

/** Disabled menu rows are aria-disabled (still reachable with the arrows), not natively disabled. */
const off = (label: string) => item(label).getAttribute('aria-disabled') === 'true';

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
    await vi.waitFor(() => expect(item('Fast-forward to origin/feature').getAttribute('aria-disabled')).toBeNull());
    expect(item('Push to all remotes').getAttribute('aria-disabled')).toBeNull();
    expect(item('Delete branch and its remote branch…').getAttribute('aria-disabled')).toBeNull();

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
    item('Edit message…').click();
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
    await vi.waitFor(() => expect(item('Check out origin/feature').title).toBe('Switches to the local branch feature'));
    item('Check out origin/feature').click();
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
    // One dead row with the short reason, the full sentence as its title, instead of a note and two rows.
    await vi.waitFor(() => expect(item('Copy link or open on the web').title).toBe('origin is not on GitHub, GitLab or Bitbucket'));
    expect(off('Copy link or open on the web')).toBe(true);
    expect(item('Copy link or open on the web').querySelector('.gmenu-hint.reason')?.textContent).toBe('Not on a hosting service');
    expect(document.querySelector('.gmenu-note')).toBeNull();
    expect(() => item('Copy link to commit')).toThrow();
  });

  it('hides the rewrite rows when one reason blocks them all, keeping the heading and its note', async () => {
    dispose = render(() => (
      <CommitContextMenu commit={{ sha: 'abc', message_short: 'x', author: 'A', date: 0 }} repoId="r1" x={0} y={0} onClose={() => {}}
        rewrite={() => 'No branch is checked out'} onRewrite={() => {}} />
    ), host);
    await flush();
    expect([...document.querySelectorAll('.gmenu-section')].map(n => n.textContent)).toContain('Rewrite history');
    expect([...document.querySelectorAll('.gmenu-note')].map(n => n.textContent)).toContain('No branch is checked out');
    expect(() => item('Reword commit…')).toThrow();
  });
});

describe('ref menu links', () => {
  it('disables the branch links of a remote that is not hosted', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => (cmd === 'cmd_list_branches' ? BRANCHES : cmd === 'cmd_get_remotes' ? UNHOSTED : null));
    openRefMenu({ kind: 'remote', label: 'origin/feature', remotes: ['origin/feature'], isHead: false });
    await vi.waitFor(() => expect(item('Copy link or open on the web').title).toBe('origin is not on GitHub, GitLab or Bitbucket'));
    expect(off('Copy link or open on the web')).toBe(true);
    expect(() => item('Copy link to branch')).toThrow();
    expect(() => item('Open branch on the web')).toThrow();
  });

  it('keeps them for a hosted remote', async () => {
    openRefMenu({ kind: 'remote', label: 'origin/feature', remotes: ['origin/feature'], isHead: false });
    await vi.waitFor(() => expect(item('Copy link to branch').getAttribute('aria-disabled')).toBeNull());
  });
});

describe('menu item reasons', () => {
  it('shows the title of a disabled row as its reason, and never a hint', () => {
    dispose = render(() => (
      <>
        <MenuItem label="Show all commits" disabled title="All loaded" onClick={() => {}} />
        <MenuItem label="Move down" disabled hint="Alt+↓" onClick={() => {}} />
        <MenuItem label="Fast-forward" disabled title="Has commits not on origin/main" onClick={() => {}} />
        <MenuItem label="Fast-forward ahead" disabled title="Ahead of origin/main" onClick={() => {}} />
        <MenuItem label="Fast-forward even" disabled title="Up to date with origin/main" onClick={() => {}} />
      </>
    ), host);
    expect(item('Show all commits').querySelector('.gmenu-hint.reason')?.textContent).toBe('All loaded');
    expect(item('Move down').querySelector('.gmenu-hint')).toBeNull();
    expect(item('Fast-forward').querySelector('.gmenu-hint.reason')?.textContent).toBe('Diverged from upstream');
    expect(item('Fast-forward').title).toBe('Has commits not on origin/main');
    expect(item('Fast-forward ahead').querySelector('.gmenu-hint.reason')?.textContent).toBe('Ahead of upstream');
    expect(item('Fast-forward even').querySelector('.gmenu-hint.reason')?.textContent).toBe('Up to date');
  });

  it('words each history blocker by what it is, the same way in the note and on the row', () => {
    dispose = render(() => (
      <>
        <MenuItem label="Drop range" disabled title="Merge commit in range: use Interactive rebase" onClick={() => {}} />
        <MenuItem label="Drop merge" disabled title="Merge commits cannot be rewritten from the graph" onClick={() => {}} />
        <MenuItem label="Drop other" disabled title="Only commits of the current branch can be rewritten" onClick={() => {}} />
        <MenuItem label="Cherry-pick here" disabled title="main already contains this commit" onClick={() => {}} />
        <MenuItem label="Rebase detached" disabled title="No branch is checked out" onClick={() => {}} />
      </>
    ), host);
    const reason = (label: string) => item(label).querySelector('.gmenu-hint.reason')?.textContent;
    expect(reason('Drop range')).toBe('Merge commit in range');
    expect(reason('Drop merge')).toBe('Merge commit');
    expect(reason('Drop other')).toBe('Not on this branch');
    expect(reason('Cherry-pick here')).toBe('Already on this branch');
    expect(reason('Rebase detached')).toBe('Detached HEAD');
  });

  it('does not call two plain commits a merge when the merge sits between them', () => {
    // c4 -> m (merge of c2 and o1) -> c2: c4 and c2 are plain commits, the merge is in their range.
    const rows: ChainRow[] = [
      { sha: 'c4', parents: ['m'], kind: 'commit' },
      { sha: 'm', parents: ['c2', 'o1'], kind: 'commit' },
      { sha: 'c2', parents: ['c1'], kind: 'commit' },
    ];
    const rewrite = (kind: RewriteKind) => rewriteAvailability(kind, ['c2', 'c4'], rows, 'c4');
    dispose = render(() => (
      <MultiCommitMenu repoId="r1" count={2} compare={null} oldestFirst={['c2', 'c4']} newestFirst={['c4', 'c2']}
        rewrite={rewrite} x={0} y={0} onClear={() => {}} onClose={() => {}} />
    ), host);
    // Squash and drop share the reason: the note says it once and both rows are left out.
    expect([...document.querySelectorAll('.gmenu-note')].map(n => n.textContent)).toContain('Squash and drop: merge commit in range');
    expect(() => item('Drop 2 commits…')).toThrow();
    expect(() => item('Squash 2 commits…')).toThrow();
  });
});

describe('menus when their data fails to load', () => {
  it('keeps the ref menu on screen instead of throwing to the app error boundary', async () => {
    mockInvoke.mockImplementation(async () => { throw new Error('backend down'); });
    openRefMenu({ kind: 'branch', label: 'feature', local: 'feature', remotes: [], isHead: false });
    await flush();
    await flush();
    expect(off('Push to…')).toBe(true);
  });
});

describe('disabled menu rows', () => {
  it('stay focusable, say they are disabled and do nothing on click', () => {
    const onClick = vi.fn();
    dispose = render(() => <MenuItem label="Drop other" disabled title="Only commits of the current branch can be rewritten" onClick={onClick} />, host);
    const row = item('Drop other');
    expect(row.disabled).toBe(false);
    expect(row.getAttribute('aria-disabled')).toBe('true');
    row.click();
    expect(onClick).not.toHaveBeenCalled();
  });

  it('names the detached HEAD case without a branch', () => {
    dispose = render(() => <MenuItem label="Cherry-pick" disabled title="HEAD already contains this commit" onClick={() => {}} />, host);
    expect(item('Cherry-pick').querySelector('.gmenu-hint.reason')?.textContent).toBe('Already in HEAD');
  });
});

describe('submenus', () => {
  function openSubmenuHost(onClose = vi.fn(), onExplain = vi.fn()) {
    dispose = render(() => (
      <MenuShell x={0} y={0} onClose={onClose} label="Test menu">
        <MenuItem label="First" onClick={() => {}} />
        <SubmenuItem label="AI">
          <MenuItem label="Explain with AI" onClick={onExplain} />
          <MenuItem label="Recompose later commits with AI…" onClick={() => {}} />
        </SubmenuItem>
      </MenuShell>
    ), host);
    return { onClose, onExplain };
  }
  const key = (k: string) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  it('marks its row as a menu button, closed until opened', () => {
    openSubmenuHost();
    const row = item('AI');
    expect(row.getAttribute('aria-haspopup')).toBe('menu');
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.gmenu-submenu')).toBeNull();
  });

  it('opens with the Right arrow, focusing its first item, and closes with the Left arrow back to its row', async () => {
    const { onClose } = openSubmenuHost();
    const row = item('AI');
    row.focus();
    key('ArrowRight');
    await flush();
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(item('Explain with AI'));
    key('ArrowDown');
    expect(document.activeElement).toBe(item('Recompose later commits with AI…'));
    key('ArrowLeft');
    await flush();
    expect(document.querySelector('.gmenu-submenu')).toBeNull();
    expect(document.activeElement).toBe(row);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes only itself on Escape, then Escape closes the menu', async () => {
    const { onClose } = openSubmenuHost();
    const row = item('AI');
    row.focus();
    // A click with detail 0 is what Enter or Space produce on a button.
    row.click();
    await flush();
    expect(document.querySelector('.gmenu-submenu')).not.toBeNull();
    item('Explain with AI').focus();
    key('Escape');
    await flush();
    expect(document.querySelector('.gmenu-submenu')).toBeNull();
    expect(document.activeElement).toBe(row);
    expect(onClose).not.toHaveBeenCalled();
    key('Escape');
    expect(onClose).toHaveBeenCalled();
  });

  it('runs a submenu item', async () => {
    const { onExplain } = openSubmenuHost();
    item('AI').focus();
    key('ArrowRight');
    await flush();
    item('Explain with AI').click();
    expect(onExplain).toHaveBeenCalled();
  });
});

describe('menus hide rows that can never run', () => {
  it('leaves out Check out, Push to all remotes and Fast-forward where they cannot apply', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => (cmd === 'cmd_list_branches'
      ? [...BRANCHES, { name: 'solo', is_local: true, is_head: false, target_sha: 'd4' }]
      : cmd === 'cmd_get_remotes' ? [REMOTES[0]] : null));
    openRefMenu({ kind: 'branch', label: 'main', local: 'main', remotes: [], isHead: true });
    await vi.waitFor(() => item('Change upstream…'));
    expect(() => item('Check out main')).toThrow();
    expect(() => item('Push to all remotes')).toThrow();
    // Up to date with its upstream: fast-forward can never apply, no row.
    expect(() => item('Fast-forward to origin/main')).toThrow();
    // The checked-out branch: one note names the action, no dead delete rows.
    expect(() => item('Delete branch…')).toThrow();
    expect(() => item('Force delete branch…')).toThrow();
    expect([...document.querySelectorAll('.gmenu-note')].map(n => n.textContent)).toContain('Delete: switch to another branch first');
    // The header names the configured upstream, not the remote refs on the commit.
    expect(document.querySelector('.gmenu-header .gmenu-sub')?.textContent).toBe('Tracks origin/main');
    dispose?.();

    openRefMenu({ kind: 'branch', label: 'feature', local: 'feature', remotes: [], isHead: false });
    await vi.waitFor(() => expect(off('Fast-forward to origin/feature')).toBe(false));
    // A plain delete loses nothing Undo cannot bring back: not red. Force delete stays red.
    expect(item('Delete branch…').classList.contains('danger')).toBe(false);
    expect(item('Force delete branch…').classList.contains('danger')).toBe(true);
    dispose?.();

    openRefMenu({ kind: 'branch', label: 'solo', local: 'solo', remotes: [], isHead: false });
    await vi.waitFor(() => item('Check out solo'));
    await flush();
    expect(() => item('Fast-forward to upstream')).toThrow();
  });

  it('commit menu: no cherry-pick or soft and mixed reset on the current commit, one note for a partly blocked group', async () => {
    const rewrite = (k: RewriteKind) => (k === 'move-up' ? 'Already the newest commit of the branch' : true);
    dispose = render(() => (
      <CommitContextMenu commit={{ sha: 'abc', message_short: 'feat(ui): tidy menus', author: 'A', date: 0 }} repoId="r1" isHead x={0} y={0}
        onClose={() => {}} rewrite={rewrite} onRewrite={() => {}} />
    ), host);
    await flush();
    expect(() => item('Cherry-pick commit')).toThrow();
    expect(() => item('Soft reset…')).toThrow();
    expect(() => item('Mixed reset…')).toThrow();
    expect([...document.querySelectorAll('.gmenu-note')].map(n => n.textContent)).toEqual(
      expect.arrayContaining(['Move up: already the newest', 'Reset: this is the current commit']));
    // A heading over a lone note named nothing: the note names the action instead.
    expect([...document.querySelectorAll('.gmenu-section')].map(n => n.textContent)).not.toContain('Reset current branch here');
    expect(() => item('Move commit up')).toThrow();
    expect(item('Move commit down')).toBeDefined();
    // Undo brings a dropped commit back: not red. Hard reset stays red, pinned in the tail group.
    expect(item('Drop commit…').classList.contains('danger')).toBe(false);
    expect(item('Hard reset current branch here…').closest('.gmenu-tail')).not.toBeNull();
    // The conventional prefix is the muted kind; the subject leads.
    expect(document.querySelector('.gmenu-header .gmenu-kind')?.textContent).toBe('feat(ui)');
    expect(document.querySelector('.gmenu-header .gmenu-title')?.textContent).toBe('tidy menus');
  });

  it('fast-forward: a row only when behind, disabled when diverged', async () => {
    const withFeature = (b: Partial<BranchInfo>) => async (cmd: string) => (cmd === 'cmd_list_branches'
      ? [BRANCHES[0], { ...BRANCHES[1], ...b }, BRANCHES[2]] : cmd === 'cmd_get_remotes' ? REMOTES : null);
    mockInvoke.mockImplementation(withFeature({ ahead: 2, behind: 3 }));
    openRefMenu({ kind: 'branch', label: 'feature', local: 'feature', remotes: [], isHead: false });
    await vi.waitFor(() => expect(item('Fast-forward to origin/feature').querySelector('.gmenu-hint.reason')?.textContent).toBe('Diverged from upstream'));
    expect(off('Fast-forward to origin/feature')).toBe(true);
    dispose?.();

    mockInvoke.mockImplementation(withFeature({ ahead: 2, behind: 0 }));
    openRefMenu({ kind: 'branch', label: 'feature', local: 'feature', remotes: [], isHead: false });
    await vi.waitFor(() => item('Change upstream…'));
    expect(() => item('Fast-forward to origin/feature')).toThrow();
  });

  it('commit menu on a merge commit: the group note covers Drop, no dead row', async () => {
    const rows: ChainRow[] = [
      { sha: 'c4', parents: ['m'], kind: 'commit' },
      { sha: 'm', parents: ['c2', 'o1'], kind: 'commit' },
      { sha: 'c2', parents: [], kind: 'commit' },
    ];
    dispose = render(() => (
      <CommitContextMenu commit={{ sha: 'm', message_short: 'Merge o1', author: 'A', date: 0 }} repoId="r1" x={0} y={0}
        onClose={() => {}} rewrite={(k) => rewriteAvailability(k, ['m'], rows, 'c4')} onRewrite={() => {}} />
    ), host);
    await flush();
    expect([...document.querySelectorAll('.gmenu-note')].map(n => n.textContent)).toContain('Merge commits cannot be rewritten from the graph');
    expect(() => item('Drop commit…')).toThrow();
    expect(() => item('Reword commit…')).toThrow();
  });

  it('commit menu: the notes of a partly blocked group name the rows left out', async () => {
    const rows: ChainRow[] = [
      { sha: 'c4', parents: ['c3'], kind: 'commit' },
      { sha: 'c3', parents: ['m'], kind: 'commit' },
      { sha: 'm', parents: ['c2', 'o1'], kind: 'commit' },
    ];
    dispose = render(() => (
      <CommitContextMenu commit={{ sha: 'c3', message_short: 'x', author: 'A', date: 0 }} repoId="r1" x={0} y={0}
        onClose={() => {}} rewrite={(k) => rewriteAvailability(k, ['c3'], rows, 'c4')} onRewrite={() => {}} />
    ), host);
    await flush();
    expect([...document.querySelectorAll('.gmenu-note')].map(n => n.textContent)).toContain('Move down and fixup: parent is a merge commit');
    expect(item('Move commit up')).toBeDefined();
  });
});
