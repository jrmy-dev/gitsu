import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'solid-js/web';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { invoke } from '@tauri-apps/api/core';
import { Graph } from '../components/Graph';
import { selectedCommitSha, setActiveRepoId, setCommitFilter, setOpenRepos, setSelectedCommitSha, type ManagedRepo } from '../stores/repoStore';
import { appSettings, setAppSettings } from '../stores/appStore';
import { jumpToMatch, matchInfo } from '../components/graph/graphStore';
import { updateGraphPrefs, withHidden } from '../components/graph/graphPrefs';
import type { CommitInfo } from '../types';

const mockInvoke = invoke as unknown as ReturnType<typeof vi.fn>;
const flush = () => new Promise(r => setTimeout(r, 0));

const repo: ManagedRepo = {
  id: 'r1', path: '/repos/render', name: 'render', branch: 'main', is_dirty: false, staged_count: 0, unstaged_count: 0,
  ahead: 0, behind: 0, last_fetch: null, opened_at: 0, last_accessed_at: 0,
};

function history(n: number): CommitInfo[] {
  return Array.from({ length: n }, (_, i) => ({
    sha: `${i}`.padStart(40, 'a'), parents: i < n - 1 ? [`${i + 1}`.padStart(40, 'a')] : [],
    author: 'Ann Lee', author_email: 'ann@x.com', date: 1_700_000_000 - i * 60,
    message: `feat: change ${i}\n\nBody ${i}`, message_short: `feat: change ${i}`,
    refs: i === 0 ? [{ name: 'main', kind: 'branch' as const, is_head: true }] : [],
  }));
}

let host: HTMLDivElement;
let dispose: (() => void) | undefined;
const rect = HTMLElement.prototype.getBoundingClientRect;
const sizes = ['offsetHeight', 'offsetWidth', 'clientHeight', 'clientWidth'] as const;
const saved = sizes.map(k => Object.getOwnPropertyDescriptor(HTMLElement.prototype, k));

beforeEach(() => {
  // The virtualizer needs a viewport height to render rows.
  HTMLElement.prototype.getBoundingClientRect = function () {
    return { x: 0, y: 0, top: 0, left: 0, bottom: 600, right: 900, width: 900, height: 600, toJSON() {} } as DOMRect;
  };
  for (const k of sizes) Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => (k.endsWith('Height') ? 600 : 900) });
  host = document.createElement('div');
  document.body.appendChild(host);
  setOpenRepos([repo]);
  setActiveRepoId('r1');
  const all = history(30);
  mockInvoke.mockReset();
  mockInvoke.mockImplementation((cmd: string, args: { skip: number; limit: number | null }) => {
    if (cmd === 'cmd_graph_commits') {
      const end = args.limit === null ? all.length : Math.min(all.length, args.skip + args.limit);
      return Promise.resolve({ commits: all.slice(args.skip, end), total: all.length, walk_id: 'w' });
    }
    if (cmd === 'cmd_list_stashes') return Promise.resolve([]);
    if (cmd === 'cmd_graph_search') {
      return Promise.resolve({ hits: [{ sha: all[25].sha, index: 25 }], next: all.length, done: true, total: all.length, walk_id: 'w' });
    }
    return Promise.resolve(null);
  });
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  host.remove();
  HTMLElement.prototype.getBoundingClientRect = rect;
  sizes.forEach((k, i) => { const d = saved[i]; if (d) Object.defineProperty(HTMLElement.prototype, k, d); });
  updateGraphPrefs(repo.path, () => ({ hidden: [], solo: [], hideStashes: false, pinned: null, smart: false }));
});

describe('graph rendering', () => {
  it('loads the first page, renders the columns and reloads when refs are hidden', async () => {
    dispose = render(() => <Graph repoId="r1" />, host);
    await flush(); await flush();
    expect(mockInvoke).toHaveBeenCalledWith('cmd_graph_commits', { repoId: 'r1', filter: null, skip: 0, limit: 2000, knownWalk: null });
    const headers = [...host.querySelectorAll('.gr-header [data-col]')].map(e => e.getAttribute('data-col'));
    expect(headers).toEqual(['refs', 'graph', 'message', 'author', 'date', 'sha']);
    const rows = host.querySelectorAll('.gr-row');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].querySelector('.gr-subject')?.textContent).toBe('change 0');
    expect(rows[0].querySelector('.gr-author-name')?.textContent).toBe('Ann Lee');
    expect(rows[0].querySelector('img.gr-avatar')?.getAttribute('src')).toMatch(/^data:image\/svg\+xml,/);
    expect(host.querySelector('.ref-pill-label')?.textContent).toBe('main');

    updateGraphPrefs(repo.path, p => withHidden(p, 'refs/tags/', true));
    await flush(); await flush();
    expect(mockInvoke).toHaveBeenCalledWith('cmd_graph_commits', { repoId: 'r1', filter: { hidden: ['refs/tags/'], solo: [] }, skip: 0, limit: 2000, knownWalk: null });
    expect(host.querySelector('.gr-h-btn[aria-label="1 hidden ref"]')).not.toBeNull();
  });

  it('multi-selects with Ctrl and Shift clicks and highlights a hovered branch', async () => {
    dispose = render(() => <Graph repoId="r1" />, host);
    await flush(); await flush();
    const rowEls = () => [...host.querySelectorAll<HTMLElement>('.gr-row')];
    const click = (i: number, init: MouseEventInit = {}) => rowEls()[i].dispatchEvent(new MouseEvent('click', { bubbles: true, ...init }));
    click(1);
    click(3, { ctrlKey: true });
    await flush();
    expect(rowEls().filter(r => r.classList.contains('selected'))).toHaveLength(2);
    expect(host.querySelector('.gr-multi-count')?.textContent).toBe('2 commits selected');
    expect([...host.querySelectorAll('.gr-multi-bar button')].map(b => b.textContent)).toContain('Compare');
    click(5, { shiftKey: true });
    await flush();
    expect(host.querySelector('.gr-multi-count')?.textContent).toBe('3 commits selected');
    click(2);
    await flush();
    expect(host.querySelector('.gr-multi-bar')).toBeNull();

    host.querySelector('.ref-pill')!.dispatchEvent(new MouseEvent('mouseenter'));
    await flush();
    expect(rowEls()[0].classList.contains('hl-fp')).toBe(true);
    expect(host.querySelectorAll('.gr-row.hl-off')).toHaveLength(0); // linear history: all reachable
    host.querySelector('.ref-pill')!.dispatchEvent(new MouseEvent('mouseleave'));
    await flush();
    expect(host.querySelectorAll('.gr-row.hl-on')).toHaveLength(0);
  });

  it('jumps to a search match beyond the loaded rows, loading them first', async () => {
    const before = appSettings();
    setAppSettings({ ...before, graph_initial_commits: 5, graph_lazy_loading: false });
    try {
      setSelectedCommitSha(null);
      dispose = render(() => <Graph repoId="r1" />, host);
      await flush(); await flush();
      expect(host.querySelector('.gr-more')?.textContent).toContain('5 of 30 commits loaded');
      setCommitFilter('change 25');
      await new Promise(r => setTimeout(r, 300));
      await flush();
      expect(mockInvoke).toHaveBeenCalledWith('cmd_graph_search', expect.objectContaining({ query: { text: 'change 25', authors: [] }, from: 0 }));
      expect(matchInfo()).toMatchObject({ count: 1, partial: false });
      jumpToMatch(1);
      await flush(); await flush(); await flush();
      expect(mockInvoke).toHaveBeenCalledWith('cmd_graph_commits', expect.objectContaining({ skip: 5 }));
      expect(selectedCommitSha()).toBe('25'.padStart(40, 'a'));
    } finally {
      setCommitFilter('');
      setAppSettings(before);
    }
  });
});
