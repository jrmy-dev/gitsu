import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === 'cmd_list_branches'
    ? [{ name: 'main', is_local: true, is_head: true, target_sha: 'a1', upstream: null }, { name: 'feature', is_local: true, is_head: false, target_sha: 'b2', upstream: null }]
    : cmd.startsWith('cmd_list_') || cmd === 'cmd_get_remotes' ? [] : null)),
}));

import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import { Sidebar } from '../components/Sidebar';
import { setActiveRepoId, setOpenRepos, setRepoVersion, type ManagedRepo } from '../stores/repoStore';
import { maximizedState, parseHiddenSections, SIDEBAR_SECTION_KEYS, toggleHiddenSection } from '../utils/sidebarSections';

describe('sidebar sections', () => {
  it('keeps only known hidden keys, in sidebar order', () => {
    expect(parseHiddenSections(['tags', 'nope', 'local'])).toEqual(['local', 'tags']);
    expect(parseHiddenSections('tags')).toEqual([]);
    expect(parseHiddenSections(null)).toEqual([]);
  });

  it('lists the sections in the order the sidebar renders them', () => {
    expect(SIDEBAR_SECTION_KEYS).toEqual(['local', 'remotes', 'prs', 'tags', 'stash', 'worktrees', 'submodules', 'gitflow', 'lfs']);
    expect(parseHiddenSections(['lfs', 'gitflow'])).toEqual(['gitflow', 'lfs']);
  });

  it('toggles visibility', () => {
    expect(toggleHiddenSection([], 'tags')).toEqual(['tags']);
    expect(toggleHiddenSection(['local', 'tags'], 'tags')).toEqual(['local']);
    expect(toggleHiddenSection(['tags'], 'local')).toEqual(['local', 'tags']);
  });

  it('maximizes one section and collapses the others', () => {
    const before = { local: true, remotes: true, prs: false, tags: false };
    expect(maximizedState(before, 'tags')).toEqual({ local: false, remotes: false, prs: false, tags: true });
    expect(maximizedState(before, 'gitflow')).toMatchObject({ local: false, gitflow: true });
  });
});

describe('sidebar focus across a refresh', () => {
  it('hands the focus back to the same row when the lists reload', async () => {
    const repo = { id: 'r1', path: 'C:/repo', name: 'repo', branch: 'main', is_dirty: false, staged_count: 0, unstaged_count: 0, ahead: 0, behind: 0, last_fetch: null } as ManagedRepo;
    setOpenRepos([repo]);
    setActiveRepoId('r1');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => createComponent(Sidebar, {}), host);
    const row = () => host.querySelector<HTMLElement>('[data-key="sidebar-branch-row:feature"]');
    await vi.waitFor(() => expect(row()).not.toBeNull());
    const first = row()!;
    first.focus();
    expect(document.activeElement).toBe(first);

    // An equal snapshot still rebuilds the rows: the focus must not fall to <body>.
    setRepoVersion(v => v + 1);
    await vi.waitFor(() => expect(row()).not.toBe(first));
    await vi.waitFor(() => expect((document.activeElement as HTMLElement | null)?.dataset.key).toBe('sidebar-branch-row:feature'));
    dispose();
    host.remove();
    setOpenRepos([]);
    setActiveRepoId(null);
  });
});
