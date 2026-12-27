import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import {
  activeRepoId, closeRepo, mayLeaveActiveRepo, openRepo, openRepos, setOpenRepos, switchRepo, type ManagedRepo,
} from './repoStore';
import { appSettings } from './appStore';
import { confirm, promptText } from '../components/ConfirmDialog';
import { isRepoBusy } from '../gitActions';
import { showToast } from '../components/Toast';
import { toastError } from '../utils/errorHandler';
import { pathKey } from '../utils/shellUtils';
import { openRepoLink } from '../utils/deepLink';
import {
  closedNotOpen, cycleTab, orderTabs, parseClosedTabs, pushClosedTab, tabAtNumber, type ClosedTab, type TabGroup,
} from '../utils/tabs';

const CLOSED_KEY = 'gitsu_recently_closed_tabs';

function loadClosed(): ClosedTab[] {
  try { return parseClosedTabs(JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]')); } catch { return []; }
}

const [closedTabs, setClosedTabs] = createSignal<ClosedTab[]>(loadClosed());

/** Recently closed tabs, newest first, without the folders that are open again. */
export function recentlyClosed(): ClosedTab[] {
  return closedNotOpen(closedTabs(), openRepos());
}

function saveClosed(list: ClosedTab[]): void {
  setClosedTabs(list);
  try { localStorage.setItem(CLOSED_KEY, JSON.stringify(list)); } catch {}
}

/** Open tabs in display order (worktrees grouped when the setting is on) and their groups. */
export function tabLayout(): { order: ManagedRepo[]; groups: Record<string, TabGroup> } {
  return orderTabs(openRepos(), appSettings().group_worktree_tabs);
}

export function tabIds(): string[] {
  return tabLayout().order.map(r => r.id);
}

export function tabLabel(repo: Pick<ManagedRepo, 'name' | 'alias'>): string {
  return repo.alias?.trim() || repo.name;
}

function confirmCloseBusy(count: number): Promise<boolean> {
  return confirm({
    title: count > 1 ? `Close ${count} tabs with a running operation?` : 'Close a tab with a running operation?',
    message: 'The operation keeps running in the background, but you will not see its result or any conflict it leaves.',
    confirmLabel: count > 1 ? 'Close them' : 'Close tab',
    dangerConfirm: true,
  });
}

/** Closes a tab, asking first when an operation is running on it (unless `confirmed`). */
export async function closeTab(repoId: string, confirmed = false): Promise<boolean> {
  const repo = openRepos().find(r => r.id === repoId);
  if (!repo) return false;
  if (!confirmed && isRepoBusy(repoId) && !(await confirmCloseBusy(1))) return false;
  if (repoId === activeRepoId() && !(await mayLeaveActiveRepo())) return false;
  try {
    await closeRepo(repoId);
  } catch (e) {
    toastError(e, 'Could not close repository');
    return false;
  }
  saveClosed(pushClosedTab(closedTabs(), { path: repo.path, name: repo.name, alias: repo.alias ?? null, closedAt: Date.now() }));
  return true;
}

/** Closes several tabs; tabs with a running operation are kept unless the user confirms. */
export async function closeTabs(ids: string[]): Promise<void> {
  const busy = ids.filter(isRepoBusy);
  const closeBusy = busy.length > 0 && (await confirmCloseBusy(busy.length));
  for (const id of ids) {
    if (busy.includes(id) && !closeBusy) continue;
    await closeTab(id, true);
  }
}

/** Reopens `path` (default: the most recently closed tab), restoring its alias. */
export async function reopenClosedTab(path?: string): Promise<void> {
  const entry = path ? recentlyClosed().find(e => pathKey(e.path) === pathKey(path)) : recentlyClosed()[0];
  if (!entry) { showToast('No recently closed tab', 'info'); return; }
  saveClosed(closedTabs().filter(e => pathKey(e.path) !== pathKey(entry.path)));
  try {
    const repo = await openRepo(entry.path);
    if (entry.alias && !repo.alias) await setRepoAlias(repo.id, entry.alias);
  } catch (e) {
    toastError(e, `Could not reopen ${entry.alias || entry.name}`);
  }
}

export async function setRepoAlias(repoId: string, alias: string | null): Promise<void> {
  try {
    const updated = await invoke<ManagedRepo>('cmd_set_repo_alias', { repoId, alias });
    setOpenRepos(prev => prev.map(r => (r.id === repoId ? { ...r, alias: updated.alias ?? null } : r)));
  } catch (e) {
    toastError(e, 'Could not rename tab');
  }
}

export async function renameTab(repoId: string): Promise<void> {
  const repo = openRepos().find(r => r.id === repoId);
  if (!repo) return;
  const name = await promptText({
    title: 'Rename tab',
    message: `Shown instead of “${repo.name}”. Enter the folder name again to go back to it.`,
    label: 'Tab name',
    initial: tabLabel(repo),
    confirmLabel: 'Rename',
    mono: false,
    validate: v => (v.length > 80 ? 'At most 80 characters' : null),
  });
  if (name === null) return;
  await setRepoAlias(repoId, name === repo.name ? null : name);
}

export function cycleActiveTab(dir: 1 | -1): void {
  const id = cycleTab(tabIds(), activeRepoId(), dir);
  if (id && id !== activeRepoId()) void switchRepo(id);
}

export function gotoTab(n: number): void {
  const id = tabAtNumber(tabIds(), n);
  if (id && id !== activeRepoId()) void switchRepo(id);
}

export function copyRepoPath(repoId: string): void {
  const repo = openRepos().find(r => r.id === repoId);
  if (!repo) return;
  navigator.clipboard.writeText(repo.path).then(
    () => showToast('Path copied', 'success', repo.path),
    e => toastError(e, 'Copy failed'),
  );
}

/** Copies a `gitsu://open` link to the repository: opening it elsewhere focuses or opens this folder. */
export function copyGitsuLink(repoId: string): void {
  const repo = openRepos().find(r => r.id === repoId);
  if (!repo) return;
  const link = openRepoLink(repo.path);
  navigator.clipboard.writeText(link).then(
    () => showToast('Gitsu link copied', 'success', link),
    e => toastError(e, 'Copy failed'),
  );
}
