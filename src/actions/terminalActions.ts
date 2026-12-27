// Terminal tab actions: new, close, next / previous, go to tab N, move, close all. Registered
// when the terminal panel module loads. Key bindings stay on combos the terminal lets through
// to the app (see `terminalAllows`) and clear of the repository tab ones (Ctrl+1…9, Ctrl+W).
import type { AppAction } from './registry';
import { registerActions } from './registry';
import { setTerminalOpen } from '../stores/appStore';
import { activeRepoId } from '../stores/repoStore';
import { confirm } from '../components/ConfirmDialog';
import { closeAllMessage } from '../utils/terminalTabs';
import {
  activeSessionOf, canMoveSession, closeAllOf, closeSession, closeSessions, createSession, cycleSession,
  gotoSession, moveSession, sessionsOf, setTerminalPanelMode, terminalPanelMode,
} from '../stores/terminalStore';

const NO_TAB = 'No terminal tab is open';

function reveal(): void {
  setTerminalOpen(true);
  if (terminalPanelMode() === 'minimized') setTerminalPanelMode('normal');
}

/** Closes the terminals of the repository, asking first when any still runs; only the ones listed there close. */
export async function closeAllTerminals(repoId: string): Promise<void> {
  const plan = closeAllOf(repoId);
  if (plan.sessions.length === 0) return;
  if (plan.confirm) {
    const ok = await confirm({
      title: plan.sessions.length === 1 ? 'Close the terminal?' : `Close all ${plan.sessions.length} terminals?`,
      message: closeAllMessage(plan.running),
      confirmLabel: plan.sessions.length === 1 ? 'Close terminal' : 'Close all terminals',
      dangerConfirm: true,
    });
    if (!ok) return;
  }
  await closeSessions(plan.sessions.map(s => s.id));
}

const hasTabs = (): true | string => (sessionsOf(activeRepoId()).length > 0 ? true : NO_TAB);
const hasSeveral = (): true | string => (sessionsOf(activeRepoId()).length > 1 ? true : 'Only one terminal tab is open');

function gotoActions(): AppAction[] {
  return [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
    id: `terminal.goto${n}`,
    title: n === 9 ? 'Go to last terminal tab' : `Go to terminal tab ${n}`,
    category: 'View',
    keys: [`Mod+Shift+${n}`],
    inInput: true,
    hidden: n !== 9,
    needsRepo: true,
    enabled: () => (n === 9 ? hasTabs() : sessionsOf(activeRepoId()).length >= n || `There is no terminal tab ${n}`),
    run: () => { const id = activeRepoId(); if (id && gotoSession(id, n)) reveal(); },
  }));
}

export const TERMINAL_ACTIONS: AppAction[] = [
  {
    id: 'terminal.new', title: 'New terminal tab', category: 'View', keys: ['Mod+Shift+N'], inInput: true, needsRepo: true,
    keywords: ['shell', 'console', 'session'],
    run: () => { const id = activeRepoId(); if (id) { reveal(); void createSession(id); } },
  },
  {
    id: 'terminal.close', title: 'Close terminal tab', category: 'View', keys: ['Mod+Shift+W'], inInput: true, needsRepo: true,
    keywords: ['shell', 'console', 'session', 'kill'],
    enabled: hasTabs,
    run: () => { const s = activeSessionOf(activeRepoId()); if (s) void closeSession(s.id); },
  },
  {
    id: 'terminal.next', title: 'Next terminal tab', category: 'View', keys: ['Mod+Shift+PageDown'], inInput: true, needsRepo: true,
    enabled: hasSeveral, run: () => { const id = activeRepoId(); if (id) { cycleSession(id, 1); reveal(); } },
  },
  {
    id: 'terminal.prev', title: 'Previous terminal tab', category: 'View', keys: ['Mod+Shift+PageUp'], inInput: true, needsRepo: true,
    enabled: hasSeveral, run: () => { const id = activeRepoId(); if (id) { cycleSession(id, -1); reveal(); } },
  },
  ...gotoActions(),
  {
    id: 'terminal.moveLeft', title: 'Move terminal tab left', category: 'View', needsRepo: true, keywords: ['reorder'],
    enabled: () => { const s = activeSessionOf(activeRepoId()); return !s ? NO_TAB : canMoveSession(s.id, -1) || 'The tab is already first'; },
    run: () => { const s = activeSessionOf(activeRepoId()); if (s) moveSession(s.id, -1); },
  },
  {
    id: 'terminal.moveRight', title: 'Move terminal tab right', category: 'View', needsRepo: true, keywords: ['reorder'],
    enabled: () => { const s = activeSessionOf(activeRepoId()); return !s ? NO_TAB : canMoveSession(s.id, 1) || 'The tab is already last'; },
    run: () => { const s = activeSessionOf(activeRepoId()); if (s) moveSession(s.id, 1); },
  },
  {
    id: 'terminal.closeAll', title: 'Close all terminals…', category: 'View', needsRepo: true, keywords: ['kill', 'shell', 'console', 'sessions'],
    enabled: hasTabs,
    run: () => { const id = activeRepoId(); if (id) void closeAllTerminals(id); },
  },
];

registerActions(TERMINAL_ACTIONS);
