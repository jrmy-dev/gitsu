import { describe, it, expect } from 'vitest';
import { groupPatchFiles } from '../utils/patchFiles';

describe('groupPatchFiles', () => {
  it('sums a file touched by several commits and keeps order', () => {
    const out = groupPatchFiles([
      { path: 'src/theme.ts', added: 4, removed: 0 },
      { path: 'a.md', added: 1, removed: 1 },
      { path: 'src/theme.ts', added: 2, removed: 0 },
    ]);
    expect(out).toEqual([
      { path: 'src/theme.ts', added: 6, removed: 0 },
      { path: 'a.md', added: 1, removed: 1 },
    ]);
  });
  it('stays binary when any entry is binary', () => {
    expect(groupPatchFiles([{ path: 'x.png', added: null, removed: null }, { path: 'x.png', added: 1, removed: 0 }]))
      .toEqual([{ path: 'x.png', added: null, removed: null }]);
  });
});
