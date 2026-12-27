// Terminal sessions: several shells per repository tab, kept alive (xterm + PTY) while the
// panel is hidden or another tab is active. The panel only re-parents the active session's
// element; closing a repository tab or a session kills its shell.
import { createEffect, createRoot, createSignal } from 'solid-js';
import { Terminal } from 'xterm';
import type { ITheme } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { appSettings } from './appStore';
import { motionState } from '../utils/motion';
import { notifyRepoChanged, openRepos } from './repoStore';
import { errorMessage, toastError } from '../utils/errorHandler';
import { droppedPathsText, nextSessionTitle, type ShellKind } from '../utils/terminalText';
import { emptyLine, feedLine, type TypedLine } from '../utils/gitComplete';
import { closeAllPlan, cycleId, moveId, nthId, reorderIds } from '../utils/terminalTabs';

export interface TermSessionInfo {
  id: string;
  repoId: string;
  /** Working directory requested (a worktree); null = the repository. */
  cwd: string | null;
  title: string;
  /** Agent id when the session runs a coding agent. */
  agent: string | null;
  /** Exit code once the shell ended (the tab stays until closed). */
  exitCode: number | null;
  /** The shell is starting (id reserved, not yet spawned). */
  starting: boolean;
}

interface Runtime {
  term: Terminal;
  fit: FitAddon;
  host: HTMLDivElement;
  opened: boolean;
  shellKind: ShellKind;
  alive: boolean;
  unlisten: UnlistenFn[];
  refreshTimer?: ReturnType<typeof setTimeout>;
  typedSinceRefresh: boolean;
  inputErrorShown: boolean;
  disposed: boolean;
  /** Extra input handlers; returning true swallows the data. */
  inputHooks: Array<(data: string) => boolean>;
  /** The line being typed at the prompt, as far as it can be followed. */
  line: TypedLine;
  /** Called after input reached the shell (autocomplete). */
  afterInput: Array<() => void>;
}

export type PanelMode = 'normal' | 'minimized' | 'maximized';
export type SessionRuntime = Runtime;

const createdHooks: Array<(id: string, rt: Runtime) => void> = [];

/** Runs `cb` for every new session (extensions such as autocomplete). */
export function onSessionCreated(cb: (id: string, rt: Runtime) => void): void {
  createdHooks.push(cb);
}

const [sessions, setSessions] = createSignal<TermSessionInfo[]>([]);
const [activeByRepo, setActiveByRepo] = createSignal<Record<string, string>>({});
export const [terminalPanelMode, setTerminalPanelMode] = createSignal<PanelMode>('normal');
const runtimes = new Map<string, Runtime>();

const REFRESH_DEBOUNCE_MS = 800;
const INPUT_ERROR_COOLDOWN_MS = 3000;

export const terminalSessions = sessions;

export function sessionsOf(repoId: string | null): TermSessionInfo[] {
  return repoId ? sessions().filter(s => s.repoId === repoId) : [];
}

export function activeSessionOf(repoId: string | null): TermSessionInfo | null {
  if (!repoId) return null;
  const list = sessionsOf(repoId);
  const id = activeByRepo()[repoId];
  return list.find(s => s.id === id) ?? list[0] ?? null;
}

export function setActiveSession(repoId: string, id: string): void {
  setActiveByRepo(m => ({ ...m, [repoId]: id }));
}

export function runtimeOf(id: string): Runtime | undefined {
  return runtimes.get(id);
}

function patch(id: string, p: Partial<TermSessionInfo>): void {
  setSessions(list => list.map(s => (s.id === id ? { ...s, ...p } : s)));
}

// ── Theme and options ────────────────────────────────────────────────────────

/** Resolves any CSS color (oklch, var(), named...) to #rrggbb so xterm can parse it. */
function cssColor(value: string, fallback: string): string {
  const v = value.trim();
  if (!v) return fallback;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    if (!ctx) return fallback;
    ctx.fillStyle = fallback;
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return '#' + [r, g, b].map(n => n.toString(16).padStart(2, '0')).join('');
  } catch {
    return fallback;
  }
}

function themeFromTokens(): ITheme {
  const cs = getComputedStyle(document.documentElement);
  const tok = (name: string, fallback: string) => cssColor(cs.getPropertyValue(name), fallback);
  const light = document.documentElement.dataset.theme === 'light';
  const bg = tok('--bg', light ? '#f5f3ef' : '#1a1714');
  const fg = tok('--fg', light ? '#1a1714' : '#f0eee9');
  return {
    background: bg,
    foreground: fg,
    cursor: fg,
    cursorAccent: bg,
    selectionBackground: light ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.18)',
    black: light ? '#1a1714' : tok('--bg-2', '#231f1a'),
    brightBlack: tok('--fg-4', '#6b6560'),
    red: tok('--removed', '#e5534b'),
    green: tok('--added', '#57ab5a'),
    yellow: tok('--fix', '#c69026'),
    blue: tok('--accent-2', '#539bf5'),
    white: light ? tok('--fg-3', '#6b6560') : tok('--fg-2', '#d0ccc4'),
    brightWhite: fg,
    // Light backgrounds need darker ANSI hues than the UI tokens give, or yellow and red wash out.
    ...(light ? {
      red: '#b4281f', green: '#1f6b2e', yellow: '#7a5a00', blue: '#1d5fb8', magenta: '#8a2f9e', cyan: '#0b6b73',
      brightRed: '#c9362b', brightGreen: '#2b7a3d', brightYellow: '#8a6a00', brightBlue: '#2b6fd0', brightMagenta: '#9b3fb0', brightCyan: '#157a83',
    } : {}),
  };
}

function fontFamily(): string {
  const custom = appSettings().terminal_font_family.trim();
  const base = "'Geist Mono', ui-monospace, monospace";
  return custom ? `${/[\s,]/.test(custom) && !/['",]/.test(custom) ? `'${custom}'` : custom}, ${base}` : base;
}

function termOptions() {
  const s = appSettings();
  return {
    fontFamily: fontFamily(),
    fontSize: s.terminal_font_size,
    lineHeight: s.terminal_line_height,
    cursorStyle: s.terminal_cursor_style,
    scrollback: s.terminal_scrollback,
    // xterm draws its cursor itself, out of reach of the CSS motion rule; the signal keeps live sessions in step when Motion changes.
    cursorBlink: motionState() !== 'reduce',
  };
}

/** Re-measures the session's terminal and tells the PTY its new size. */
export function fitSession(id: string): void {
  const rt = runtimes.get(id);
  if (!rt || !rt.opened || rt.disposed || !rt.host.isConnected) return;
  try { rt.fit.fit(); } catch { return; }
  if (rt.alive) invoke('cmd_terminal_resize', { sessionId: id, rows: rt.term.rows, cols: rt.term.cols }).catch(() => {});
}

// Settings and theme apply to every session, visible or not.
if (typeof window !== 'undefined') {
  createRoot(() => {
    createEffect(() => {
      const opts = termOptions();
      for (const [id, rt] of runtimes) {
        Object.assign(rt.term.options, opts);
        fitSession(id);
      }
    });
    // A closed repository tab takes its shells with it.
    createEffect(() => {
      const open = new Set(openRepos().map(r => r.id));
      for (const s of sessions()) if (!open.has(s.repoId)) void closeSession(s.id);
    });
  });
  new MutationObserver(() => {
    const theme = themeFromTokens();
    for (const rt of runtimes.values()) rt.term.options.theme = theme;
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette'] });
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

export interface NewSessionOptions {
  cwd?: string | null;
  title?: string;
  agent?: string | null;
  /** Typed into the shell once it starts (agent sessions); built by the backend. */
  startup?: unknown;
  activate?: boolean;
}

/** Starts a shell for `repoId` and returns its id, or null when it could not start. */
export async function createSession(repoId: string, opts: NewSessionOptions = {}): Promise<string | null> {
  const id = crypto.randomUUID();
  const title = opts.title ?? nextSessionTitle(sessionsOf(repoId).map(s => s.title));
  // xterm keeps its accessibility tree and live output region only in screen-reader mode.
  const term = new Terminal({ ...termOptions(), theme: themeFromTokens(), allowProposedApi: false, screenReaderMode: true });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const host = document.createElement('div');
  host.className = 'terminal-host';
  const rt: Runtime = {
    term, fit, host, opened: false, shellKind: 'posix', alive: false, unlisten: [],
    typedSinceRefresh: false, inputErrorShown: false, disposed: false, inputHooks: [],
    line: emptyLine(), afterInput: [],
  };
  runtimes.set(id, rt);
  setSessions(list => [...list, { id, repoId, cwd: opts.cwd ?? null, title, agent: opts.agent ?? null, exitCode: null, starting: true }]);
  if (opts.activate !== false) setActiveSession(repoId, id);

  createdHooks.forEach(cb => cb(id, rt));
  term.onData(data => {
    if (rt.inputHooks.some(h => h(data))) return;
    sendInput(id, data);
  });

  // Subscribe BEFORE the PTY starts (under the id we propose) so the first prompt isn't lost.
  try {
    rt.unlisten.push(await listen<string>(`terminal-data-${id}`, (e) => {
      term.write(e.payload);
      // After the user ran a command, refresh repo views once output settles.
      if (rt.typedSinceRefresh) {
        clearTimeout(rt.refreshTimer);
        rt.refreshTimer = setTimeout(() => { rt.typedSinceRefresh = false; notifyRepoChanged(); }, REFRESH_DEBOUNCE_MS);
      }
    }));
    rt.unlisten.push(await listen<number>(`terminal-exit-${id}`, (e) => {
      const code = typeof e.payload === 'number' ? e.payload : 1;
      term.writeln(`\r\n\x1b[2m[process exited with code ${code}]\x1b[0m`);
      rt.alive = false;
      patch(id, { exitCode: code });
    }));
  } catch {
    // Event API unavailable (not running inside Tauri): the terminal stays output-less.
  }
  if (rt.disposed) return null;

  try {
    const started = await invoke<{ id: string; shell_kind: ShellKind }>('cmd_create_terminal', {
      repoId, sessionId: id, cwd: opts.cwd ?? null, startup: opts.startup ?? null,
    });
    rt.shellKind = started.shell_kind;
  } catch (e) {
    if (!rt.disposed) {
      term.writeln(`\x1b[31mFailed to start terminal: ${errorMessage(e)}\x1b[0m`);
      patch(id, { starting: false, exitCode: -1 });
    }
    return rt.disposed ? null : id;
  }
  if (rt.disposed) {
    invoke('cmd_close_terminal', { sessionId: id }).catch(() => {});
    return null;
  }
  rt.alive = true;
  patch(id, { starting: false });
  fitSession(id);
  return id;
}

export function sendInput(id: string, data: string): void {
  const rt = runtimes.get(id);
  if (!rt || !rt.alive) return;
  if (data.includes('\r')) rt.typedSinceRefresh = true;
  rt.line = feedLine(rt.line, data);
  rt.afterInput.forEach(cb => cb());
  invoke('cmd_terminal_input', { sessionId: id, input: data }).catch((e) => {
    // e.g. "Terminal is not accepting input" when the shell stops reading: say so once.
    if (rt.inputErrorShown || rt.disposed) return;
    rt.inputErrorShown = true;
    rt.term.writeln(`\r\n\x1b[31m${errorMessage(e, 'Terminal input failed')}\x1b[0m`);
    setTimeout(() => { rt.inputErrorShown = false; }, INPUT_ERROR_COOLDOWN_MS);
  });
}

/** Ends the shell but keeps the tab (its output stays readable). */
export async function killSession(id: string): Promise<void> {
  const rt = runtimes.get(id);
  if (!rt) return;
  rt.alive = false;
  await invoke('cmd_close_terminal', { sessionId: id }).catch(() => {});
  if (sessions().find(s => s.id === id)?.exitCode == null) {
    rt.term.writeln('\r\n\x1b[2m[process killed]\x1b[0m');
    patch(id, { exitCode: -1 });
  }
}

/** Kills the shell and removes the tab. */
export async function closeSession(id: string): Promise<void> {
  const rt = runtimes.get(id);
  const info = sessions().find(s => s.id === id);
  setSessions(list => list.filter(s => s.id !== id));
  if (info && activeByRepo()[info.repoId] === id) {
    const next = sessionsOf(info.repoId)[0];
    setActiveByRepo(m => {
      const copy = { ...m };
      if (next) copy[info.repoId] = next.id; else delete copy[info.repoId];
      return copy;
    });
  }
  if (!rt) return;
  runtimes.delete(id);
  rt.disposed = true;
  clearTimeout(rt.refreshTimer);
  rt.unlisten.forEach(u => u());
  if (rt.alive) await invoke('cmd_close_terminal', { sessionId: id }).catch(() => {});
  rt.alive = false;
  rt.host.remove();
  rt.term.dispose();
}

/** Applies a new tab order of `repoId` (the sessions of other repositories keep their places). */
function applyOrder(repoId: string, order: string[]): void {
  setSessions(list => {
    const byId = new Map(list.map(s => [s.id, s]));
    const queue = order.map(id => byId.get(id)).filter((s): s is TermSessionInfo => !!s);
    return list.map(s => (s.repoId === repoId ? queue.shift() ?? s : s));
  });
}

const orderOf = (repoId: string) => sessionsOf(repoId).map(s => s.id);

/** Moves the tab `id` next to `targetId` (drag and drop). */
export function reorderSession(id: string, targetId: string, after: boolean): void {
  const info = sessions().find(s => s.id === id);
  if (info) applyOrder(info.repoId, reorderIds(orderOf(info.repoId), id, targetId, after));
}

/** Moves the tab `id` one place left or right (keyboard and menu alternative to dragging). */
export function moveSession(id: string, delta: -1 | 1): void {
  const info = sessions().find(s => s.id === id);
  if (info) applyOrder(info.repoId, moveId(orderOf(info.repoId), id, delta));
}

export function canMoveSession(id: string, delta: -1 | 1): boolean {
  const info = sessions().find(s => s.id === id);
  if (!info) return false;
  const order = orderOf(info.repoId);
  const j = order.indexOf(id) + delta;
  return j >= 0 && j < order.length;
}

/** Activates the next / previous tab of `repoId`, wrapping around. */
export function cycleSession(repoId: string, delta: -1 | 1): void {
  const next = cycleId(orderOf(repoId), activeSessionOf(repoId)?.id ?? null, delta);
  if (next) setActiveSession(repoId, next);
}

/** Activates tab `n` (1-based, 9 = last); false when there is none. */
export function gotoSession(repoId: string, n: number): boolean {
  const id = nthId(orderOf(repoId), n);
  if (id) setActiveSession(repoId, id);
  return !!id;
}

/** What "close all" would close in `repoId` right now, and whether it needs a confirmation. */
export function closeAllOf(repoId: string | null) {
  return closeAllPlan(sessionsOf(repoId));
}

/** Closes exactly the sessions `ids` (a session opened after the confirmation stays). */
export async function closeSessions(ids: readonly string[]): Promise<void> {
  await Promise.all(ids.map(id => closeSession(id)));
}

export function renameSession(id: string, title: string): void {
  const t = title.trim();
  if (t) patch(id, { title: t.slice(0, 60) });
}

export function clearSession(id: string): void {
  runtimes.get(id)?.term.clear();
}

/** Puts the session's terminal into `container` (opening xterm on first use). */
export function attachSession(id: string, container: HTMLElement): void {
  const rt = runtimes.get(id);
  if (!rt) return;
  if (rt.host.parentElement !== container) container.replaceChildren(rt.host);
  if (!rt.opened) {
    rt.term.open(rt.host);
    rt.opened = true;
  }
  fitSession(id);
}

export function focusSession(id: string): void {
  runtimes.get(id)?.term.focus();
}

/** Types quoted paths at the prompt of the session. */
export function insertPaths(id: string, paths: readonly string[]): void {
  const rt = runtimes.get(id);
  if (!rt) return;
  const text = droppedPathsText(paths, rt.shellKind);
  if (!text) return;
  // Through xterm so bracketed paste applies and the shell does not run anything on its own.
  rt.term.paste(text);
  rt.term.focus();
}

export async function copySelection(id: string): Promise<void> {
  const text = runtimes.get(id)?.term.getSelection() ?? '';
  if (!text) return;
  await navigator.clipboard.writeText(text).catch(e => toastError(e, 'Copy failed'));
}

export async function pasteClipboard(id: string): Promise<void> {
  const rt = runtimes.get(id);
  if (!rt) return;
  try {
    const text = await navigator.clipboard.readText();
    if (text) rt.term.paste(text);
    rt.term.focus();
  } catch (e) {
    toastError(e, 'Paste failed');
  }
}

export function selectAll(id: string): void {
  runtimes.get(id)?.term.selectAll();
}

/** The active session of `repoId`, created when the repository has none yet. */
export async function ensureSession(repoId: string): Promise<string | null> {
  const existing = activeSessionOf(repoId);
  if (existing) return existing.id;
  return createSession(repoId);
}

/** OS drop position (physical pixels) is over the terminal panel. */
export function isOverTerminal(position: { x: number; y: number } | undefined): boolean {
  if (!position) return false;
  const ratio = window.devicePixelRatio || 1;
  const el = document.elementFromPoint(position.x / ratio, position.y / ratio);
  return !!el?.closest('.terminal-panel');
}
