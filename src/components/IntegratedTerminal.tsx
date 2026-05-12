import { createSignal, onMount, onCleanup, createEffect, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import 'xterm/css/xterm.css';

interface IntegratedTerminalProps {
  repoId: string;
  isVisible: boolean;
}

export function IntegratedTerminal(props: IntegratedTerminalProps) {
  let termRef: HTMLDivElement | undefined;
  let terminal: Terminal | undefined;
  let fitAddon: FitAddon | undefined;
  const [sessionId, setSessionId] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  onMount(async () => {
    if (!termRef) return;

    terminal = new Terminal({
      cursorBlink: true,
      fontFamily: 'Geist Mono, Consolas, monospace',
      fontSize: 13,
      theme: {
        background: '#0a0a0f',
        foreground: '#e2e8f0',
        cursor: '#60a5fa',
        selectionBackground: '#1e3a5f',
        black: '#1e1e2e',
        red: '#f38ba8',
        green: '#a6e3a1',
        yellow: '#f9e2af',
        blue: '#89b4fa',
        magenta: '#cba6f7',
        cyan: '#89dceb',
        white: '#cdd6f4',
      },
    });

    fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(termRef);
    fitAddon.fit();

    try {
      const id = await invoke<string>('cmd_create_terminal', { repoId: props.repoId });
      setSessionId(id);

      // Listen for terminal output events
      const unlisten = await listen<string>(`terminal-data-${id}`, (event) => {
        terminal?.write(event.payload);
      });

      // Send keyboard input to backend
      terminal.onData(async (data) => {
        const sid = sessionId();
        if (!sid) return;
        try {
          await invoke('cmd_terminal_input', { sessionId: sid, input: data });
        } catch (e) {
          console.error('Terminal input error:', e);
        }
      });

      // Handle resize
      const ro = new ResizeObserver(() => {
        if (!fitAddon || !props.isVisible) return;
        try {
          fitAddon.fit();
          const sid = sessionId();
          if (sid) {
            invoke('cmd_terminal_resize', {
              sessionId: sid,
              rows: terminal!.rows,
              cols: terminal!.cols,
            }).catch(() => {});
          }
        } catch {}
      });
      if (termRef) ro.observe(termRef);

      onCleanup(async () => {
        unlisten();
        ro.disconnect();
        const sid = sessionId();
        if (sid) {
          await invoke('cmd_close_terminal', { sessionId: sid }).catch(() => {});
        }
        terminal?.dispose();
      });
    } catch (e) {
      setError(String(e));
      terminal?.write(`\r\n\x1b[31mFailed to start terminal: ${e}\x1b[0m\r\n`);
    }
  });

  // Fit when visibility changes
  createEffect(() => {
    if (props.isVisible && fitAddon && terminal) {
      setTimeout(() => {
        try { fitAddon!.fit(); } catch {}
      }, 50);
    }
  });

  return (
    <div style={{ display: 'flex', 'flex-direction': 'column', width: '100%', height: '100%', background: '#0a0a0f' }}>
      {/* Terminal header */}
      <div style={{ display: 'flex', 'align-items': 'center', padding: '4px 12px', background: '#111827', 'border-bottom': '1px solid #1f2937' }}>
        <span style={{ 'font-size': '11px', color: '#6b7280', 'font-family': 'var(--font-mono)' }}>
          TERMINAL
        </span>
        <Show when={sessionId()}>
          <span style={{ 'font-size': '10px', color: '#374151', 'margin-left': '8px', 'font-family': 'var(--font-mono)' }}>
            {sessionId()!.slice(0, 8)}
          </span>
        </Show>
      </div>
      <div ref={termRef} style={{ flex: 1, overflow: 'hidden' }} />
    </div>
  );
}
