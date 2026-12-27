// Every app action, registered once at startup. Ids of the original shortcut table
// (fetch, pull, push, newBranch, undo, terminal, openRepo, search, settings) are kept so
// saved key bindings stay valid.
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { registerActions, openPalette, type AppAction } from './registry';
import { registerPickers } from './pickers';
import { REPO_TOOL_ACTIONS } from './repoToolActions';
import { HOSTING_ACTIONS } from './hostingActions';
import { cleanState, notMidOperation, onBranch, REF_ACTIONS, registerRefPickers } from './refActions';
import { SETTINGS_ACTIONS } from './settingsActions';
import {
  appSettings, openModal, prPanelOpen, setPrPanelOpen, setTerminalOpen, terminalOpen, updateAppSettings, flashAction, type Density,
} from '../stores/appStore';
import { activeRepoId, getActiveRepo, repoVersion } from '../stores/repoStore';
import { hiddenPanels, togglePanel } from '../stores/layoutStore';
import { resetZoom, zoomIn, zoomOut } from '../stores/zoomStore';
import {
  closeTab, closeTabs, cycleActiveTab, gotoTab, recentlyClosed, renameTab, reopenClosedTab, tabIds,
} from '../stores/tabStore';
import { fetchWorkdirStatus } from '../stores/workdirStore';
import { activityOpen, setActivityOpen } from '../stores/activityStore';
import { agentsPanelOpen, setAgentsPanelOpen } from '../stores/agentStore';
import { exportChanges, pickPatchToApply } from '../patches';
import { diffPrefs, diffWrap, hasChangeNavigator, navigateChange, setDiffPrefs } from '../stores/diffPrefs';
import '../stores/fileViewStore';
import { graphPrefsFor, updateGraphPrefs } from '../components/graph/graphPrefs';
import { hasFinder, openFind, openFindInFocus } from '../stores/findStore';
import { graphNavigate } from '../components/graph/graphStore';
import { confirm } from '../components/ConfirmDialog';
import { discardUndoNote } from '../utils/fileStatus';
import { discardCoverage, reportUndoCoverage, type UndoCoverage } from '../utils/discardUndo';
import { showToast } from '../components/Toast';
import { busyOp, exclusive, isRepoBusy, openConflictsIfNeeded, redoButtonState, runFetch, runPull, runPush, runRedo, runUndo } from '../gitActions';
import { redoPlan, undoPlan } from '../stores/historyStore';
import { setManagementOpen, setWorkspaceEditorRequested } from '../stores/repoLibrary';
import { runMaintenance } from '../repoMaintenance';
import { cancelLfs, initializeLfs, runLfsAction, trackLfsPattern } from '../lfsActions';
import { LFS_ACTIONS } from '../utils/lfs';
import { toastError } from '../utils/errorHandler';
import { tabsToClose } from '../utils/tabs';
import type { StashInfo } from '../types';
import { newFile } from '../workfileActions';
import { prepareStashApply } from '../stashActions';
import { detectTools, initExternalTools, openDiffTool, openInEditor, openMergeTool, openTerminal, revealInFileManager } from '../externalTools';
import { diffTarget } from '../stores/diffTarget';
import { focusRightPanel, focusSidebar, installPanelNav } from '../panelNav';
import { noRemoteReason } from '../stores/remotesStore';
import { hasCommits } from '../stores/headStore';
import { activeOperationLabel, stashBlockedReason } from '../stores/operationState';
import { shortcutHint } from '../shortcuts';
import { formatShortcut } from '../keys';

// ── Availability helpers ─────────────────────────────────────────────────────

/** The active repository can be worked on (open and its folder present). */
function repoReady(): true | string {
  const r = getActiveRepo();
  if (!r) return 'Open a repository first';
  if (r.missing) return 'The repository folder was not found';
  return true;
}

function notBusy(): true | string {
  const ready = repoReady();
  if (ready !== true) return ready;
  return isRepoBusy(activeRepoId()!) ? 'Another operation is in progress' : true;
}

/** notBusy, and the active repository has a remote to talk to. */
function withRemote(): true | string {
  const ok = notBusy();
  return ok === true ? noRemoteReason() ?? true : ok;
}

/** withRemote, on a checked-out branch: the backend refuses to push or pull a detached HEAD. */
function onBranchWithRemote(): true | string {
  const b = onBranch();
  return b === true ? withRemote() : b;
}

/** repoReady, and the branch has a commit (nothing to branch from, merge into, pick onto, tag or bisect before). */
function withHistory(): true | string {
  const ok = repoReady();
  return ok === true && hasCommits() === false ? 'Create the first commit first' : ok;
}

/** The backend refuses to amend while a merge, cherry-pick or revert is in progress. */
function amendBlocked(): string | null {
  const op = activeOperationLabel();
  const what = op === 'merging' ? 'a merge' : op === 'cherry-picking' ? 'a cherry-pick' : op === 'reverting' ? 'a revert' : null;
  if (what) return `Cannot amend while ${what} is in progress`;
  return hasCommits() === false ? 'No commit to amend yet' : null;
}

type RepoCounts = NonNullable<ReturnType<typeof getActiveRepo>>;
const unstagedCount = (r: RepoCounts) => r.unstaged_count + (r.untracked_count ?? 0);
const hasChanges = () => { const r = getActiveRepo(); return !!r && r.staged_count + unstagedCount(r) + (r.conflicted_count ?? 0) > 0; };

/** notBusy, plus the reason when the repository's counts say there is nothing to act on. */
function whenRepoCount(count: (r: RepoCounts) => number, nothing: string): true | string {
  const ok = notBusy();
  if (ok !== true) return ok;
  return count(getActiveRepo()!) > 0 ? true : nothing;
}

// ── Working tree / commit helpers ────────────────────────────────────────────

function composer<T extends HTMLElement>(selector: string): T | null {
  return document.querySelector<T>(`.composer ${selector}`);
}

/** Shows the details / staging panel when hidden, so its fields can take focus. */
function revealRightPanel(): void {
  if (hiddenPanels().right) togglePanel('right', false);
}

function focusCommitMessage(): void {
  revealRightPanel();
  const input = composer<HTMLInputElement>('.composer-subject-input');
  if (!input) { showToast('No commit message field', 'info', 'Open a repository first.'); return; }
  input.focus();
}

/** Clicks the composer's commit button, reporting why it is disabled instead. */
function clickCommit(): void {
  revealRightPanel();
  const btn = composer<HTMLButtonElement>('.composer-commit-btn');
  if (!btn) return;
  if (btn.disabled) {
    showToast(btn.title || 'Nothing to commit', 'info');
    if (!composer<HTMLInputElement>('.composer-subject-input')?.value.trim()) focusCommitMessage();
    return;
  }
  btn.click();
}

async function stageOrUnstageAll(stage: boolean): Promise<boolean> {
  const id = activeRepoId();
  if (!id) return false;
  let ok = false;
  await exclusive(id, 'staging', async () => {
    try {
      await invoke(stage ? 'cmd_stage_all' : 'cmd_unstage_all', { repoId: id });
      ok = true;
      flashAction(stage ? 'Staged all changes' : 'Unstaged all changes');
    } catch (e) {
      toastError(e, stage ? 'Failed to stage all' : 'Failed to unstage all');
    }
  });
  return ok;
}

async function stageAllAndCommit(): Promise<void> {
  if (!composer<HTMLInputElement>('.composer-subject-input')?.value.trim()) {
    focusCommitMessage();
    showToast('Enter a commit message', 'info', 'Then press the shortcut again to stage everything and commit.');
    return;
  }
  if (await stageOrUnstageAll(true)) clickCommit();
}

async function discardAll(): Promise<void> {
  const id = activeRepoId();
  if (!id) return;
  let tracked: string[];
  try {
    const snap = await fetchWorkdirStatus(id, repoVersion());
    tracked = snap.unstaged.filter(e => e.status !== 'Untracked').map(e => e.path);
  } catch (e) {
    toastError(e, 'Could not read status');
    return;
  }
  if (!tracked.length) { showToast('No unstaged changes to tracked files', 'info'); return; }
  const uncovered = await discardCoverage(id, tracked);
  const ok = await confirm({
    title: 'Discard all unstaged changes?',
    message: `Unstaged changes to ${tracked.length} tracked file${tracked.length > 1 ? 's' : ''} are lost. Untracked files are kept.\n${discardUndoNote(uncovered, tracked.length, tracked.length > 1, false)}`,
    confirmLabel: 'Discard all',
    dangerConfirm: true,
  });
  if (!ok || activeRepoId() !== id) return;
  await exclusive(id, 'staging', async () => {
    try {
      reportUndoCoverage(await invoke<UndoCoverage>('cmd_discard_files', { repoId: id, paths: tracked, includeStaged: false }));
      flashAction('Discarded unstaged changes');
    } catch (e) {
      toastError(e, 'Failed to discard changes');
    }
  });
}

async function popLatestStash(): Promise<void> {
  const repo = getActiveRepo();
  if (!repo) return;
  let stashes: StashInfo[];
  try {
    stashes = await invoke<StashInfo[]>('cmd_list_stashes', { repoId: repo.id });
  } catch (e) {
    toastError(e, 'Could not list stashes');
    return;
  }
  const top = stashes[0];
  if (!top) { showToast('No stash to pop', 'info'); return; }
  const index = await prepareStashApply(repo.id, top.index ?? 0, 'Pop');
  if (index === null) return;
  await exclusive(repo.id, 'stash', async () => {
    try {
      await invoke('cmd_stash_pop', { repoId: repo.id, index });
      if (await openConflictsIfNeeded(repo.id)) showToast('Stash popped with conflicts', 'warn', 'Resolve the conflicted files, then commit.');
      else showToast('Stash popped', 'success', top.message);
    } catch (e) {
      if (await openConflictsIfNeeded(repo.id)) showToast('Stash applied with conflicts', 'warn', 'The stash was kept.');
      else toastError(e, 'Could not pop stash');
    }
  });
}

/** Ctrl/⌘+D: the file shown in the diff panel in the external diff tool (merge tool when conflicted). */
function openSelectedInDiffTool(): void {
  const t = diffTarget();
  if (!t || t.repoId !== activeRepoId()) { showToast('Select a file first', 'info', `Open a file of the working tree or of a commit, then press ${shortcutHint('externalDiff') || formatShortcut('Mod+D')}.`); return; }
  if (t.side === 'conflicted') { void openMergeTool(t.repoId, t.path); return; }
  void openDiffTool(t.repoId, t.sha ? { path: t.path, sha: t.sha } : { path: t.path, side: t.side === 'staged' ? 'staged' : 'unstaged' });
}

const withRepo = (fn: (id: string) => unknown) => () => { const id = activeRepoId(); if (id) void fn(id); };

/** Hides / shows a side panel; focus inside a panel being hidden moves to the graph. */
function toggleSidePanel(panel: 'sidebar' | 'right'): void {
  togglePanel(panel);
  if (!hiddenPanels()[panel]) return;
  const active = document.activeElement as HTMLElement | null;
  if (active?.closest?.(panel === 'sidebar' ? '.sidebar' : '.app-right')) {
    document.querySelector<HTMLElement>('.graph-container')?.focus();
  }
}

// Last state this action set; the window starts windowed.
const [fullscreen, setFullscreenState] = createSignal(false);

async function toggleFullscreen(): Promise<void> {
  try {
    const w = getCurrentWindow();
    const next = !(await w.isFullscreen());
    await w.setFullscreen(next);
    setFullscreenState(next);
  } catch (e) {
    toastError(e, 'Could not toggle full screen');
  }
}

// ── Registration ─────────────────────────────────────────────────────────────

const R = { needsRepo: true } as const;

function tabNumberActions(): AppAction[] {
  const list: AppAction[] = [];
  for (let n = 1; n <= 8; n++) {
    list.push({
      id: `tab.goto${n}`, title: `Go to tab ${n}`, category: 'Tabs', keys: [`Mod+${n}`], inInput: true, hidden: true,
      enabled: () => tabIds().length >= n || `There is no tab ${n}`,
      run: () => gotoTab(n),
    });
  }
  list.push({
    id: 'tab.gotoLast', title: 'Go to last tab', category: 'Tabs', keys: ['Mod+9'], inInput: true,
    enabled: () => tabIds().length > 0 || 'No open tab',
    run: () => gotoTab(9),
  });
  return list;
}

const DENSITIES: Density[] = ['compact', 'regular', 'comfy'];

export const APP_ACTIONS: AppAction[] = [
  // Application
  { id: 'palette', title: 'Command palette', category: 'Application', keys: ['Mod+P'], inInput: true, hidden: true, run: () => openPalette() },
  { id: 'settings', title: 'Settings…', category: 'Application', keys: ['Mod+,'], inInput: true, keywords: ['preferences', 'options'], run: () => openModal('settings') },
  { id: 'shortcuts', title: 'Keyboard shortcuts', category: 'Application', keys: ['Mod+/'], inInput: true, keywords: ['keys', 'bindings', 'help', 'cheatsheet'], run: () => openModal('shortcuts') },
  { id: 'keybindings', title: 'Customize shortcuts…', category: 'Application', keywords: ['key bindings', 'keys', 'rebind', 'keymap'], run: () => openModal('settings', 'shortcuts') },
  { id: 'aiSettings', title: 'AI: Settings…', category: 'Application', keywords: ['openai', 'anthropic', 'ollama', 'model'], run: () => openModal('ai-settings') },

  // View
  { id: 'theme', title: 'Switch theme…', category: 'View', keywords: ['dark', 'light', 'appearance', 'color'], picker: 'theme', run: () => openPalette({ picker: 'theme' }) },
  ...(['dark', 'light', 'system'] as const).map((t): AppAction => ({
    id: `theme.${t}`, title: `Theme: ${t[0].toUpperCase()}${t.slice(1)}`, category: 'View', keywords: ['appearance', 'color'],
    run: () => { void updateAppSettings({ theme: t }); },
  })),
  ...DENSITIES.map((d): AppAction => ({
    id: `density.${d}`, title: `Density: ${d[0].toUpperCase()}${d.slice(1)}`, category: 'View', keywords: ['rows', 'spacing', 'compact', 'layout'],
    run: () => { void updateAppSettings({ density: d }); },
  })),
  { id: 'zoomIn', title: 'Zoom in', category: 'View', keys: ['Mod+='], inInput: true, overModal: true, keywords: ['bigger', 'scale', 'font'], run: zoomIn },
  { id: 'zoomOut', title: 'Zoom out', category: 'View', keys: ['Mod+-'], inInput: true, overModal: true, keywords: ['smaller', 'scale', 'font'], run: zoomOut },
  { id: 'zoomReset', title: 'Reset zoom', category: 'View', keys: ['Mod+0'], inInput: true, overModal: true, keywords: ['100%', 'actual size', 'scale'], run: resetZoom },
  { id: 'fullscreen', title: 'Full screen', category: 'View', keys: ['F11'], inInput: true, overModal: true, keywords: ['toggle', 'fullscreen'], checked: fullscreen, run: () => { void toggleFullscreen(); } },
  { id: 'toggleSidebar', title: 'Sidebar', category: 'View', keys: ['Mod+J'], inInput: true, keywords: ['left panel', 'branches', 'toggle', 'show', 'hide'], checked: () => !hiddenPanels().sidebar, run: () => toggleSidePanel('sidebar') },
  { id: 'toggleRightPanel', title: 'Details / staging panel', category: 'View', keys: ['Mod+K'], inInput: true, keywords: ['right panel', 'commit panel', 'toggle', 'show', 'hide'], checked: () => !hiddenPanels().right, run: () => toggleSidePanel('right') },
  { id: 'terminal', title: 'Terminal', category: 'View', keys: ['Mod+`'], inInput: true, overModal: true, keywords: ['shell', 'console', 'toggle', 'show', 'hide'], checked: terminalOpen, run: () => setTerminalOpen(v => !v) },
  { id: 'activityLog', title: 'Activity log', category: 'View', keywords: ['history of operations', 'git commands', 'hooks', 'log', 'output', 'toggle', 'show', 'hide'], checked: activityOpen, run: () => setActivityOpen(v => !v) },
  { id: 'agentsPanel', title: 'Agents panel', category: 'View', keywords: ['agent sessions', 'worktrees', 'claude', 'codex', 'gemini', 'ai', 'toggle', 'show', 'hide'], checked: agentsPanelOpen, run: () => setAgentsPanelOpen(v => !v) },
  { id: 'prPanel', title: 'Pull requests panel', category: 'View', keywords: ['pr', 'merge request', 'github', 'gitlab', 'bitbucket', 'toggle', 'show', 'hide'], checked: prPanelOpen, run: () => setPrPanelOpen(v => !v) },
  { id: 'toggleSyntax', title: 'Syntax highlighting', category: 'View', keywords: ['colors', 'highlight', 'code', 'toggle'],
    checked: () => appSettings().syntax_highlighting,
    run: () => { const on = !appSettings().syntax_highlighting; void updateAppSettings({ syntax_highlighting: on }); flashAction(on ? 'Syntax highlighting on' : 'Syntax highlighting off'); } },
  { id: 'diff.toggleWhitespace', title: 'Diff: Ignore whitespace', category: 'View', keywords: ['-w', 'spaces', 'indentation'],
    checked: () => diffPrefs().ignoreWhitespace,
    run: () => { const on = !diffPrefs().ignoreWhitespace; setDiffPrefs({ ignoreWhitespace: on }); flashAction(on ? 'Ignoring whitespace in diffs' : 'Showing whitespace changes'); } },
  { id: 'diff.toggleWordDiff', title: 'Diff: Highlight changed words', category: 'View', keywords: ['word diff', 'intra-line', 'inline changes'],
    checked: () => diffPrefs().wordDiff,
    run: () => { const on = !diffPrefs().wordDiff; setDiffPrefs({ wordDiff: on }); flashAction(on ? 'Highlight changed words on' : 'Highlight changed words off'); } },
  { id: 'diff.toggleWrap', title: 'Diff: Wrap long lines', category: 'View', keywords: ['word wrap', 'wrap', 'long lines', 'toggle'],
    checked: diffWrap,
    run: () => setDiffPrefs({ wrap: !diffWrap() }) },
  { id: 'diff.toggleFullFile', title: 'Diff: Full file', category: 'View', keywords: ['context', 'whole file', 'hunks', 'toggle'],
    checked: () => diffPrefs().layout === 'full',
    run: () => setDiffPrefs({ layout: diffPrefs().layout === 'full' ? 'hunks' : 'full' }) },
  { id: 'diff.nextChange', title: 'Next change', category: 'View', keys: ['Alt+ArrowDown'], keywords: ['diff', 'hunk'],
    enabled: () => hasChangeNavigator() || 'No diff is shown', run: () => { if (!navigateChange(1)) showToast('No more changes below', 'info'); } },
  { id: 'diff.prevChange', title: 'Previous change', category: 'View', keys: ['Alt+ArrowUp'], keywords: ['diff', 'hunk'],
    enabled: () => hasChangeNavigator() || 'No diff is shown', run: () => { if (!navigateChange(-1)) showToast('No more changes above', 'info'); } },

  // Tabs
  { id: 'closeTab', title: 'Close tab', category: 'Tabs', keys: ['Mod+W'], inInput: true, ...R, run: () => { const id = activeRepoId(); if (id) void closeTab(id); } },
  { id: 'reopenTab', title: 'Reopen closed tab', category: 'Tabs', keys: ['Mod+Shift+T'], inInput: true, keywords: ['restore', 'undo close'],
    enabled: () => recentlyClosed().length > 0 || 'No recently closed tab', run: () => reopenClosedTab() },
  { id: 'nextTab', title: 'Next tab', category: 'Tabs', keys: ['Ctrl+Tab'], inInput: true, enabled: () => tabIds().length > 1 || 'Only one tab is open', run: () => cycleActiveTab(1) },
  { id: 'prevTab', title: 'Previous tab', category: 'Tabs', keys: ['Ctrl+Shift+Tab'], inInput: true, enabled: () => tabIds().length > 1 || 'Only one tab is open', run: () => cycleActiveTab(-1) },
  ...tabNumberActions(),
  { id: 'closeOtherTabs', title: 'Close other tabs', category: 'Tabs', ...R,
    enabled: () => tabIds().length > 1 || 'Only one tab is open',
    run: () => { const id = activeRepoId(); if (id) void closeTabs(tabsToClose(tabIds(), id, 'others')); } },
  { id: 'closeTabsRight', title: 'Close tabs to the right', category: 'Tabs', ...R,
    enabled: () => { const ids = tabIds(); return ids[ids.length - 1] !== activeRepoId() || 'No tab to the right'; },
    run: () => { const id = activeRepoId(); if (id) void closeTabs(tabsToClose(tabIds(), id, 'right')); } },
  { id: 'renameTab', title: 'Rename tab…', category: 'Tabs', keywords: ['alias', 'label'], ...R, run: () => { const id = activeRepoId(); if (id) void renameTab(id); } },

  // Repository
  { id: 'openRepo', title: 'Open repository…', category: 'Repository', keys: ['Mod+O'], inInput: true, keywords: ['folder', 'browse'], run: () => openModal('repo-picker') },
  { id: 'switchRepo', title: 'Switch repository…', category: 'Repository', keys: ['Mod+Shift+O'], inInput: true, keywords: ['open', 'recent', 'tab'], picker: 'open-repo', run: () => openPalette({ picker: 'open-repo' }) },
  { id: 'cloneRepo', title: 'Clone repository…', category: 'Repository', keywords: ['url', 'download'], run: () => openModal('repo-picker', 'clone') },
  { id: 'initRepo', title: 'New repository…', category: 'Repository', keywords: ['initialize', 'init', 'create', '.gitignore', 'license', 'publish'], run: () => openModal('init-repo') },
  { id: 'repoManagement', title: 'Repository management', category: 'Repository', keywords: ['favorites', 'project folders', 'workspaces', 'fetch all', 'pull all'], run: () => setManagementOpen(true) },
  { id: 'openWorkspace', title: 'Open workspace…', category: 'Repository', keywords: ['workspaces', 'group', 'open all'], picker: 'workspace', run: () => openPalette({ picker: 'workspace' }) },
  { id: 'newWorkspace', title: 'New workspace…', category: 'Repository', keywords: ['workspaces', 'group', 'create'], run: () => { setManagementOpen(true); setWorkspaceEditorRequested(true); } },
  { id: 'gitConfig', title: 'Git config…', category: 'Repository', keywords: ['gitconfig', 'user.name', 'user.email', 'settings', 'configuration'], run: () => openModal('settings', 'gitconfig') },
  { id: 'maintenance', title: 'Repository maintenance', category: 'Repository', keywords: ['gc', 'garbage collect', 'optimize', 'compact', 'pack'], ...R, enabled: notBusy,
    run: () => { const id = activeRepoId(); if (id) void runMaintenance(id); } },
  { id: 'worktrees', title: 'Add worktree…', category: 'Repository', keywords: ['worktrees'], ...R, enabled: repoReady, run: () => openModal('add-worktree') },
  { id: 'viewFile', title: 'View file at HEAD…', category: 'Repository', keywords: ['open file', 'find file', 'go to file'], ...R, enabled: repoReady, picker: 'view-file', run: () => openPalette({ picker: 'view-file' }) },
  { id: 'fileHistory', title: 'File history…', category: 'Repository', keys: ['Mod+Shift+H'], inInput: true, keywords: ['log', 'file'], ...R, enabled: repoReady, picker: 'file-history', run: () => openPalette({ picker: 'file-history' }) },
  { id: 'blameFile', title: 'Blame file…', category: 'Repository', keywords: ['annotate', 'who changed', 'author'], ...R, enabled: repoReady, picker: 'blame-file', run: () => openPalette({ picker: 'blame-file' }) },

  // Remote
  { id: 'fetch', title: 'Fetch', category: 'Remote', keys: ['Mod+Shift+F'], inInput: true, ...R, enabled: withRemote, run: () => { void runFetch(); } },
  { id: 'pull', title: 'Pull', category: 'Remote', keys: ['Mod+Shift+L'], inInput: true, ...R, enabled: cleanState(onBranchWithRemote), run: () => { void runPull(); } },
  // Same order as the toolbar's pull menu.
  { id: 'pullFastForward', title: 'Pull (fast-forward only)', category: 'Remote', keywords: ['ff-only', 'update'], ...R, enabled: cleanState(onBranchWithRemote), run: () => { void runPull({ mode: 'ff-only' }); } },
  { id: 'pullMerge', title: 'Pull (merge)', category: 'Remote', keywords: ['merge commit', 'update'], ...R, enabled: cleanState(onBranchWithRemote), run: () => { void runPull({ mode: 'merge' }); } },
  { id: 'pullRebase', title: 'Pull (rebase)', category: 'Remote', ...R, enabled: cleanState(onBranchWithRemote), run: () => { void runPull({ mode: 'rebase' }); } },
  { id: 'push', title: 'Push', category: 'Remote', keys: ['Mod+Shift+K'], inInput: true, ...R, enabled: onBranchWithRemote, run: () => { void runPush(); } },
  { id: 'forcePush', title: 'Force push…', category: 'Remote', keywords: ['with lease'], ...R, enabled: onBranchWithRemote, run: () => { void runPush(getActiveRepo(), { force: true }); } },

  // Git LFS
  ...LFS_ACTIONS.map((a): AppAction => ({
    id: `lfs.${a.action}`, title: `Git LFS: ${a.label}`, category: 'Remote', keywords: ['lfs', 'large files', a.hint], ...R, enabled: notBusy,
    run: () => { void runLfsAction(a.action); },
  })),
  { id: 'lfs.cancel', title: 'Git LFS: Cancel transfer', category: 'Remote', keywords: ['lfs', 'stop'], ...R,
    enabled: () => busyOp() === 'lfs' || 'No Git LFS operation is running', run: cancelLfs },
  { id: 'lfs.install', title: 'Git LFS: Initialize on this repository', category: 'Remote', keywords: ['lfs', 'install', 'hooks', 'setup'], ...R, enabled: notBusy, run: () => { void initializeLfs(); } },
  { id: 'lfs.track', title: 'Git LFS: Track pattern…', category: 'Remote', keywords: ['lfs', '.gitattributes', 'large files'], ...R, enabled: notBusy, run: () => { void trackLfsPattern(); } },
  { id: 'lfs.untrack', title: 'Git LFS: Untrack pattern…', category: 'Remote', keywords: ['lfs', '.gitattributes'], ...R, enabled: notBusy, picker: 'lfs-untrack', run: () => openPalette({ picker: 'lfs-untrack' }) },

  // Branch
  { id: 'newBranch', title: 'New branch…', category: 'Branch', keys: ['Mod+B'], ...R, enabled: withHistory, run: () => openModal('new-branch') },
  { id: 'checkout', title: 'Check out branch…', category: 'Branch', keywords: ['switch branch'], ...R, enabled: repoReady, picker: 'checkout', run: () => openPalette({ picker: 'checkout' }) },
  { id: 'newTag', title: 'New tag…', category: 'Branch', ...R, enabled: withHistory, run: () => openModal('new-tag') },
  { id: 'merge', title: 'Merge…', category: 'Branch', ...R, enabled: cleanState(withHistory), run: () => openModal('merge') },
  { id: 'rebase', title: 'Interactive rebase…', category: 'Branch', keywords: ['squash', 'reword', 'fixup'], ...R, enabled: cleanState(withHistory), run: () => openModal('rebase') },
  { id: 'cherryPick', title: 'Cherry-pick…', category: 'Branch', ...R, enabled: cleanState(withHistory), run: () => openModal('cherry-pick') },
  { id: 'cherryPickInteractive', title: 'Interactive cherry-pick…', category: 'Branch', keywords: ['several commits', 'reorder', 'from branch'], ...R, enabled: cleanState(withHistory), run: () => openModal('cherry-pick-sequence', { commits: [] }) },
  { id: 'bisect', title: 'Bisect…', category: 'Branch', keywords: ['find bug', 'good', 'bad'], ...R, enabled: cleanState(withHistory), run: () => openModal('bisect') },

  // Working tree
  { id: 'stageAll', title: 'Stage all changes', category: 'Working tree', keys: ['Mod+Shift+S'], inInput: true, ...R, enabled: () => whenRepoCount(unstagedCount, 'Nothing to stage'), run: () => { void stageOrUnstageAll(true); } },
  { id: 'unstageAll', title: 'Unstage all changes', category: 'Working tree', keys: ['Mod+Shift+U'], inInput: true, ...R, enabled: () => whenRepoCount(r => r.staged_count, 'Nothing staged'), run: () => { void stageOrUnstageAll(false); } },
  { id: 'discardAll', title: 'Discard all unstaged changes…', category: 'Working tree', keywords: ['reset', 'revert files'], ...R, enabled: () => whenRepoCount(r => r.unstaged_count, 'No unstaged changes'), run: () => { void discardAll(); } },
  { id: 'stash', title: 'Stash changes…', category: 'Working tree', ...R,
    // As the toolbar: a stash would take the conflicted files' resolution state away.
    enabled: () => { const ok = repoReady(); if (ok !== true) return ok; if (getActiveRepo()?.conflicted_count) return 'Resolve the conflicted files first'; const blocked = stashBlockedReason(); if (blocked) return blocked; return hasChanges() ? true : 'Nothing to stash'; },
    run: () => openModal('stash') },
  { id: 'stashPop', title: 'Pop latest stash', category: 'Working tree', keywords: ['apply stash', 'unstash'], ...R, enabled: notBusy, run: () => { void popLatestStash(); } },
  { id: 'externalDiff', title: 'Open in external diff tool', category: 'Working tree', keys: ['Mod+D'], keywords: ['difftool', 'mergetool', 'compare'], ...R, enabled: repoReady, run: openSelectedInDiffTool },
  { id: 'openInEditor', title: 'Open repository in external editor', category: 'Repository', keywords: ['editor', 'ide', 'code'], ...R, enabled: repoReady, run: withRepo(id => openInEditor(id)) },
  { id: 'externalTerminal', title: 'Open repository in external terminal', category: 'Repository', keywords: ['shell', 'console', 'command line'], ...R, enabled: repoReady, run: withRepo(id => openTerminal(id)) },
  { id: 'revealRepo', title: 'Reveal repository in file manager', category: 'Repository', keywords: ['explorer', 'finder', 'folder', 'show in'], ...R, enabled: repoReady, run: withRepo(id => revealInFileManager(id)) },
  { id: 'newFile', title: 'New file…', category: 'Working tree', keywords: ['create file', 'add file'], ...R, enabled: notBusy, run: () => { const id = activeRepoId(); if (id) void newFile(id); } },
  { id: 'applyPatch', title: 'Apply patch…', category: 'Working tree', keywords: ['git apply', 'git am', 'mbox', 'diff file'], ...R, enabled: notMidOperation, run: () => { void pickPatchToApply(); } },
  ...(['staged', 'unstaged', 'all'] as const).map((scope): AppAction => ({
    id: `exportPatch.${scope}`, title: `Export ${scope === 'all' ? 'all working' : scope} changes as patch…`, category: 'Working tree', keywords: ['patch', 'diff', 'save'],
    ...R, enabled: repoReady, run: () => { const id = activeRepoId(); if (id) void exportChanges(id, { scope }); },
  })),
  { id: 'conflicts', title: 'Resolve conflicts…', category: 'Working tree', ...R,
    enabled: () => (getActiveRepo()?.conflicted_count ?? 0) > 0 || 'No conflicted files', run: () => openModal('conflicts') },
  // Same answer as the toolbar buttons (historyStore); an unknown plan stays enabled, and the run reports what it finds.
  { id: 'undo', title: 'Undo last operation', category: 'Working tree', keys: ['Mod+Z'], ...R,
    enabled: () => { const ok = notBusy(); if (ok !== true) return ok; const p = undoPlan.latest; return !p || p.can_undo ? true : 'Nothing to undo'; },
    run: () => { void runUndo(); } },
  { id: 'redo', title: 'Redo', category: 'Working tree', keys: ['Mod+Y', 'Mod+Shift+Z'], keywords: ['redo'], ...R,
    enabled: () => { const ok = notBusy(); if (ok !== true) return ok; const p = redoPlan.latest; if (!p) return true; const s = redoButtonState(p); return s.blocked ? s.label : true; },
    run: () => { void runRedo(); } },

  // Commit
  { id: 'focusCommitMessage', title: 'Focus commit message', category: 'Commit', keys: ['Mod+Shift+M'], inInput: true, ...R, enabled: repoReady, run: focusCommitMessage },
  { id: 'commit', title: 'Commit', category: 'Commit', fixedHint: { keys: formatShortcut('Mod+Enter'), note: 'in the commit message' }, ...R, enabled: notBusy, run: clickCommit },
  { id: 'stageAllCommit', title: 'Stage all and commit', category: 'Commit', keys: ['Mod+Shift+Enter'], inInput: true, ...R, enabled: notBusy, run: () => { void stageAllAndCommit(); } },
  { id: 'toggleAmend', title: 'Amend last commit', category: 'Commit', keywords: ['toggle', 'amend'], ...R,
    enabled: () => { const ok = repoReady(); return ok === true ? amendBlocked() ?? true : ok; },
    // The composer owns the amend state: its button says whether amend is on.
    checked: () => composer<HTMLButtonElement>('.composer-amend-btn')?.getAttribute('aria-pressed') === 'true',
    run: () => { revealRightPanel(); composer<HTMLButtonElement>('.composer-amend-btn')?.click(); } },

  // History
  { id: 'filterCommits', title: 'Find in commit graph', category: 'History', keys: ['Mod+F'], inInput: true, keywords: ['search', 'filter', 'sha', 'author'], ...R, enabled: repoReady,
    run: () => {
      // Inside a file view, diff or editor the same combo finds in that view.
      if (openFindInFocus()) return;
      const el = document.querySelector<HTMLInputElement>('.filter-input'); el?.focus(); el?.select();
    } },
  { id: 'findInView', title: 'Find in file or diff', category: 'View', keywords: ['search text', 'find in file', 'ctrl+f', 'next match'],
    // "Find in commit graph"'s key opens it while a file or diff has focus: say that key instead of "Not bound".
    get fixedHint() { const k = shortcutHint('filterCommits'); return k ? { keys: k, note: 'when a file or diff is open' } : undefined; },
    enabled: () => hasFinder() || 'Open a file or a diff first', run: () => { openFind(); } },
  { id: 'graph.smartVisibility', title: 'Graph: Smart view', category: 'History', ...R,
    checked: () => { const path = getActiveRepo()?.path; return !!path && graphPrefsFor(path).smart; },
    keywords: ['only current branch', 'upstream', 'target', 'hide other branches', 'focus', 'solo', 'smart branch visibility', 'toggle'],
    enabled: () => {
      const r = getActiveRepo();
      if (!r) return 'Open a repository first';
      return r.branch ? true : 'Check out a branch first (HEAD is detached)';
    },
    run: () => {
      const path = getActiveRepo()?.path;
      if (!path) return;
      const on = !graphPrefsFor(path).smart;
      updateGraphPrefs(path, p => ({ ...p, smart: on }));
      flashAction(on ? 'Showing the current branch, its upstream and target branches' : 'Showing all branches');
    } },
  { id: 'goToCommit', title: 'Go to commit…', category: 'History', keywords: ['find commit', 'sha', 'jump', 'log'], ...R, enabled: repoReady, picker: 'commit', run: () => openPalette({ picker: 'commit' }) },
  { id: 'search', title: 'Search history…', category: 'History', keys: ['Mod+Alt+F'], inInput: true, keywords: ['keyword', 'semantic', 'find commit'], ...R, enabled: repoReady, run: () => openModal('search') },

  // Graph (dispatched by the graph while it has focus)
  { id: 'graph.next', title: 'Next commit', category: 'Graph', keys: ['J'], scope: 'graph', hidden: true, run: () => graphNavigate('next') },
  { id: 'graph.prev', title: 'Previous commit', category: 'Graph', keys: ['K'], scope: 'graph', hidden: true, run: () => graphNavigate('prev') },
  // Shift+↑ / Shift+↓ extend the commit selection (graph keyboard handling).
  { id: 'graph.firstParent', title: 'Go to first parent', category: 'Graph', keys: ['Shift+J'], scope: 'graph', hidden: true, run: () => graphNavigate('firstParent') },
  { id: 'graph.firstChild', title: 'Go to first child', category: 'Graph', keys: ['Shift+K'], scope: 'graph', hidden: true, run: () => graphNavigate('firstChild') },
  { id: 'graph.focusLeft', title: 'Move focus to the sidebar', category: 'Graph', keys: ['H'], scope: 'graph', hidden: true, run: () => { focusSidebar(); } },
  { id: 'graph.focusRight', title: 'Move focus to the file list on the right', category: 'Graph', keys: ['L'], scope: 'graph', hidden: true, run: () => { focusRightPanel(); } },
  { id: 'graph.parent', title: 'Go to parent (choose for merges)', category: 'Graph', keys: ['P'], scope: 'graph', hidden: true, run: () => graphNavigate('parent') },
  { id: 'graph.jumpHead', title: 'Graph: Jump to HEAD', category: 'Graph', keywords: ['checked out', 'current commit'], ...R, enabled: repoReady, run: () => graphNavigate('head') },
  { id: 'graph.jumpPinned', title: 'Graph: Jump to pinned branch', category: 'Graph', keywords: ['pin', 'left'], ...R,
    enabled: () => { const r = getActiveRepo(); return repoReady() === true && r && !graphPrefsFor(r.path).pinned ? 'No branch is pinned' : repoReady(); },
    run: () => graphNavigate('pinned') },
];

let registered = false;

export function registerAppActions(): void {
  if (registered) return;
  registered = true;
  registerActions(APP_ACTIONS);
  registerActions(REPO_TOOL_ACTIONS);
  registerActions(HOSTING_ACTIONS);
  registerActions(REF_ACTIONS);
  registerActions(SETTINGS_ACTIONS);
  registerPickers();
  registerRefPickers();
  installPanelNav();
  initExternalTools();
  // One "Open in <editor>" entry per editor found on this computer.
  void detectTools().then(d => registerActions((d?.editors ?? []).map((ed): AppAction => ({
    id: `openIn.${ed.id}`, title: `Open repository in ${ed.name}`, category: 'Repository', keywords: ['editor', 'ide'],
    ...R, enabled: repoReady, run: withRepo(id => openInEditor(id, undefined, { editor: ed.id })),
  }))));
}

registerAppActions();
