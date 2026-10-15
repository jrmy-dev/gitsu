// File list views: filter, sort and fold changed files into a folder tree. Pure functions, so
// the staging panel and the commit file list share them.
import type { WorkdirStatus } from './fileStatus';
import { statusCode } from './fileStatus';

export type FileListMode = 'list' | 'tree';
export type FileSort = 'path' | 'name' | 'status';

export interface FileListPrefs { mode: FileListMode; sort: FileSort }

export const DEFAULT_FILE_LIST_PREFS: FileListPrefs = { mode: 'list', sort: 'path' };

interface Pathed { path: string; status?: WorkdirStatus }

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

const fileName = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/** Every whitespace-separated term must appear in the path (case-insensitive). */
export function filterFiles<T extends Pathed>(items: T[], query: string): T[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return items;
  return items.filter(it => {
    const p = it.path.toLowerCase();
    return terms.every(t => p.includes(t));
  });
}

const STATUS_ORDER = ['!', 'U', 'A', 'M', 'R', 'C', 'T', 'D', '?'];

function compare(a: Pathed, b: Pathed, sort: FileSort): number {
  if (sort === 'name') return collator.compare(fileName(a.path), fileName(b.path)) || collator.compare(a.path, b.path);
  if (sort === 'status') {
    const d = STATUS_ORDER.indexOf(statusCode(a.status)) - STATUS_ORDER.indexOf(statusCode(b.status));
    if (d) return d;
  }
  return collator.compare(a.path, b.path);
}

export function sortFiles<T extends Pathed>(items: T[], sort: FileSort): T[] {
  return [...items].sort((a, b) => compare(a, b, sort));
}

export interface TreeFolder<T> {
  kind: 'folder';
  /** Full path of the folder ("src/components"). */
  path: string;
  /** Shown name: one folder, or a chain of single-child folders ("src/components"). */
  name: string;
  folders: TreeFolder<T>[];
  files: T[];
  /** Files in this folder and below. */
  count: number;
}

/**
 * Folds `items` into a tree under an unnamed root. Folders come first (by name), files follow
 * in `sort` order; a folder holding only one folder is merged with it ("src/app").
 */
export function buildFileTree<T extends Pathed>(items: T[], sort: FileSort = 'path'): TreeFolder<T> {
  const root: TreeFolder<T> = { kind: 'folder', path: '', name: '', folders: [], files: [], count: 0 };
  // Folder paths are unique: one lookup per path segment instead of a scan of the siblings.
  const byPath = new Map<string, TreeFolder<T>>();
  for (const it of items) {
    const parts = it.path.split('/');
    let node = root;
    node.count++;
    let path = '';
    for (let i = 0; i < parts.length - 1; i++) {
      path = i === 0 ? parts[0]! : `${path}/${parts[i]}`;
      let child = byPath.get(path);
      if (!child) {
        child = { kind: 'folder', path, name: parts[i]!, folders: [], files: [], count: 0 };
        byPath.set(path, child);
        node.folders.push(child);
      }
      child.count++;
      node = child;
    }
    node.files.push(it);
  }
  const finish = (f: TreeFolder<T>): TreeFolder<T> => {
    f.folders = f.folders.map(c => {
      let merged = c;
      while (merged.files.length === 0 && merged.folders.length === 1) {
        const only = merged.folders[0]!;
        merged = { ...only, name: `${merged.name}/${only.name}` };
      }
      return finish(merged);
    });
    f.folders.sort((a, b) => collator.compare(a.name, b.name));
    f.files = sortFiles(f.files, sort);
    return f;
  };
  return finish(root);
}

export type TreeRow<T> =
  | { kind: 'folder'; folder: TreeFolder<T>; depth: number; collapsed: boolean }
  | { kind: 'file'; item: T; depth: number };

/** The visible rows of a tree, depth-first; children of collapsed folders are skipped. */
export function flattenTree<T>(root: TreeFolder<T>, collapsed: ReadonlySet<string>): TreeRow<T>[] {
  const rows: TreeRow<T>[] = [];
  const walk = (f: TreeFolder<T>, depth: number) => {
    for (const sub of f.folders) {
      const isCollapsed = collapsed.has(sub.path);
      rows.push({ kind: 'folder', folder: sub, depth, collapsed: isCollapsed });
      if (!isCollapsed) walk(sub, depth + 1);
    }
    for (const item of f.files) rows.push({ kind: 'file', item, depth });
  };
  walk(root, 0);
  return rows;
}

const rowKey = <T extends { path: string }>(r: TreeRow<T>) => (r.kind === 'folder' ? `d:${r.folder.path}` : `f:${r.item.path}`);

/**
 * `rows` with the row objects of `previous` kept where nothing changed, so a keyed list only
 * re-renders the rows that did (folding a folder, one file staged).
 */
export function reuseRows<T extends { path: string }>(
  previous: ReadonlyMap<string, TreeRow<T>>,
  rows: TreeRow<T>[],
  sameItem: (a: T, b: T) => boolean = (a, b) => a === b,
): { rows: TreeRow<T>[]; byKey: Map<string, TreeRow<T>> } {
  const byKey = new Map<string, TreeRow<T>>();
  const out = rows.map(r => {
    const key = rowKey(r);
    const old = previous.get(key);
    const same = old && old.depth === r.depth && (r.kind === 'folder'
      ? old.kind === 'folder' && old.folder === r.folder && old.collapsed === r.collapsed
      : old.kind === 'file' && sameItem(old.item, r.item));
    const row = same ? old : r;
    byKey.set(key, row);
    return row;
  });
  return { rows: out, byKey };
}

/** Rows shown at first in a long list; the rest on demand ("Show all"), which keeps the DOM small. */
export const ROW_LIMIT = 500;

/** Every file in a folder and its subfolders. */
export function folderFiles<T>(folder: TreeFolder<T>): T[] {
  return [...folder.folders.flatMap(f => folderFiles(f)), ...folder.files];
}

/** What a folder's context menu offers for the files it holds on one side of the staging panel. */
export function folderActions(side: 'staged' | 'unstaged' | 'conflicted', files: { status?: WorkdirStatus }[]): string[] {
  if (side === 'conflicted' || !files.length) return [];
  const out = side === 'staged' ? ['unstage', 'discard'] : ['stage', 'discard'];
  out.push('stash', 'ignore');
  if (files.some(f => f.status !== 'Untracked')) out.push('ignore-untrack');
  return out;
}

// ── Persistence ──────────────────────────────────────────────────────────────

const KEY = (panel: string) => `gitsu.fileList.${panel}`;

export function loadFileListPrefs(panel: string): FileListPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY(panel)) ?? 'null') as Partial<FileListPrefs> | null;
    return {
      mode: raw?.mode === 'tree' ? 'tree' : 'list',
      sort: raw?.sort === 'name' || raw?.sort === 'status' ? raw.sort : 'path',
    };
  } catch {
    return { ...DEFAULT_FILE_LIST_PREFS };
  }
}

export function saveFileListPrefs(panel: string, prefs: FileListPrefs): void {
  try { localStorage.setItem(KEY(panel), JSON.stringify(prefs)); } catch { /* storage unavailable */ }
}

/** Left padding of a tree row: one level is the width of a folder chevron plus its gap, so a file lines up with its folder's name. */
export function treeIndent(depth: number): string {
  return `${6 + Math.max(0, depth) * 16}px`;
}
