import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
// The real editor needs CodeMirror; a stand-in shows which file and text it was given.
vi.mock('../components/fileview/FileEditor', () => ({
  default: (p: { path: string; file: { text: string | null } }) => {
    const el = document.createElement('div');
    el.className = 'fake-editor';
    el.textContent = `${p.path}:${p.file.text}`;
    return el;
  },
}));

import { invoke } from '@tauri-apps/api/core';
import { renderMarkdown } from '../utils/markdown';
import { FileViewPanel } from '../components/fileview/FileViewPanel';
import { FileHistoryView } from '../components/fileview/FileHistoryView';
import { closeFileView, fileView, openFileView, setLeaveGuard, WORKTREE, type FileViewState } from '../stores/fileViewStore';
import { activeRepoId, setActiveRepoId, setOpenRepos, switchRepo, type ManagedRepo } from '../stores/repoStore';
import { closeTab } from '../stores/tabStore';
import type { FileContentDTO, FileHistoryEntry } from '../types';

const mockInvoke = invoke as unknown as ReturnType<typeof vi.fn>;
const flush = () => new Promise(r => setTimeout(r, 0));

let host: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(() => Promise.resolve(null));
});
afterEach(async () => {
  dispose?.();
  dispose = undefined;
  setLeaveGuard(null);
  await closeFileView();
  host.remove();
  document.body.innerHTML = '';
});

function content(text: string, extra: Partial<FileContentDTO> = {}): FileContentDTO {
  return { text, size: text.length, binary: false, lfs_pointer: false, too_large: false, encoding: 'UTF-8', bom: false, stamp: { mtime_ms: 1, size: text.length }, ...extra };
}

describe('markdown preview never fetches through attributes or media', () => {
  it('drops background, poster, srcset, ping and media elements', () => {
    const html = renderMarkdown([
      '<table><tr><td background="https://tracker.example/t.png">cell</td></tr></table>',
      '<video poster="https://tracker.example/p.png" src="https://x/v.mp4"><source src="https://x/s.mp4"></video>',
      '<audio src="https://x/a.mp3"></audio>',
      '<picture><source srcset="https://x/i.png"></picture>',
      '<a href="https://example.com" ping="https://tracker.example/ping">link</a>',
    ].join('\n'));
    expect(html).toContain('cell');
    expect(html).toContain('link');
    for (const bad of ['background', 'poster', 'srcset', 'ping', '<video', '<audio', '<source', '<picture', 'tracker.example']) {
      expect(html).not.toContain(bad);
    }
  });
});

describe('file view switching while editing', () => {
  it('a different file never reuses the open editor', async () => {
    mockInvoke.mockImplementation((cmd: string, args: { path: string }) =>
      cmd === 'cmd_read_file' ? Promise.resolve(content(`text of ${args.path}`)) : Promise.resolve(null));
    const [view, setView] = createSignal<FileViewState>({ repoId: 'r1', path: 'a.txt', tab: 'file', rev: WORKTREE, edit: true });
    dispose = render(() => <FileViewPanel view={view()} />, host);
    await flush(); await flush();
    expect(host.querySelector('.fake-editor')?.textContent).toBe('a.txt:text of a.txt');

    setView({ repoId: 'r1', path: 'b.txt', tab: 'file', rev: WORKTREE, edit: false });
    await flush(); await flush();
    expect(host.querySelector('.fake-editor')).toBeNull();
    expect(host.textContent).toContain('text of b.txt');
    expect(host.textContent).not.toContain('text of a.txt');

    setView({ repoId: 'r1', path: 'c.txt', tab: 'file', rev: WORKTREE, edit: true });
    await flush(); await flush();
    expect(host.querySelector('.fake-editor')?.textContent).toBe('c.txt:text of c.txt');
  });

  it('"Edit" on a file the editor refuses falls back to the viewer with its toolbar', async () => {
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === 'cmd_read_file' ? Promise.resolve(content('caf�', { lossy: true })) : Promise.resolve(null));
    dispose = render(() => <FileViewPanel view={{ repoId: 'r1', path: 'latin.txt', tab: 'file', rev: WORKTREE, edit: true }} />, host);
    await flush(); await flush();
    expect(host.querySelector('.fake-editor')).toBeNull();
    expect(host.querySelector('.fv-encoding')).not.toBeNull();
    const edit = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Edit');
    expect(edit?.disabled).toBe(true);
    expect(edit?.title).toMatch(/encoding/);
  });
});

describe('blame uses the encoding chosen in the file view', () => {
  it('passes the per-file encoding to cmd_get_file_blame', async () => {
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === 'cmd_read_file' ? Promise.resolve(content('café')) : Promise.resolve(null));
    const [view, setView] = createSignal<FileViewState>({ repoId: 'r1', path: 'enc.txt', tab: 'file', rev: WORKTREE });
    dispose = render(() => <FileViewPanel view={view()} />, host);
    await flush(); await flush();
    const select = host.querySelector<HTMLSelectElement>('.fv-encoding select')!;
    select.value = 'windows-1252';
    select.dispatchEvent(new Event('change'));
    await flush();

    setView({ repoId: 'r1', path: 'enc.txt', tab: 'blame', rev: WORKTREE });
    await flush();
    expect(mockInvoke).toHaveBeenCalledWith('cmd_get_file_blame', { repoId: 'r1', path: 'enc.txt', rev: null, encoding: 'windows-1252' });

    setView({ repoId: 'r1', path: 'other.txt', tab: 'blame', rev: WORKTREE });
    await flush();
    expect(mockInvoke).toHaveBeenCalledWith('cmd_get_file_blame', { repoId: 'r1', path: 'other.txt', rev: null, encoding: null });
  });
});

describe('file history actions use the path of the selected commit', () => {
  it('opens blame / file view at the old name for commits before a rename', async () => {
    const entry = (sha: string, path: string, status: string, old_path: string | null = null): FileHistoryEntry =>
      ({ sha, parents: [], author: 'A', author_email: 'a@x', date: 0, message: `m ${sha}`, path, old_path, status });
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'cmd_file_history') return Promise.resolve([entry('c2', 'new.txt', 'R', 'old.txt'), entry('c1', 'old.txt', 'A')]);
      if (cmd === 'cmd_get_diff') return Promise.resolve('');
      return Promise.resolve(null);
    });
    await openFileView('r1', 'new.txt', 'history');
    dispose = render(() => <FileHistoryView repoId="r1" path="new.txt" />, host);
    await flush(); await flush();
    const commitBtn = [...host.querySelectorAll<HTMLButtonElement>('.fv-commit')].find(b => b.textContent?.includes('m c1'));
    commitBtn!.click();
    await flush();
    const viewFile = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'View file');
    viewFile!.click();
    await flush();
    expect(fileView()).toMatchObject({ tab: 'file', rev: 'c1', path: 'old.txt' });
  });
});

describe('unsaved editor changes guard tab switches and closes', () => {
  const repo = (id: string): ManagedRepo => ({
    id, path: `/r/${id}`, name: id, branch: 'main', is_dirty: false, staged_count: 0, unstaged_count: 0,
    ahead: 0, behind: 0, last_fetch: null, opened_at: 0, last_accessed_at: 0,
  });

  beforeEach(() => {
    setOpenRepos([repo('r1'), repo('r2')]);
    setActiveRepoId('r1');
  });

  it('switches at once when nothing is unsaved', () => {
    setLeaveGuard(() => true);
    void switchRepo('r2');
    expect(activeRepoId()).toBe('r2');
  });

  it('keeps the tab when the user keeps the edits', async () => {
    setLeaveGuard(() => Promise.resolve(false));
    expect(await switchRepo('r2')).toBe(false);
    expect(activeRepoId()).toBe('r1');

    expect(await closeTab('r1')).toBe(false);
    expect(mockInvoke).not.toHaveBeenCalledWith('cmd_close_repo', expect.anything());
  });

  it('switches once the user discards the edits', async () => {
    setLeaveGuard(() => Promise.resolve(true));
    expect(await switchRepo('r2')).toBe(true);
    expect(activeRepoId()).toBe('r2');
  });
});
