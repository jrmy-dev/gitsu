import { describe, expect, it } from 'vitest';
import {
  ignoreChoices, isTrashUnavailable, modeBadge, modeTitle, normalizeTypedPath, typedPathError,
} from '../workfileActions';

describe('ignoreChoices', () => {
  it('offers file, extension and folder when they make sense', () => {
    expect(ignoreChoices('src/app/main.ts').map(c => c.target)).toEqual(['file', 'extension', 'folder']);
    expect(ignoreChoices('src/app/main.ts')[2]!.label).toBe('Folder src/app/');
    expect(ignoreChoices('main.ts').map(c => c.target)).toEqual(['file', 'extension']);
    expect(ignoreChoices('Makefile').map(c => c.target)).toEqual(['file']);
    expect(ignoreChoices('.env').map(c => c.target)).toEqual(['file']);
    expect(ignoreChoices('logs/x.tar.gz')[1]!.label).toBe('All *.gz files');
  });
});

describe('typed paths', () => {
  it('normalizes separators and leading markers', () => {
    expect(normalizeTypedPath('  .\\src\\\\a.ts ')).toBe('src/a.ts');
    expect(normalizeTypedPath('/docs/x.md')).toBe('docs/x.md');
  });
  it('refuses paths outside the repository', () => {
    expect(typedPathError('')).toBe('Enter a path');
    expect(typedPathError('src/')).not.toBeNull();
    expect(typedPathError('../x')).not.toBeNull();
    expect(typedPathError('a/.git/config')).not.toBeNull();
    expect(typedPathError('C:/x.txt')).not.toBeNull();
    expect(typedPathError('src/.gitignore')).toBeNull();
    expect(typedPathError('new folder/file name.txt')).toBeNull();
  });
});

describe('mode badges', () => {
  it('shows +x / −x', () => {
    expect(modeBadge({ old: 0o100644, new: 0o100755 })).toBe('+x');
    expect(modeBadge({ old: 0o100755, new: 0o100644 })).toBe('−x');
    expect(modeTitle({ old: 0o100644, new: 0o100755 })).toContain('100644 → 100755');
  });
});

it('recognizes the trash fallback error', () => {
  expect(isTrashUnavailable("Cannot move to the trash 'a.txt': no trash")).toBe(true);
  expect(isTrashUnavailable('Permission denied')).toBe(false);
});
