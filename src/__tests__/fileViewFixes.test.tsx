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
import { activeRepoId, diffMode, setActiveRepoId, setDiffMode, setOpenRepos, switchRepo, type ManagedRepo } from '../stores/repoStore';
import { createDiffLayout, SPLIT_FALLBACK_TITLE } from '../components/fileview/shared';
import { DiffBody } from '../components/Diff';
import { parseUnifiedDiff } from '../utils/diffParser';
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
    // aria-disabled, not disabled: the reason stays reachable from the keyboard, and a click does nothing.
    expect(edit?.getAttribute('aria-disabled')).toBe('true');
    expect(edit?.title).toMatch(/encoding/);
    edit?.click();
    await flush();
    expect(host.querySelector('.fake-editor')).toBeNull();
  });
});

describe('blame tab on binary files', () => {
  it('is disabled once the file view knows the file is binary, and enabled again for another file', async () => {
    mockInvoke.mockImplementation((cmd: string, args: { path: string }) =>
      cmd === 'cmd_read_file' ? Promise.resolve(content(args.path === 'data.bin' ? '' : 'text', { binary: args.path === 'data.bin', text: args.path === 'data.bin' ? null : 'text' } as Partial<FileContentDTO>)) : Promise.resolve(null));
    const [view, setView] = createSignal<FileViewState>({ repoId: 'r1', path: 'data.bin', tab: 'file', rev: WORKTREE });
    dispose = render(() => <FileViewPanel view={view()} />, host);
    await flush(); await flush();
    const blame = () => [...host.querySelectorAll<HTMLButtonElement>('.fv-tab')].find(b => b.textContent === 'Blame')!;
    expect(blame().disabled).toBe(true);
    expect(blame().title).toBe('Binary file');
    expect(host.querySelector('.dv-state-sub')?.textContent).toBe('No text to show');

    setView({ repoId: 'r1', path: 'notes.txt', tab: 'file', rev: WORKTREE });
    await flush(); await flush();
    expect(blame().disabled).toBe(false);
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

describe('file view revision control', () => {
  it('is a two-segment choice, pressed on the revision shown, and absent with only the working tree', async () => {
    mockInvoke.mockImplementation(() => Promise.resolve(null));
    const sha = 'd7ab6ff0123456789abcdef0123456789abcdef0';
    const [view, setView] = createSignal<FileViewState>({ repoId: 'r1', path: 'a.txt', tab: 'blame', rev: WORKTREE });
    dispose = render(() => <FileViewPanel view={view()} />, host);
    await flush();
    // Nothing to switch back to: no control (and never the raw WORKTREE constant).
    expect(host.querySelector('.fv-rev-group')).toBeNull();
    expect(host.innerHTML).not.toContain(WORKTREE);

    setView({ repoId: 'r1', path: 'a.txt', tab: 'blame', rev: sha });
    await flush();
    const segs = () => [...host.querySelectorAll<HTMLButtonElement>('.fv-rev-group .diff-seg-btn')];
    expect(segs().map(b => b.textContent)).toEqual(['d7ab6ff', 'Working tree']);
    expect(segs().map(b => b.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    expect(segs()[0].getAttribute('data-tip')).toBe(sha);
    expect(segs()[0].hasAttribute('title')).toBe(false);

    // Back on the working tree, the commit stays as the other segment.
    setView({ repoId: 'r1', path: 'a.txt', tab: 'blame', rev: WORKTREE });
    await flush();
    expect(segs().map(b => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
  });
});

describe('encoding is stated once', () => {
  it('the selector names the detected encoding and the meta line does not repeat it', async () => {
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === 'cmd_read_file' ? Promise.resolve(content('text')) : Promise.resolve(null));
    dispose = render(() => <FileViewPanel view={{ repoId: 'r1', path: 'a.txt', tab: 'file', rev: WORKTREE }} />, host);
    await flush(); await flush();
    expect(host.querySelector('.fv-file-meta')?.textContent).not.toContain('UTF-8');
    const labels = [...host.querySelectorAll<HTMLOptionElement>('.fv-encoding option')].map(o => o.textContent);
    expect(labels[0]).toBe('UTF-8');
    expect(labels.filter(l => l === 'UTF-8')).toHaveLength(1);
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

describe('split diff falls back to inline in a pane under 720px', () => {
  const realRO = globalThis.ResizeObserver;
  // The stub reports `width` for the observed pane as soon as it is observed.
  const stubWidth = (width: number) => {
    globalThis.ResizeObserver = class {
      constructor(private cb: ResizeObserverCallback) {}
      observe(el: Element) { this.cb([{ target: el, contentRect: { width } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver); }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  };
  afterEach(() => { globalThis.ResizeObserver = realRO; setDiffMode('inline'); });

  const mount = () => {
    let layout!: ReturnType<typeof createDiffLayout>;
    dispose = render(() => { layout = createDiffLayout(); return <div ref={layout.bind} />; }, host);
    return layout;
  };

  it('shows inline in a narrow pane and keeps the Split preference', () => {
    stubWidth(700);
    setDiffMode('split');
    const layout = mount();
    expect(layout.effectiveMode()).toBe('inline');
    expect(layout.splitFallback()).toBe(true);
    expect(layout.splitAvailable()).toBe(false);
    expect(diffMode()).toBe('split');
    expect(SPLIT_FALLBACK_TITLE).toBe('Split needs a diff panel at least 720px wide: showing inline');
  });

  it('keeps Split in a pane wide enough, and inline stays inline', () => {
    stubWidth(720);
    setDiffMode('split');
    const layout = mount();
    expect(layout.effectiveMode()).toBe('split');
    expect(layout.splitFallback()).toBe(false);
    expect(layout.splitAvailable()).toBe(true);
    setDiffMode('inline');
    expect(layout.effectiveMode()).toBe('inline');
  });

  it('keeps the preference until the pane is measured', () => {
    globalThis.ResizeObserver = undefined as unknown as typeof ResizeObserver;
    setDiffMode('split');
    expect(mount().effectiveMode()).toBe('split');
  });

  it('reports Split unavailable in a narrow pane even while the preference is inline', () => {
    stubWidth(600);
    setDiffMode('inline');
    const layout = mount();
    expect(layout.splitAvailable()).toBe(false);
    expect(layout.splitFallback()).toBe(false);
  });
});

describe('line staging from the keyboard', () => {
  const file = parseUnifiedDiff('diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n-old\n+new\n ctx\n')[0];

  it('gives the pickable lines one tab stop, checkbox semantics and Space, arrow and Escape keys', async () => {
    const [selected, setSelected] = createSignal(new Set<string>());
    const [cursor, setCursor] = createSignal<string | null>(null);
    const keys: [string, boolean, string | undefined][] = [];
    dispose = render(() => (
      <DiffBody file={file} loading={false} error={null} forceLarge={false} onForceLarge={() => {}} split={false}
        canStageHunks busy={false} onStageHunk={() => {}} selected={selected()} onLineClick={() => {}} blame={null}
        cursor={cursor()} onCursor={setCursor}
        onLineKey={(k, shift, from) => { keys.push([k, shift, from]); setSelected(new Set([...selected(), k])); }}
        onClearSelection={() => setSelected(new Set<string>())} />
    ), host);
    const rows = [...host.querySelectorAll<HTMLElement>('.dv-row.selectable')];
    expect(rows).toHaveLength(2);
    expect(rows.map(r => r.tabIndex)).toEqual([0, -1]);
    expect(rows[0].getAttribute('role')).toBe('checkbox');
    expect(rows[0].getAttribute('aria-label')).toBe('Removed line 1: old');
    expect(rows[1].getAttribute('aria-label')).toBe('Added line 1: new');

    rows[0].focus();
    rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(keys[0]).toEqual([rows[0].dataset.lineKey, false, undefined]);
    expect(rows[0].getAttribute('aria-checked')).toBe('true');
    // While a line is picked, the hunk buttons step back for the toolbar's line actions.
    expect(host.querySelector('.diff-stage-hunk')).toBeNull();

    rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(rows[1]);
    expect(keys[1]).toEqual([rows[1].dataset.lineKey, true, rows[0].dataset.lineKey]);
    expect(rows.map(r => r.tabIndex)).toEqual([-1, 0]);
    // Back up and extend again: the range starts on the line focus leaves.
    rows[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }));
    expect(keys[2]).toEqual([rows[1].dataset.lineKey, true, rows[0].dataset.lineKey]);

    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    rows[1].dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(selected().size).toBe(0);
  });

  it('names the hunk of a new file instead of showing its empty old range', () => {
    const added = parseUnifiedDiff('diff --git a/n.txt b/n.txt\nnew file mode 100644\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n')[0];
    dispose = render(() => (
      <DiffBody file={added} loading={false} error={null} forceLarge={false} onForceLarge={() => {}} split={false}
        canStageHunks={false} busy={false} onStageHunk={() => {}} selected={new Set()} onLineClick={() => {}} blame={null} />
    ), host);
    expect(host.querySelector('.dv-hunk-at')?.textContent).toBe('New file · 2 lines');
  });
});
