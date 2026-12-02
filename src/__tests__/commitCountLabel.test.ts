import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { commitCountLabel } from '../components/CommitFilter';
import { blameName } from '../components/Diff';
import { commitBody } from '../components/modals/CommitDetails';

describe('commitCountLabel', () => {
  it('shows the plain total without an author filter or with a text query', () => {
    expect(commitCountLabel(27, null, false)).toBe('27 commits');
    expect(commitCountLabel(1, null, false)).toBe('1 commit');
    expect(commitCountLabel(27, { count: 7, partial: false }, true)).toBe('27 commits');
  });
  it('adds the matching count when only the author filter applies', () => {
    expect(commitCountLabel(27, { count: 7, partial: false }, false)).toBe('7 of 27 commits');
    expect(commitCountLabel(27, { count: 7, partial: true }, false)).toBe('7+ of 27 commits');
    expect(commitCountLabel(27, { count: 0, partial: false }, false)).toBe('0 of 27 commits');
  });
});

describe('blameName', () => {
  it('keeps the first name', () => {
    expect(blameName('  Ada Lovelace ')).toBe('Ada');
    expect(blameName('')).toBe('');
  });
});

describe('commitBody', () => {
  it('drops the subject line that the title already shows', () => {
    expect(commitBody('fix: x\n\nMore detail', 'fix: x')).toBe('More detail');
    expect(commitBody('fix: x', 'fix: x')).toBe('');
  });
});
