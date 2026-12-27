import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const setZoomSpy = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('@tauri-apps/api/webview', () => ({ getCurrentWebview: () => ({ setZoom: setZoomSpy }) }));

import { clampZoom, effectiveScale, setUiScale, setZoom, stepZoom, zoomFactor, ZOOM_STEPS } from '../stores/zoomStore';
import {
  cycleTab, groupLabel, orderTabs, parseClosedTabs, pushClosedTab, tabAtNumber, tabsToClose, MAX_CLOSED_TABS,
} from '../utils/tabs';
import { firstChildIndex, firstParentIndex, type GraphRow } from '../components/graph/graphModel';

describe('zoom steps', () => {
  it('walks the step list and stops at its ends', () => {
    expect(stepZoom(100, 1)).toBe(110);
    expect(stepZoom(100, -1)).toBe(90);
    expect(stepZoom(300, 1)).toBe(300);
    expect(stepZoom(50, -1)).toBe(50);
    expect(stepZoom(67, -1)).toBe(50);
  });

  it('moves from an in-between value to the next step', () => {
    expect(stepZoom(105, 1)).toBe(110);
    expect(stepZoom(105, -1)).toBe(100);
  });

  it('covers 50–300 % and snaps stored values', () => {
    expect(ZOOM_STEPS[0]).toBe(50);
    expect(ZOOM_STEPS[ZOOM_STEPS.length - 1]).toBe(300);
    expect(clampZoom('124')).toBe(125);
    expect(clampZoom(1000)).toBe(300);
    expect(clampZoom('nope')).toBe(100);
  });

  it('multiplies the interface scale and the Ctrl zoom in one webview factor', () => {
    expect(zoomFactor(125, 110)).toBeCloseTo(1.375);
    expect(zoomFactor(50, 50)).toBe(0.5);
    expect(zoomFactor(200, 300)).toBe(3);
    setUiScale(125);
    setZoom(110);
    expect(setZoomSpy).toHaveBeenLastCalledWith(1.375);
    // The status bar chip shows this rounded product.
    expect(effectiveScale()).toBe(138);
    setZoom(100);
    expect(setZoomSpy).toHaveBeenLastCalledWith(1.25);
    expect(effectiveScale()).toBe(125);
    setUiScale(100);
    expect(effectiveScale()).toBe(100);
  });
});

describe('recently closed tabs', () => {
  const entry = (path: string, closedAt = 0) => ({ path, name: path.split(/[\\/]/).pop()!, closedAt });

  it('keeps newest first without duplicate folders', () => {
    let list = pushClosedTab([], entry('C:\\src\\a', 1));
    list = pushClosedTab(list, entry('C:\\src\\b', 2));
    list = pushClosedTab(list, entry('c:/src/a/', 3));
    expect(list.map(e => e.closedAt)).toEqual([3, 2]);
  });

  it('is bounded', () => {
    let list: ReturnType<typeof pushClosedTab> = [];
    for (let i = 0; i < MAX_CLOSED_TABS + 5; i++) list = pushClosedTab(list, entry(`/r/${i}`, i));
    expect(list).toHaveLength(MAX_CLOSED_TABS);
    expect(list[0].path).toBe(`/r/${MAX_CLOSED_TABS + 4}`);
  });

  it('drops malformed stored entries', () => {
    expect(parseClosedTabs([{ path: '/a', name: 'a', alias: 'A', closedAt: 1 }, { name: 'x' }, null, 'str'])).toEqual([
      { path: '/a', name: 'a', alias: 'A', closedAt: 1 },
    ]);
    expect(parseClosedTabs({})).toEqual([]);
  });
});

describe('tab grouping and order', () => {
  const tabs = [
    { id: '1', path: '/w/app', common_dir: '/w/app/.git' },
    { id: '2', path: '/w/lib', common_dir: '/w/lib/.git' },
    { id: '3', path: '/w/app-feature', common_dir: '/w/app/.git' },
    { id: '4', path: '/w/unchecked' },
    { id: '5', path: '/w/app-fix', common_dir: '/w/app/.git/' },
  ];

  it('pulls worktrees next to the first tab of their repository', () => {
    const { order, groups } = orderTabs(tabs, true);
    expect(order.map(t => t.id)).toEqual(['1', '3', '5', '2', '4']);
    expect(groups['1']).toMatchObject({ label: 'app', size: 3, index: 0 });
    expect(groups['5']).toMatchObject({ index: 2 });
    expect(groups['1'].hue).toBe(groups['3'].hue);
    expect(groups['2']).toBeUndefined();
    expect(groups['4']).toBeUndefined();
  });

  it('keeps open order when grouping is off', () => {
    const { order, groups } = orderTabs(tabs, false);
    expect(order.map(t => t.id)).toEqual(['1', '2', '3', '4', '5']);
    expect(groups).toEqual({});
  });

  it('labels groups by repository folder', () => {
    expect(groupLabel('C:\\src\\gitsu\\.git')).toBe('gitsu');
    expect(groupLabel('/srv/repo.git')).toBe('repo');
  });

  it('cycles and jumps like a browser', () => {
    const ids = ['a', 'b', 'c'];
    expect(cycleTab(ids, 'c', 1)).toBe('a');
    expect(cycleTab(ids, 'a', -1)).toBe('c');
    expect(cycleTab(ids, null, 1)).toBe('a');
    expect(cycleTab([], 'a', 1)).toBeNull();
    expect(tabAtNumber(ids, 2)).toBe('b');
    expect(tabAtNumber(ids, 9)).toBe('c');
    expect(tabAtNumber(ids, 5)).toBeNull();
  });

  it('computes close-others and close-to-the-right sets', () => {
    const ids = ['a', 'b', 'c', 'd'];
    expect(tabsToClose(ids, 'b', 'others')).toEqual(['a', 'c', 'd']);
    expect(tabsToClose(ids, 'b', 'right')).toEqual(['c', 'd']);
    expect(tabsToClose(ids, 'd', 'right')).toEqual([]);
    expect(tabsToClose(ids, 'x', 'others')).toEqual([]);
  });
});

describe('graph parent / child navigation', () => {
  const row = (sha: string, parents: string[]): GraphRow =>
    ({ sha, parents, kind: 'commit', commit: { sha, parents } as any });
  // m merges f into b; f branches from a.
  const rows = [row('m', ['b', 'f']), row('f', ['a']), row('b', ['a']), row('a', [])];

  it('jumps to the first parent below', () => {
    expect(firstParentIndex(rows, 0)).toBe(2);
    expect(firstParentIndex(rows, 1)).toBe(3);
    expect(firstParentIndex(rows, 3)).toBe(-1);
  });

  it('prefers the first-parent child, else a merge child', () => {
    expect(firstChildIndex(rows, 3)).toBe(2);
    expect(firstChildIndex(rows, 1)).toBe(0);
    expect(firstChildIndex(rows, 0)).toBe(-1);
  });
});
