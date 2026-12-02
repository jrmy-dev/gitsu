// Git command autocomplete for terminal sessions: follows the typed line of each session
// and shows a popup of completions while it reads `git …`. Off in full-screen programs
// (alternate screen) and when the setting is off.
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { appSettings } from './appStore';
import { repoVersion } from './repoStore';
import { onSessionCreated, runtimeOf, sendInput, terminalSessions, type SessionRuntime } from './terminalStore';
import { bindingsOf } from '../actions/registry';
import { bypassesTerminal } from '../utils/terminalKeys';
import { acceptText, completeGitLine, type Candidate, type Completion, type CompletionContext } from '../utils/gitComplete';

export interface CompletionPopup extends Completion {
  sessionId: string;
  selected: number;
  /** Cursor position inside the terminal element, px. */
  x: number;
  y: number;
}

const [popup, setPopup] = createSignal<CompletionPopup | null>(null);
export const completionPopup = popup;

const UPDATE_DELAY_MS = 60;

interface CachedContext { version: number; ctx: CompletionContext | null; loading: boolean }
const contexts = new Map<string, CachedContext>();

async function loadContext(repoId: string, version: number): Promise<void> {
  const entry: CachedContext = { version, ctx: contexts.get(repoId)?.ctx ?? null, loading: true };
  contexts.set(repoId, entry);
  try {
    const [branches, tags, remotes, status] = await Promise.all([
      invoke<{ name: string }[]>('cmd_list_branches', { repoId }),
      invoke<{ name: string }[]>('cmd_list_tags', { repoId }),
      invoke<[string, string][]>('cmd_list_remotes', { repoId }),
      invoke<{ staged: { path: string }[]; unstaged: { path: string }[]; untracked: string[]; conflicted?: string[] }>('cmd_get_status', { repoId }),
    ]);
    const files = [...new Set([
      ...status.unstaged.map(f => f.path), ...status.untracked, ...(status.conflicted ?? []), ...status.staged.map(f => f.path),
    ])];
    entry.ctx = { branches: branches.map(b => b.name), tags: tags.map(t => t.name), remotes: remotes.map(r => r[0]), files };
  } catch {
    // Completion is a convenience: without data it only offers subcommands and flags.
  } finally {
    entry.loading = false;
  }
}

function contextFor(repoId: string, onReady: () => void): CompletionContext {
  const version = repoVersion();
  const cached = contexts.get(repoId);
  if (!cached || (cached.version !== version && !cached.loading)) {
    void loadContext(repoId, version).then(onReady);
  }
  return cached?.ctx ?? { branches: [], tags: [], remotes: [], files: [] };
}

function cursorPoint(rt: SessionRuntime): { x: number; y: number } {
  const screen = rt.host.querySelector('.xterm-screen') as HTMLElement | null;
  const buf = rt.term.buffer.active;
  if (!screen) return { x: 0, y: 0 };
  const cellW = screen.clientWidth / rt.term.cols;
  const cellH = screen.clientHeight / rt.term.rows;
  return { x: buf.cursorX * cellW, y: (buf.cursorY + 1) * cellH };
}

const dismissed = new Map<string, string>();

function update(id: string): void {
  const rt = runtimeOf(id);
  const session = terminalSessions().find(s => s.id === id);
  const current = popup();
  const close = () => { if (current?.sessionId === id) setPopup(null); };
  if (!rt || !session || !appSettings().terminal_git_autocomplete) return close();
  if (!rt.line.known || rt.term.buffer.active.type === 'alternate' || dismissed.get(id) === rt.line.text) return close();
  const ctx = contextFor(session.repoId, () => update(id));
  const completion = completeGitLine(rt.line.text, ctx, rt.shellKind);
  if (!completion) return close();
  const keep = current?.sessionId === id ? Math.min(current.selected, completion.items.length - 1) : 0;
  setPopup({ ...completion, sessionId: id, selected: Math.max(0, keep), ...cursorPoint(rt) });
}

export function acceptCompletion(item?: Candidate): void {
  const p = popup();
  const rt = p ? runtimeOf(p.sessionId) : undefined;
  if (!p || !rt) return;
  const chosen = item ?? p.items[p.selected];
  setPopup(null);
  const text = chosen ? acceptText(p, chosen.value, rt.shellKind) : null;
  if (text) sendInput(p.sessionId, text);
}

export function dismissCompletion(): void {
  const p = popup();
  if (!p) return;
  const rt = runtimeOf(p.sessionId);
  if (rt) dismissed.set(p.sessionId, rt.line.text);
  setPopup(null);
}

function moveSelection(delta: number): void {
  const p = popup();
  if (!p) return;
  setPopup({ ...p, selected: (p.selected + delta + p.items.length) % p.items.length });
}

const TAB_KEY_ACTIONS = ['terminal.next', 'terminal.prev'];
const POPUP_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'Escape']);

onSessionCreated((id, rt) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // After the shell echoed the input, so the cursor position is current.
  rt.afterInput.push(() => {
    clearTimeout(timer);
    timer = setTimeout(() => update(id), UPDATE_DELAY_MS);
  });
  rt.term.attachCustomKeyEventHandler((ev) => {
    // xterm would scroll on Shift+PageUp/Down and stop the event: hand the tab keys to the app.
    if (bypassesTerminal(ev, TAB_KEY_ACTIONS.flatMap(id => bindingsOf(id)))) return false;
    const p = popup();
    if (!p || p.sessionId !== id || !POPUP_KEYS.has(ev.key) || ev.ctrlKey || ev.altKey || ev.metaKey) return true;
    if (ev.type === 'keydown') {
      ev.preventDefault();
      if (ev.key === 'Tab') acceptCompletion();
      else if (ev.key === 'Escape') dismissCompletion();
      else moveSelection(ev.key === 'ArrowDown' ? 1 : -1);
    }
    return false;
  });
});
