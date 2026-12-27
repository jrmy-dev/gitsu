import { describe, expect, it, vi } from 'vitest';

const { invokeMock, confirmMock } = vi.hoisted(() => ({ invokeMock: vi.fn(), confirmMock: vi.fn(async () => false) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('../components/ConfirmDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../components/ConfirmDialog')>()),
  confirm: confirmMock,
}));

import {
  ignoreChoices, isTrashUnavailable, modeBadge, modeTitle, normalizeTypedPath, restoreFiles, trashPrompt, typedPathError, untrackPrompt,
} from '../workfileActions';
import type { IgnorePlan } from '../types';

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

describe('working-tree confirms use red only for real data loss', () => {
  it('moving to the trash is a normal confirm that says how to get the file back', () => {
    const p = trashPrompt('src/app/old.ts');
    expect(p.title).toBe('Move old.ts to the trash?');
    expect(p.message).toBe('It can be restored from the system trash.');
    expect(p.dangerConfirm).toBe(false);
  });
  it('ignore and stop tracking keeps the files on disk: no danger styling', () => {
    const plan = { pattern: '*.log', file: '.gitignore', tracked: ['a.log', 'b.log'] } as unknown as IgnorePlan;
    const p = untrackPrompt(plan);
    expect(p.dangerConfirm).toBeUndefined();
    expect(p.title).toBe('Ignore and stop tracking 2 files?');
    expect(p.detail).toBe('a.log\nb.log');
  });
});

describe('restoring a clean file', () => {
  it('asks with a normal confirm: no uncommitted work is overwritten', async () => {
    invokeMock.mockReset().mockImplementation(async (cmd: string) => (cmd === 'cmd_restore_conflicts' ? [] : null));
    confirmMock.mockClear();
    const ok = await restoreFiles({ repoId: 'r1', rev: 'abc1234', revLabel: 'abc1234', paths: ['src/a.ts'] });
    expect(ok).toBe(false);
    expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'Restore src/a.ts?', dangerConfirm: false }));
  });
});
