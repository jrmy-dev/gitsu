import { onMount, onCleanup } from 'solid-js';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import 'xterm/css/xterm.css';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getActiveRepo } from '../stores/repoStore';
import { setTerminalOpen } from '../stores/appStore';

function isLightTheme() {
  return document.documentElement.getAttribute('data-theme') === 'light';
}

function makeTheme(light: boolean) {
  return light
    ? {
        background:  '#f5f3ef',
        foreground:  '#1a1714',
        cursor:      '#1a1714',
        selectionBackground: 'rgba(0,0,0,0.15)',
        black:       '#1a1714',
        brightBlack: '#6b6560',
      }
    : {
        background:  '#1a1714',
        foreground:  '#f0eee9',
        cursor:      '#f0eee9',
        selectionBackground: 'rgba(255,255,255,0.15)',
        black:       '#231f1a',
        brightBlack: '#5a5450',
      };
}

export function IntegratedTerminal() {
  let containerRef!: HTMLDivElement;
  let term: Terminal;
  let fitAddon: FitAddon;
  let unlisten: (() => void) | null = null;
  let sessionId: string | null = null;

  onMount(async () => {
    const light = isLightTheme();

    term = new Terminal({
      theme: makeTheme(light),
      fontFamily: "'Geist Mono', monospace",
      fontSize:   13,
      lineHeight: 1.5,
      cursorBlink: true,
    });

    fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(containerRef);
    fitAddon.fit();

    const repoId = getActiveRepo()?.id;
    if (!repoId) { term.writeln('\x1b[33mNo repository open.\x1b[0m'); return; }

    try {
      sessionId = await invoke<string>('cmd_create_terminal', { repoId });
    } catch (e) {
      term.writeln(`\x1b[31mFailed to start terminal: ${e}\x1b[0m`);
      return;
    }

    try {
      unlisten = await listen<string>(`terminal-data-${sessionId}`, (e) => {
        term.write(e.payload);
      });
    } catch {}

    term.onData(data => {
      if (sessionId) invoke('cmd_terminal_input', { sessionId, input: data }).catch(() => {});
    });
    term.onResize(({ cols, rows }) => {
      if (sessionId) invoke('cmd_terminal_resize', { sessionId, rows, cols }).catch(() => {});
    });

    const observer = new ResizeObserver(() => { try { fitAddon.fit(); } catch {} });
    observer.observe(containerRef);

    onCleanup(() => {
      observer.disconnect();
      unlisten?.();
      if (sessionId) invoke('cmd_close_terminal', { sessionId }).catch(() => {});
      term.dispose();
    });
  });

  return (
    <div class="terminal-panel">
      <div class="terminal-tab-strip">
        <button class="terminal-tab active">
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="var(--accent)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <rect x="2" y="3" width="12" height="10" rx="1"/><path d="m5 7 2 1.5L5 10M9 10.5h2.5"/>
          </svg>
          Terminal
        </button>
        <button class="terminal-new-tab">
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
            <path d="M8 3v10M3 8h10"/>
          </svg>
        </button>
        <span style="flex:1" />
        <button class="terminal-new-tab" onClick={() => setTerminalOpen(false)}>
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
            <path d="M3 6l5 5 5-5"/>
          </svg>
        </button>
      </div>
      <div class="terminal-body" ref={el => containerRef = el} />
    </div>
  );
}
