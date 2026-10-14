import { describe, expect, it, beforeEach } from 'vitest';
import {
  buildFileTree, filterFiles, flattenTree, folderActions, folderFiles, loadFileListPrefs, reuseRows, saveFileListPrefs, sortFiles,
} from '../utils/fileTree';
import type { WorkdirStatus } from '../utils/fileStatus';

const f = (path: string, status: WorkdirStatus = 'Modified') => ({ path, status });

const FILES = [
  f('src/components/Staging.tsx'),
  f('src/components/Diff.tsx', 'Added'),
  f('src/utils/fileTree.ts', 'Untracked'),
  f('README.md', 'Deleted'),
  f('docs/guide/intro.md'),
  f('src/file10.ts'),
  f('src/file2.ts'),
];

describe('filterFiles', () => {
  it('matches every term, case-insensitively', () => {
    expect(filterFiles(FILES, '').length).toBe(FILES.length);
    expect(filterFiles(FILES, 'COMP').map(x => x.path)).toEqual(['src/components/Staging.tsx', 'src/components/Diff.tsx']);
    expect(filterFiles(FILES, 'src  tsx').length).toBe(2);
    expect(filterFiles(FILES, 'nothing')).toEqual([]);
  });
});

describe('sortFiles', () => {
  it('sorts by path with natural numbers, by name, by status', () => {
    expect(sortFiles(FILES, 'path').map(x => x.path).slice(-3)).toEqual(['src/file2.ts', 'src/file10.ts', 'src/utils/fileTree.ts']);
    expect(sortFiles(FILES, 'name')[0]!.path).toBe('src/components/Diff.tsx');
    expect(sortFiles(FILES, 'status').map(x => x.status).slice(0, 3)).toEqual(['Untracked', 'Added', 'Modified']);
    expect(sortFiles(FILES, 'status').at(-1)!.status).toBe('Deleted');
  });
});

describe('buildFileTree', () => {
  it('folds folders with counts, merging single-child chains', () => {
    const root = buildFileTree(FILES);
    expect(root.count).toBe(7);
    expect(root.folders.map(x => [x.name, x.count])).toEqual([['docs/guide', 1], ['src', 5]]);
    expect(root.files.map(x => x.path)).toEqual(['README.md']);
    const src = root.folders[1]!;
    expect(src.folders.map(x => x.path)).toEqual(['src/components', 'src/utils']);
    expect(src.files.map(x => x.path)).toEqual(['src/file2.ts', 'src/file10.ts']);
    expect(folderFiles(src).length).toBe(5);
  });

  it('flattens visible rows and hides collapsed folders', () => {
    const root = buildFileTree(FILES);
    const rows = flattenTree(root, new Set());
    expect(rows.map(r => (r.kind === 'folder' ? `${'  '.repeat(r.depth)}[${r.folder.name}]` : `${'  '.repeat(r.depth)}${r.item.path}`))).toEqual([
      '[docs/guide]',
      '  docs/guide/intro.md',
      '[src]',
      '  [components]',
      '    src/components/Diff.tsx',
      '    src/components/Staging.tsx',
      '  [utils]',
      '    src/utils/fileTree.ts',
      '  src/file2.ts',
      '  src/file10.ts',
      'README.md',
    ]);
    const collapsed = flattenTree(root, new Set(['src']));
    expect(collapsed.map(r => r.kind === 'folder' ? r.folder.path : r.item.path)).toEqual(['docs/guide', 'docs/guide/intro.md', 'src', 'README.md']);
    expect(collapsed[2]).toMatchObject({ kind: 'folder', collapsed: true });
  });
});

describe('folderActions', () => {
  it('depends on the side and on tracked files', () => {
    expect(folderActions('unstaged', [f('a', 'Untracked')])).toEqual(['stage', 'discard', 'stash', 'ignore']);
    expect(folderActions('unstaged', [f('a', 'Modified')])).toContain('ignore-untrack');
    expect(folderActions('staged', [f('a')])[0]).toBe('unstage');
    expect(folderActions('conflicted', [f('a', 'Conflicted')])).toEqual([]);
    expect(folderActions('staged', [])).toEqual([]);
  });
});

describe('file list prefs', () => {
  beforeEach(() => localStorage.clear());
  it('round-trips per panel and ignores bad values', () => {
    expect(loadFileListPrefs('staging')).toEqual({ mode: 'list', sort: 'path' });
    saveFileListPrefs('staging', { mode: 'tree', sort: 'status' });
    expect(loadFileListPrefs('staging')).toEqual({ mode: 'tree', sort: 'status' });
    expect(loadFileListPrefs('commit')).toEqual({ mode: 'list', sort: 'path' });
    localStorage.setItem('gitsu.fileList.commit', '{"mode":"grid","sort":42}');
    expect(loadFileListPrefs('commit')).toEqual({ mode: 'list', sort: 'path' });
    localStorage.setItem('gitsu.fileList.commit', 'not json');
    expect(loadFileListPrefs('commit')).toEqual({ mode: 'list', sort: 'path' });
  });
});

describe('large trees', () => {
  it('builds a deep, wide tree with one lookup per folder', () => {
    const many = Array.from({ length: 6000 }, (_, i) => f(`pkg${i % 30}/mod${i % 7}/file${i}.ts`));
    const t0 = performance.now();
    const tree = buildFileTree(many);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(tree.count).toBe(6000);
    expect(tree.folders).toHaveLength(30);
    expect(tree.folders[0]!.folders).toHaveLength(7);
    expect(folderFiles(tree.folders[0]!)).toHaveLength(200);
  });
});

describe('reuseRows', () => {
  it('keeps unchanged rows so a keyed list re-renders only what changed', () => {
    const tree = buildFileTree(FILES);
    const first = reuseRows(new Map(), flattenTree(tree, new Set()));
    const folded = reuseRows(first.byKey, flattenTree(tree, new Set(['docs/guide'])));
    const docs = folded.rows.find(r => r.kind === 'folder' && r.folder.path === 'docs/guide')!;
    expect(first.rows.includes(docs)).toBe(false);
    const readme = folded.rows.find(r => r.kind === 'file' && r.item.path === 'README.md')!;
    expect(first.rows.includes(readme)).toBe(true);
  });

  it('reuses file rows whose entry is equal by value after a refresh', () => {
    const rows = (items: ReturnType<typeof f>[]) => items.map(item => ({ kind: 'file' as const, item, depth: -1 }));
    type Item = ReturnType<typeof f>;
    const same = (a: Item, b: Item) => a.path === b.path && a.status === b.status;
    const first = reuseRows(new Map(), rows([f('a.ts'), f('b.ts')]), same);
    const next = reuseRows(first.byKey, rows([f('a.ts'), f('b.ts', 'Added')]), same);
    expect(next.rows[0]).toBe(first.rows[0]);
    expect(next.rows[1]).not.toBe(first.rows[1]);
  });
});
