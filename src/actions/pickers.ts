// Palette pickers: checkout branch, switch / open repository, view file at HEAD, file
// history, blame and theme. File pickers share one file list; the file views plug in with
// `registerFileViewer` (stores/fileViewStore.ts).
import { invoke } from '@tauri-apps/api/core';
import type { BranchInfo, CommitInfo } from '../types';
import { activeRepoId, getActiveRepo, loadRecentRepos, openRepo, openRepos, repoVersion, switchRepo } from '../stores/repoStore';
import { appSettings, updateAppSettings, type ThemeSetting } from '../stores/appStore';
import { tabLabel } from '../stores/tabStore';
import { checkoutBranch } from '../components/BranchSwitcher';
import { toastError } from '../utils/errorHandler';
import { pathKey } from '../utils/shellUtils';
import { registerPicker, type PickerItem, type PickerResult } from './registry';
import { graphFilterOf, graphPrefsFor } from '../components/graph/graphPrefs';
import { revealCommitInGraph } from '../components/graph/graphStore';
import { showToast } from '../components/Toast';
import { loadWorkspaces, workspaces, type Workspace } from '../stores/repoLibrary';
import { lfsPatterns, untrackLfsPattern } from '../lfsActions';
import { formatDate } from '../utils/dateFormat';

/** Commits listed by the "Go to commit" picker (the graph search covers older ones). */
export const COMMIT_PICKER_LIMIT = 10_000;

/** Windows paths show with backslashes everywhere; recent entries are stored with forward slashes. */
export function displayPath(path: string): string {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\') ? path.replace(/\//g, '\\') : path;
}

export function commitItem(c: CommitInfo): PickerItem {
  const date = formatDate(c.date, 'short');
  return {
    id: c.sha,
    label: c.message_short || '(no message)',
    detail: [c.sha.slice(0, 7), c.author, date].filter(Boolean).join(' · '),
    search: `${c.sha} ${c.author} ${c.author_email}`,
    hint: c.refs?.find(r => r.is_head) ? 'HEAD' : c.refs?.[0]?.name,
  };
}

// ── File viewers (extension point) ─────────────────────────────────────────

export type FileViewKind = 'history' | 'blame' | 'file';
type FileViewer = (repoId: string, path: string, rev?: string) => void;

const fileViewers = new Map<FileViewKind, FileViewer>();

/** Called by the file views (history, blame, file content); the pickers then open them. */
export function registerFileViewer(kind: FileViewKind, open: FileViewer): void {
  fileViewers.set(kind, open);
}

export function openFileAtHead(repoId: string, path: string): void {
  fileViewers.get('file')?.(repoId, path, 'HEAD');
}

// ── File list ────────────────────────────────────────────────────────────────

export interface FileList { tracked: string[]; untracked: string[]; index_only: string[]; truncated: boolean }

let fileCache: { key: string; promise: Promise<FileList> } | null = null;

/** Tracked + untracked paths of the active repository, shared by the file pickers per repo version. */
function listFiles(repoId: string): Promise<FileList> {
  const key = `${repoId}:${repoVersion()}`;
  if (fileCache?.key !== key) {
    const promise = invoke<FileList>('cmd_list_files', { repoId });
    fileCache = { key, promise };
    promise.catch(() => { if (fileCache?.promise === promise) fileCache = null; });
  }
  return fileCache.promise;
}

export type FileState = 'tracked' | 'index-only' | 'untracked';

/** Why a file can't be picked, per state; a missing reason makes it pickable. */
export type FileReasons = Partial<Record<FileState, string>>;

export function fileItem(path: string, state: FileState, reasons: FileReasons = {}): PickerItem {
  const slash = path.lastIndexOf('/');
  return {
    id: path,
    label: slash < 0 ? path : path.slice(slash + 1),
    detail: slash < 0 ? undefined : path.slice(0, slash),
    search: path,
    hint: state === 'untracked' ? 'untracked' : state === 'index-only' ? 'new, staged' : undefined,
    disabledReason: reasons[state],
  };
}

export function fileListItems(list: FileList, reasons: FileReasons): PickerItem[] {
  const indexOnly = new Set(list.index_only ?? []);
  return [
    ...list.tracked.map(p => fileItem(p, indexOnly.has(p) ? 'index-only' : 'tracked', reasons)),
    ...list.untracked.map(p => fileItem(p, 'untracked', reasons)),
  ];
}

async function fileItems(reasons: FileReasons): Promise<PickerResult> {
  const id = activeRepoId();
  if (!id) return { items: [] };
  const list = await listFiles(id);
  return {
    items: fileListItems(list, reasons),
    note: list.truncated ? `Large repository: only the first ${(list.tracked.length + list.untracked.length).toLocaleString()} files are listed.` : undefined,
  };
}

function withRepo(fn: (repoId: string, item: PickerItem) => void) {
  return (item: PickerItem) => {
    const id = activeRepoId();
    if (id) fn(id, item);
  };
}

// ── Workspaces ───────────────────────────────────────────────────────────────

/** Opens every repository of a workspace (open ones are kept) and shows its first one. */
export async function openWorkspace(ws: Workspace): Promise<void> {
  let first: string | null = null;
  const failed: string[] = [];
  for (const r of ws.repos) {
    try {
      const existing = openRepos().find(o => pathKey(o.path) === pathKey(r.path));
      const id = existing ? existing.id : (await openRepo(r.path)).id;
      first ??= id;
    } catch {
      failed.push(r.name);
    }
  }
  if (first) await switchRepo(first);
  if (failed.length) showToast(`Opened ${ws.repos.length - failed.length} of ${ws.repos.length} repositories of ${ws.name}`, 'warn', `Could not open ${failed.join(', ')}`);
}

// ── Registration ─────────────────────────────────────────────────────────────

const THEMES: { id: ThemeSetting; label: string }[] = [
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
  { id: 'system', label: 'System (follow the OS)' },
];

export function registerPickers(): void {
  registerPicker({
    id: 'checkout',
    title: 'Checkout branch',
    placeholder: 'Branch name…',
    needsRepo: true,
    emptyText: 'No matching branch',
    async load() {
      const id = activeRepoId();
      if (!id) return [];
      const branches = await invoke<BranchInfo[]>('cmd_list_branches', { repoId: id });
      const usable = branches.filter(b => !b.name.endsWith('/HEAD'));
      const locals = new Set(usable.filter(b => b.is_local).map(b => b.name));
      const item = (b: BranchInfo): PickerItem => {
        const short = b.name.slice(b.name.indexOf('/') + 1);
        return {
          id: `${b.is_local ? 'l' : 'r'}:${b.name}`,
          label: b.name,
          detail: b.is_local ? (b.upstream ?? undefined) : locals.has(short) ? `checks out ${short}` : 'creates a tracking branch',
          hint: b.is_head ? 'current' : b.is_local ? undefined : 'remote',
          disabledReason: b.is_head ? 'Already checked out' : undefined,
        };
      };
      return [...usable.filter(b => b.is_local).map(item), ...usable.filter(b => !b.is_local).map(item)];
    },
    async pick(item) {
      const id = activeRepoId();
      if (!id) return;
      try {
        const branches = await invoke<BranchInfo[]>('cmd_list_branches', { repoId: id });
        const name = item.id.slice(2);
        const b = branches.find(x => x.name === name && x.is_local === item.id.startsWith('l:'));
        if (b) await checkoutBranch(id, b, branches);
      } catch (e) {
        toastError(e, 'Checkout failed');
      }
    },
  });

  registerPicker({
    id: 'open-repo',
    title: 'Open repository',
    placeholder: 'Open tab or recent repository…',
    emptyText: 'No matching repository — use “Open repository…” to browse',
    load() {
      const open = openRepos();
      const openKeys = new Set(open.map(r => pathKey(r.path)));
      const active = getActiveRepo()?.id;
      const items = [
        ...open.map(r => ({
          id: r.path,
          label: tabLabel(r),
          detail: displayPath(r.path),
          hint: r.missing ? 'missing' : r.id === active ? 'current' : 'open',
          disabledReason: !r.missing && r.id === active ? 'Already the active tab' : undefined,
          missing: !!r.missing,
        })),
        ...loadRecentRepos()
          .filter(r => !openKeys.has(pathKey(r.path)))
          .map(r => ({ id: r.path, label: r.name, detail: displayPath(r.path), hint: 'recent', missing: false })),
      ];
      // A repository whose folder is gone must not be the default row: Enter on it only leads to an error.
      return [...items.filter(i => !i.missing), ...items.filter(i => i.missing)].map(({ missing: _missing, ...item }) => item);
    },
    async pick(item) {
      const existing = openRepos().find(r => pathKey(r.path) === pathKey(item.id));
      if (existing) { switchRepo(existing.id); return; }
      try { await openRepo(item.id); } catch (e) { toastError(e, 'Could not open repository'); }
    },
  });

  registerPicker({
    id: 'view-file',
    title: 'View file at HEAD',
    placeholder: 'File name or path…',
    needsRepo: true,
    emptyText: 'No matching file',
    load: () => fileItems({ untracked: 'Untracked: not in HEAD yet', 'index-only': 'Staged but not committed: not in HEAD yet' }),
    pick: withRepo((id, item) => openFileAtHead(id, item.id)),
  });

  registerPicker({
    id: 'file-history',
    title: 'File history',
    placeholder: 'File name or path…',
    needsRepo: true,
    emptyText: 'No matching file',
    async load() {
      const res = await fileItems({ untracked: 'Untracked: no history yet', 'index-only': 'New file: no history yet' });
      if (fileViewers.has('history')) return res;
      const note = 'The file history view is not available yet: the file opens as it is at HEAD.';
      return { items: res.items, note: res.note ? `${note} ${res.note}` : note };
    },
    pick: withRepo((id, item) => (fileViewers.get('history') ?? openFileAtHead)(id, item.id)),
  });

  registerPicker({
    id: 'blame-file',
    title: 'Blame',
    placeholder: 'File name or path…',
    needsRepo: true,
    emptyText: 'No matching file',
    load: () => fileItems({}),
    pick: withRepo((id, item) => fileViewers.get('blame')?.(id, item.id)),
  });

  registerPicker({
    id: 'commit',
    title: 'Go to commit',
    placeholder: 'Commit message, SHA or author…',
    needsRepo: true,
    emptyText: 'No matching commit — the graph search (Ctrl/⌘+F) covers the whole history',
    async load() {
      const id = activeRepoId();
      if (!id) return [];
      const filter = graphFilterOf(graphPrefsFor(getActiveRepo()?.path));
      const page = await invoke<{ commits: CommitInfo[]; total: number }>('cmd_graph_commits', { repoId: id, filter, skip: 0, limit: COMMIT_PICKER_LIMIT });
      const items = page.commits.filter(c => c.sha !== 'WIP').map(commitItem);
      return {
        items,
        note: page.total > items.length
          ? `The ${items.length.toLocaleString('en')} most recent of ${page.total.toLocaleString('en')} commits are listed; the graph search covers the rest.`
          : undefined,
      };
    },
    async pick(item) {
      if (!(await revealCommitInGraph(item.id))) {
        showToast('Commit not shown in the graph', 'info', 'It may be hidden by the current scope or hidden refs.');
      }
    },
  });

  registerPicker({
    id: 'workspace',
    title: 'Open workspace',
    placeholder: 'Workspace…',
    emptyText: 'No workspace — use “New workspace…” to create one',
    async load() {
      try { await loadWorkspaces(); } catch (e) { toastError(e, 'Could not load workspaces'); }
      return workspaces().map(ws => ({
        id: ws.id,
        label: ws.name,
        detail: `${ws.repos.length} repositor${ws.repos.length === 1 ? 'y' : 'ies'}`,
        search: ws.repos.map(r => r.name).join(' '),
        disabledReason: ws.repos.length ? undefined : 'No repository in this workspace',
      }));
    },
    async pick(item) {
      const ws = workspaces().find(w => w.id === item.id);
      if (ws) await openWorkspace(ws);
    },
  });

  registerPicker({
    id: 'lfs-untrack',
    title: 'Untrack with Git LFS',
    placeholder: 'Tracked pattern…',
    needsRepo: true,
    emptyText: 'No pattern is tracked with Git LFS',
    async load() {
      const patterns = await lfsPatterns();
      return patterns.map(p => ({ id: p.pattern, label: p.pattern, detail: p.source }));
    },
    pick: item => untrackLfsPattern(item.id),
  });

  registerPicker({
    id: 'theme',
    title: 'Switch theme',
    placeholder: 'Theme…',
    load: () => THEMES.map(t => ({
      id: t.id,
      label: t.label,
      hint: appSettings().theme === t.id ? 'current' : undefined,
    })),
    pick: item => { void updateAppSettings({ theme: item.id as ThemeSetting }); },
  });
}
