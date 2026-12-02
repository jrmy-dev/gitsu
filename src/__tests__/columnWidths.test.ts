import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COLUMN_WIDTHS, MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH, parseColumnWidths, resizeColumn, statusBlockWidth, workspaceColorOf,
} from '../utils/columnWidths';

describe('column widths', () => {
  it('falls back to defaults and clamps stored values', () => {
    expect(parseColumnWidths(null)).toEqual(DEFAULT_COLUMN_WIDTHS);
    expect(parseColumnWidths({ branch: 'x', changes: 1, sync: 9999, fetch: 100.4 })).toEqual({ branch: 120, changes: MIN_COLUMN_WIDTH, sync: MAX_COLUMN_WIDTH, fetch: 100 });
  });

  it('resizes one column within the limits', () => {
    expect(resizeColumn(DEFAULT_COLUMN_WIDTHS, 'branch', 200).branch).toBe(200);
    expect(resizeColumn(DEFAULT_COLUMN_WIDTHS, 'branch', 5).branch).toBe(MIN_COLUMN_WIDTH);
    expect(resizeColumn(DEFAULT_COLUMN_WIDTHS, 'fetch', 5000).fetch).toBe(MAX_COLUMN_WIDTH);
  });

  it('adds the gaps to the block width', () => {
    expect(statusBlockWidth(DEFAULT_COLUMN_WIDTHS)).toBe(120 + 56 + 104 + 80 + 24);
  });

  it('finds the color of the first colored workspace holding a repository', () => {
    const ws = [
      { name: 'None', color: null, repos: [{ path: 'C:/a' }] },
      { name: 'Blue', color: '#0090ff', repos: [{ path: 'c:\\a\\' }] },
    ];
    const key = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    expect(workspaceColorOf(ws, 'C:/a', key)).toEqual({ color: '#0090ff', name: 'Blue' });
    expect(workspaceColorOf(ws, 'C:/b', key)).toBeNull();
  });
});
