import { onMount, onCleanup } from 'solid-js';
import { Terminal } from 'xterm';
import type { ITheme } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import 'xterm/css/xterm.css';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { setTerminalOpen } from '../stores/appStore';
import { notifyRepoChanged } from '../stores/repoStore';
import { errorMessage } from '../utils/errorHandler';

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
    cursor: tok('--accent', fg),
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
  };
}

/** Terminal output that may mean the repo changed (prompt redraw after a git command). */
const REFRESH_DEBOUNCE_MS = 800;
const INPUT_ERROR_COOLDOWN_MS = 3000;

export function IntegratedTerminal(props: { repoId: string | null }) {
  let containerRef!: HTMLDivElement;
  let disposed = false;
  let sessionId: string | null = null;
  let unlistenData: UnlistenFn | null = null;
  let unlistenExit: UnlistenFn | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let typedSinceRefresh = false;
  let inputErrorShown = false;

  const term = new Terminal({
    theme: themeFromTokens(),
    fontFamily: "'Geist Mono', ui-monospace, monospace",
    fontSize: 12.5,
    lineHeight: 1.35,
    cursorBlink: true,
    scrollback: 5000,
    allowProposedApi: false,
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);

  const syncSize = () => {
    if (disposed) return;
    try { fitAddon.fit(); } catch { return; }
    if (sessionId) {
      invoke('cmd_terminal_resize', { sessionId, rows: term.rows, cols: term.cols }).catch(() => {});
    }
  };

  const resizeObserver = new ResizeObserver(() => syncSize());
  const themeObserver = new MutationObserver(() => { term.options.theme = themeFromTokens(); });

  // Registered synchronously so the PTY is closed even if the panel unmounts mid-setup.
  onCleanup(() => {
    disposed = true;
    clearTimeout(refreshTimer);
    resizeObserver.disconnect();
    themeObserver.disconnect();
    unlistenData?.();
    unlistenExit?.();
    if (sessionId) invoke('cmd_close_terminal', { sessionId }).catch(() => {});
    term.dispose();
  });

  term.onData(data => {
    if (!sessionId) return;
    if (data.includes('\r')) typedSinceRefresh = true;
    invoke('cmd_terminal_input', { sessionId, input: data }).catch((e) => {
      // e.g. "Terminal is not accepting input" when the shell stops reading: say so once.
      if (inputErrorShown || disposed) return;
      inputErrorShown = true;
      term.writeln(`\r\n\x1b[31m${errorMessage(e, 'Terminal input failed')}\x1b[0m`);
      setTimeout(() => { inputErrorShown = false; }, INPUT_ERROR_COOLDOWN_MS);
    });
  });

  onMount(async () => {
    term.open(containerRef);
    resizeObserver.observe(containerRef);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    try { fitAddon.fit(); } catch {}

    if (!props.repoId) {
      term.writeln('\x1b[33mNo repository open — open one to start a shell in it.\x1b[0m');
      return;
    }

    // Subscribe BEFORE the PTY starts (under the session id we propose, which the backend
    // honours) so the first prompt isn't lost.
    const proposed = crypto.randomUUID();
    // A listener registered after unmount would never be removed: drop it right away.
    const keep = (unlisten: UnlistenFn): UnlistenFn | null => {
      if (disposed) { unlisten(); return null; }
      return unlisten;
    };
    try {
      unlistenData = keep(await listen<string>(`terminal-data-${proposed}`, (e) => {
        term.write(e.payload);
        // After the user ran a command, refresh repo views once output settles.
        if (typedSinceRefresh) {
          clearTimeout(refreshTimer);
          refreshTimer = setTimeout(() => { typedSinceRefresh = false; notifyRepoChanged(); }, REFRESH_DEBOUNCE_MS);
        }
      }));
      if (disposed) return;
      unlistenExit = keep(await listen<number>(`terminal-exit-${proposed}`, (e) => {
        const code = typeof e.payload === 'number' ? ` with code ${e.payload}` : '';
        term.writeln(`\r\n\x1b[2m[process exited${code}]\x1b[0m`);
        sessionId = null;
      }));
    } catch {
      // Event API unavailable (not running inside Tauri): the terminal stays output-less.
    }
    if (disposed) return;

    let id: string;
    try {
      id = await invoke<string>('cmd_create_terminal', { repoId: props.repoId, sessionId: proposed });
    } catch (e) {
      if (!disposed) term.writeln(`\x1b[31mFailed to start terminal: ${errorMessage(e)}\x1b[0m`);
      return;
    }
    if (disposed) {
      invoke('cmd_close_terminal', { sessionId: id }).catch(() => {});
      return;
    }
    sessionId = id;
    syncSize();
    term.focus();
  });

  return (
    <div class="terminal-panel">
      <div class="terminal-tab-strip">
        <span class="terminal-tab active">
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="var(--accent)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <rect x="2" y="3" width="12" height="10" rx="1"/><path d="m5 7 2 1.5L5 10M9 10.5h2.5"/>
          </svg>
          Terminal
        </span>
        <span style="flex:1" />
        <button class="terminal-new-tab" title="Close terminal" aria-label="Close terminal" onClick={() => setTerminalOpen(false)}>
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
            <path d="M3 6l5 5 5-5"/>
          </svg>
        </button>
      </div>
      <div class="terminal-body" ref={el => containerRef = el} />
    </div>
  );
}
