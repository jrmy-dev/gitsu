import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { invoke } from '@tauri-apps/api/core';
import {
  canMoveColumn, clampWidth, columnLayout, DEFAULT_LAYOUT, fitColumns, gridTemplate, moveColumnBefore, moveColumnBy, parseLayout,
  resetColumnLayout, resizeColumn, resizeColumnBy, RESIZE_STEP, setCompact, toggleColumn, updateColumnLayout, visibleColumns, widthRange,
} from '../components/graph/columns';
import { avatarColorIndex, avatarSeed, avatarUrl, blobatarUri, normalizeEmail, svgDataUri } from '../components/graph/avatars';
import { commitStatsOf, requestCommitStats } from '../components/graph/commitStats';
import { commitDescription } from '../components/graph/graphModel';
import { setAppSettings, appSettings } from '../stores/appStore';
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import { GraphHeader } from '../components/graph/GraphHeader';

const mockInvoke = invoke as unknown as ReturnType<typeof vi.fn>;
const ids = (l: ReturnType<typeof parseLayout>) => l.columns.map(c => c.id);

describe('graph column layout', () => {
  it('migrates stored layouts of any shape', () => {
    expect(parseLayout(null)).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout('junk')).toEqual(DEFAULT_LAYOUT);
    // An older layout without the changes column, with an unknown and a duplicate column.
    const old = parseLayout({
      columns: [
        { id: 'sha', visible: false, width: 9999 },
        { id: 'graph', visible: false },
        { id: 'bogus', visible: true, width: 10 },
        { id: 'message', visible: false, width: 300 },
        { id: 'sha', visible: true, width: 50 },
        { id: 'refs', width: 'wide' },
      ],
      compact: true,
    });
    expect(ids(old)).toEqual(['sha', 'graph', 'message', 'refs', 'author', 'date', 'changes']);
    expect(old.columns[0]).toEqual({ id: 'sha', visible: false, width: 600 });
    expect(old.columns.find(c => c.id === 'graph')!.visible).toBe(true);   // never hidden
    expect(old.columns.find(c => c.id === 'message')).toEqual({ id: 'message', visible: true, width: 0 });
    expect(old.columns.find(c => c.id === 'refs')!.width).toBe(160);
    expect(old.columns.find(c => c.id === 'changes')!.visible).toBe(false);
    expect(old.compact).toBe(true);
  });

  it('shows, hides, resizes and reorders columns', () => {
    let l = toggleColumn(DEFAULT_LAYOUT, 'changes');
    expect(visibleColumns(l).map(c => c.id)).toContain('changes');
    expect(toggleColumn(l, 'graph')).toBe(l);
    l = toggleColumn(l, 'author');
    expect(visibleColumns(l).map(c => c.id)).not.toContain('author');
    l = resizeColumn(l, 'refs', 20);
    expect(l.columns[0].width).toBe(60);
    expect(resizeColumn(l, 'message', 500)).toBe(l);
    expect(clampWidth('sha', Number.NaN)).toBe(68);

    l = moveColumnBefore(l, 'date', 'refs');
    expect(ids(l)).toEqual(['date', 'refs', 'graph', 'message', 'author', 'sha', 'changes']);
    l = moveColumnBefore(l, 'date', null);
    expect(ids(l).at(-1)).toBe('date');
    expect(moveColumnBefore(l, 'sha', 'sha')).toBe(l);
  });

  it('moves a column one visible place from the keyboard, and stops at the ends', () => {
    expect(ids(moveColumnBy(DEFAULT_LAYOUT, 'author', -1))).toEqual(['refs', 'graph', 'author', 'message', 'date', 'sha', 'changes']);
    expect(ids(moveColumnBy(DEFAULT_LAYOUT, 'author', 1))).toEqual(['refs', 'graph', 'message', 'date', 'author', 'sha', 'changes']);
    // refs is the first visible column, sha the last (changes is hidden): both stay put.
    expect(canMoveColumn(DEFAULT_LAYOUT, 'refs', -1)).toBe(false);
    expect(moveColumnBy(DEFAULT_LAYOUT, 'refs', -1)).toBe(DEFAULT_LAYOUT);
    expect(canMoveColumn(DEFAULT_LAYOUT, 'sha', 1)).toBe(false);
    expect(moveColumnBy(DEFAULT_LAYOUT, 'sha', 1)).toBe(DEFAULT_LAYOUT);
    expect(canMoveColumn(DEFAULT_LAYOUT, 'changes', -1)).toBe(false);
  });

  it('resizes a column by the keyboard step within its bounds', () => {
    expect(RESIZE_STEP).toBe(24);
    expect(resizeColumnBy(DEFAULT_LAYOUT, 'author', RESIZE_STEP).columns.find(c => c.id === 'author')!.width).toBe(152);
    expect(resizeColumnBy(DEFAULT_LAYOUT, 'refs', -1000).columns.find(c => c.id === 'refs')!.width).toBe(widthRange('refs').min);
    expect(resizeColumnBy(DEFAULT_LAYOUT, 'refs', 1000).columns.find(c => c.id === 'refs')!.width).toBe(widthRange('refs').max);
    // Auto-width columns have no width to change.
    expect(resizeColumnBy(DEFAULT_LAYOUT, 'message', RESIZE_STEP)).toBe(DEFAULT_LAYOUT);
  });

  it('builds the grid template from the visible columns', () => {
    const l = moveColumnBefore(toggleColumn(DEFAULT_LAYOUT, 'author'), 'graph', 'refs');
    expect(gridTemplate(l, 56)).toBe('56px 160px minmax(120px, 1fr) 84px 68px');
  });

  it('compact narrows the columns, reset restores the defaults', () => {
    const c = setCompact(resizeColumn(DEFAULT_LAYOUT, 'sha', 40 + 30), true);
    expect(c.compact).toBe(true);
    expect(c.columns.find(x => x.id === 'refs')!.width).toBe(120);
    expect(c.columns.find(x => x.id === 'sha')!.width).toBe(62);
    expect(setCompact(c, false).compact).toBe(false);

    updateColumnLayout(l => toggleColumn(l, 'changes'));
    expect(JSON.parse(localStorage.getItem('gitsu_graph_columns')!).columns.find((x: { id: string }) => x.id === 'changes').visible).toBe(true);
    updateColumnLayout(l => resizeColumn(l, 'sha', 120), false);
    expect(JSON.parse(localStorage.getItem('gitsu_graph_columns')!).columns.find((x: { id: string }) => x.id === 'sha').width).toBe(68);
    resetColumnLayout();
    expect(columnLayout()).toEqual(DEFAULT_LAYOUT);
    expect(localStorage.getItem('gitsu_graph_columns')).toBeNull();
  });

  it('commit description is the body on one line', () => {
    expect(commitDescription('subject only')).toBe('');
    expect(commitDescription('fix: x\n\nFirst line\n  second\tline\n')).toBe('First line second line');
    expect(commitDescription(`s\n\n${'a'.repeat(300)}`)).toHaveLength(241);
  });
});

describe('graph header announcements', () => {
  it('says where a column moved and how wide it is after the keyboard shortcuts', async () => {
    resetColumnLayout();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => createComponent(GraphHeader, { refsTools: null }), host);
    const status = () => host.querySelector('.gr-header [role="status"]')?.textContent;
    const key = (col: string, k: string, shiftKey = false) => host.querySelector<HTMLElement>(`[data-col="${col}"]`)!
      .dispatchEvent(new KeyboardEvent('keydown', { key: k, altKey: true, shiftKey, bubbles: true, cancelable: true }));
    // Mounted before anything is said, so the first message is read.
    expect(host.querySelector('.gr-header [role="status"]')).not.toBeNull();
    const shown = visibleColumns(columnLayout()).length;

    key('author', 'ArrowLeft');
    await vi.waitFor(() => expect(status()).toBe(`Author column, position 3 of ${shown}`));
    key('author', 'ArrowRight', true);
    await vi.waitFor(() => expect(status()).toBe('Author width 152 px'));
    updateColumnLayout(l => resizeColumnBy(l, 'author', 10000));
    key('author', 'ArrowRight', true);
    await vi.waitFor(() => expect(status()).toBe('Author already the widest'));
    dispose();
    host.remove();
    resetColumnLayout();
  });
});

describe('author avatars', () => {
  it('initials colors are stable per author', () => {
    expect(avatarColorIndex('Ann')).toBe(avatarColorIndex('Ann'));
    expect(avatarColorIndex('Ann')).toBeLessThan(10);
    expect(normalizeEmail('  Ann@Example.COM ')).toBe('ann@example.com');
  });

  it('seeds blobatars with the normalized e-mail, else the name', () => {
    expect(avatarSeed('  Ann@Example.COM ', 'Ann')).toBe('ann@example.com');
    expect(avatarSeed('', '  Ann Lee ')).toBe('ann lee');
    expect(avatarSeed(undefined, undefined)).toBeNull();
    expect(avatarSeed(' ', ' ')).toBeNull();
  });

  it('builds a data URI that cannot break out of the attribute', () => {
    const uri = svgDataUri(`<svg xmlns='http://www.w3.org/2000/svg'><path d="M0 0" fill='#0a0'/></svg>`);
    expect(uri.startsWith('data:image/svg+xml,')).toBe(true);
    expect(uri).not.toMatch(/[<>"#\s]/);
    expect(decodeURIComponent(uri.slice('data:image/svg+xml,'.length))).toContain(`fill='#0a0'`);
  });

  it('renders one blobatar per seed and follows the avatar setting', () => {
    let renders = 0;
    const render = (seed: string) => { renders++; return `<svg data-seed="${seed}"/>`; };
    const a = blobatarUri('memo@example.com', render);
    expect(blobatarUri('memo@example.com', render)).toBe(a);
    expect(renders).toBe(1);
    blobatarUri('other@example.com', render);
    expect(renders).toBe(2);

    const prev = appSettings();
    expect(prev.avatar_style).toBe('blobatar');
    const url = avatarUrl('Ann@Example.com', 'Ann');
    expect(url).toMatch(/^data:image\/svg\+xml,%3Csvg/);
    expect(avatarUrl('ann@example.com ', 'Someone else')).toBe(url);
    expect(avatarUrl('', 'Ann')).not.toBe(url);
    setAppSettings({ ...prev, avatar_style: 'initials' });
    expect(avatarUrl('ann@example.com', 'Ann')).toBeNull();
    setAppSettings(prev);
  });
});

describe('changes column stats', () => {
  beforeEach(() => mockInvoke.mockReset());

  it('batches requests for visible rows and caches by sha', async () => {
    mockInvoke.mockImplementation((cmd: string, args: { shas: string[] }) => cmd !== 'cmd_commit_stats'
      ? Promise.resolve(null)
      : Promise.resolve(args.shas.map(sha => ({ sha, stats: { additions: sha.length, deletions: 1, files: 2 } }))));
    const statsCalls = () => mockInvoke.mock.calls.filter(c => c[0] === 'cmd_commit_stats');
    requestCommitStats('r', ['aaa', 'bb']);
    requestCommitStats('r', ['bb', 'c']);
    await new Promise(r => setTimeout(r, 100));
    expect(statsCalls()).toHaveLength(1);
    expect(mockInvoke).toHaveBeenCalledWith('cmd_commit_stats', { repoId: 'r', shas: ['aaa', 'bb', 'c'] });
    expect(commitStatsOf('aaa')).toEqual({ additions: 3, deletions: 1, files: 2 });
    requestCommitStats('r', ['aaa', 'c']);
    await new Promise(r => setTimeout(r, 100));
    expect(statsCalls()).toHaveLength(1);
  });
});

describe('fitColumns', () => {
  const shown = (w: number) => visibleColumns(fitColumns(DEFAULT_LAYOUT, w, 56)).map(c => c.id);
  it('keeps everything when the graph is wide', () => {
    expect(fitColumns(DEFAULT_LAYOUT, 1200, 56)).toBe(DEFAULT_LAYOUT);
    expect(fitColumns(DEFAULT_LAYOUT, 0, 56)).toBe(DEFAULT_LAYOUT);
  });
  it('drops SHA, then author, then date as the width shrinks', () => {
    expect(shown(700)).not.toContain('sha');
    expect(shown(700)).toContain('author');
    expect(shown(560)).not.toContain('author');
    expect(shown(560)).toContain('date');
    expect(shown(420)).not.toContain('date');
  });
  it('never hides the message or graph columns and leaves the stored layout alone', () => {
    expect(shown(100)).toEqual(expect.arrayContaining(['graph', 'message']));
    expect(DEFAULT_LAYOUT.columns.every(c => c.id === 'changes' || c.visible)).toBe(true);
  });
});
