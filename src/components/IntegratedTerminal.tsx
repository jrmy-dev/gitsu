// Terminal panel: the session tabs of the active repository tab, the active session's
// xterm, and the panel controls (minimize / maximize / kill / clear / external terminal).
import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import 'xterm/css/xterm.css';
import '../styles/terminal.css';
import { invoke } from '@tauri-apps/api/core';
import { appSettings, setTerminalOpen } from '../stores/appStore';
import { registerDropTarget } from '../dnd';
import { fitMenu } from '../utils/menuPlacement';
import { focusFirstMenuItem, handleMenuKey, isContextMenuKey, menuPointFor, nextIndex } from '../utils/a11y';
import { toastError } from '../utils/errorHandler';
import { confirm } from './ConfirmDialog';
import {
  activeSessionOf, attachSession, clearSession, closeSession, copySelection, createSession,
  ensureSession, fitSession, focusSession, insertPaths, killSession, pasteClipboard, renameSession,
  canMoveSession, moveSession, reorderSession, runtimeOf, selectAll, sessionsOf, setActiveSession, setTerminalPanelMode, terminalPanelMode,
  type TermSessionInfo,
} from '../stores/terminalStore';
import { closeAllTerminals } from '../actions/terminalActions';
import { Icon } from '../icons';
import { acceptCompletion, completionPopup, dismissCompletion, type CompletionPopup } from '../stores/terminalComplete';

interface MenuState { x: number; y: number; id: string }
/** `above`: the tab's top edge, where the menu flips to when there is no room under the tab. */
interface TabMenuState { x: number; y: number; above?: number; id: string; repoId: string }
interface DragState { id: string; overId: string | null; after: boolean }

const Svg = (p: { d: string; size?: number }) => (
  <svg width={p.size ?? 12} height={p.size ?? 12} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d={p.d} />
  </svg>
);

export function IntegratedTerminal(props: { repoId: string | null }) {
  let bodyRef!: HTMLDivElement;

  // Near the panel bottom the list opens above the prompt line, as an editor's completion does.
  const completionTop = (p: CompletionPopup): number => {
    const rt = runtimeOf(p.sessionId);
    const screen = rt?.host.querySelector<HTMLElement>('.xterm-screen');
    const lineHeight = rt && screen ? screen.clientHeight / rt.term.rows : 0;
    // The list's height: 26px rows plus the hint line, capped by its max-height (terminal.css).
    const h = Math.min(260, p.items.length * 26 + 34);
    const below = bodyRef.offsetTop + 4 + p.y;
    return below + h > bodyRef.offsetTop + bodyRef.clientHeight ? bodyRef.offsetTop + p.y - lineHeight - h - 4 : below;
  };
  const [menu, setMenu] = createSignal<MenuState | null>(null);
  const [tabMenu, setTabMenu] = createSignal<TabMenuState | null>(null);
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [drag, setDrag] = createSignal<DragState | null>(null);
  const list = () => sessionsOf(props.repoId);
  const active = () => activeSessionOf(props.repoId);
  const mode = terminalPanelMode;

  // The repository's default session starts when the panel shows a repository without one.
  createEffect(on(() => props.repoId, (repoId) => {
    if (repoId && sessionsOf(repoId).length === 0) void ensureSession(repoId);
  }));

  createEffect(() => {
    const s = active();
    if (!s || mode() === 'minimized') { if (!s) bodyRef.replaceChildren(); return; }
    attachSession(s.id, bodyRef);
    queueMicrotask(() => focusSession(s.id));
  });

  onMount(() => {
    const resize = new ResizeObserver(() => { const s = active(); if (s) fitSession(s.id); });
    resize.observe(bodyRef);
    const unregister = registerDropTarget(bodyRef, { kind: 'terminal', id: 'terminal-body' }, ['file'], (info) => {
      const s = active();
      if (s) insertPaths(s.id, [info.sourceId]);
    });
    onCleanup(() => { resize.disconnect(); unregister(); });
  });

  createEffect(() => {
    if (!menu() && !tabMenu()) return;
    const close = () => { setMenu(null); setTabMenu(null); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    onCleanup(() => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
    });
  });

  const newSession = () => { if (props.repoId) void createSession(props.repoId); };
  const select = (s: TermSessionInfo) => {
    setActiveSession(s.repoId, s.id);
    if (mode() === 'minimized') setTerminalPanelMode('normal');
  };
  const toggleMode = (m: 'minimized' | 'maximized') => setTerminalPanelMode(mode() === m ? 'normal' : m);
  const openExternal = () => {
    if (!props.repoId) return;
    invoke('cmd_open_external_terminal', { repoId: props.repoId, cwd: active()?.cwd ?? null })
      .catch(e => toastError(e, 'Could not open an external terminal'));
  };
  // Pointer-based drag: the webview's native file drop would swallow HTML5 drag events.
  let suppressClick = false;
  const startTabDrag = (e: PointerEvent, s: TermSessionInfo) => {
    if (e.button !== 0 || renaming() || (e.target as HTMLElement).closest('.terminal-tab-close, input')) return;
    const startX = e.clientX;
    let moving = false;
    let state: DragState = { id: s.id, overId: null, after: false };
    const move = (ev: PointerEvent) => {
      if (!moving && Math.abs(ev.clientX - startX) < 5) return;
      moving = true;
      const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-session-id]');
      const overId = over && over.dataset.sessionId !== s.id ? over.dataset.sessionId ?? null : null;
      const rect = over?.getBoundingClientRect();
      state = { id: s.id, overId, after: !!rect && ev.clientX > rect.left + rect.width / 2 };
      setDrag(state);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (moving) {
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 0);
        if (state.overId) reorderSession(s.id, state.overId, state.after);
      }
      setDrag(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  const withActive = (fn: (id: string) => void) => () => { const s = active(); if (s) fn(s.id); };

  return (
    <div
      class="terminal-panel"
      classList={{
        minimized: mode() === 'minimized',
        maximized: mode() === 'maximized',
        'dim-unfocused': appSettings().terminal_dim_unfocused,
      }}
    >
      <div class="terminal-tab-strip" role="tablist" aria-label="Terminal sessions" onDblClick={(e) => { if (e.target === e.currentTarget) toggleMode('maximized'); }}>
        <For each={list()}>
          {(s) => (
            <span
              class="terminal-tab"
              data-session-id={s.id}
              classList={{
                active: active()?.id === s.id, exited: s.exitCode != null,
                dragging: drag()?.id === s.id && drag()?.overId != null,
                'drop-before': drag()?.overId === s.id && !drag()?.after,
                'drop-after': drag()?.overId === s.id && !!drag()?.after,
              }}
              role="tab"
              id={`terminal-tab-${s.id}`}
              aria-controls="terminal-panel"
              tabIndex={active()?.id === s.id ? 0 : -1}
              aria-selected={active()?.id === s.id}
              title={s.cwd ? `${s.title} · ${s.cwd}` : s.title}
              onPointerDown={(e) => startTabDrag(e, s)}
              onClick={() => { if (!suppressClick) select(s); }}
              // Anchored under the tab it acts on, not at the pointer, where it covered the tab strip.
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu(null);
                const r = e.currentTarget.getBoundingClientRect();
                setTabMenu({ x: e.clientX, y: r.bottom + 4, above: r.top, id: s.id, repoId: s.repoId });
              }}
              onDblClick={() => setRenaming(s.id)}
              onAuxClick={(e) => { if (e.button === 1) void closeSession(s.id); }}
              onKeyDown={(e) => {
                if (renaming() === s.id) return;
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(s); }
                else if (e.key === 'F2') { e.preventDefault(); setRenaming(s.id); }
                // The close button is out of the tab order (no control nested in a tab): Delete closes instead.
                else if (e.key === 'Delete') { e.preventDefault(); void closeSession(s.id); }
                else if (isContextMenuKey(e)) {
                  e.preventDefault();
                  setMenu(null);
                  setTabMenu({ x: menuPointFor(e.currentTarget).x, y: e.currentTarget.getBoundingClientRect().bottom + 4, above: e.currentTarget.getBoundingClientRect().top, id: s.id, repoId: s.repoId });
                }
                else if (e.altKey && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                  e.preventDefault();
                  moveSession(s.id, e.key === 'ArrowLeft' ? -1 : 1);
                }
                else if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
                  const tabs = list();
                  const key = e.key === 'ArrowLeft' ? 'ArrowUp' : e.key === 'ArrowRight' ? 'ArrowDown' : e.key;
                  const i = nextIndex(tabs.findIndex(t => t.id === s.id), tabs.length, key);
                  if (i < 0) return;
                  e.preventDefault();
                  select(tabs[i]!);
                  document.getElementById(`terminal-tab-${tabs[i]!.id}`)?.focus();
                }
              }}
            >
              <Show when={s.agent} fallback={<Svg d="M2.5 3.5h11v9h-11zM5 7l2 1.5L5 10M9 10.5h2.5" size={11} />}>
                <span class="terminal-tab-agent" aria-hidden="true">✦</span>
              </Show>
              <Show when={renaming() === s.id} fallback={<span class="terminal-tab-title">{s.title}</span>}>
                <input
                  class="terminal-tab-rename"
                  aria-label="Session name"
                  value={s.title}
                  ref={el => queueMicrotask(() => { el.focus(); el.select(); })}
                  onClick={e => e.stopPropagation()}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') { renameSession(s.id, e.currentTarget.value); setRenaming(null); }
                    else if (e.key === 'Escape') setRenaming(null);
                  }}
                  onBlur={(e) => { renameSession(s.id, e.currentTarget.value); setRenaming(null); }}
                />
              </Show>
              <button
                class="terminal-tab-close"
                title="Close session (Delete)"
                tabIndex={-1}
                aria-hidden="true"
                onClick={(e) => { e.stopPropagation(); void closeSession(s.id); }}
              >{Icon.cross(10)}</button>
            </span>
          )}
        </For>
        <button class="terminal-icon-btn" title="New session" aria-label="New terminal session" disabled={!props.repoId} onClick={newSession}>
          <Svg d="M8 3v10M3 8h10" />
        </button>
        <span style="flex:1" />
        <button class="terminal-icon-btn" title={list().length ? 'Close all terminals…' : 'No terminal to close'} aria-label="Close all terminals…" disabled={!props.repoId || list().length === 0} onClick={() => props.repoId && void closeAllTerminals(props.repoId)}>
          <Svg d="M3 3.5h7.5v7.5H3zM5.5 3.5V1.5H13v7.5h-2.5M5 6l3 3M8 6 5 9" />
        </button>
        <button class="terminal-icon-btn" title="Clear the screen" aria-label="Clear terminal" disabled={!active()} onClick={withActive(clearSession)}>
          <Svg d="M3 4.5h10M3 8h7M3 11.5h4" />
        </button>
        <button class="terminal-icon-btn" title="Stop the running process" aria-label="Kill terminal process" disabled={!active() || active()!.exitCode != null} onClick={withActive(id => void killSession(id))}>
          <Svg d="M4.5 4.5h7v7h-7z" />
        </button>
        <span class="terminal-sep" aria-hidden="true" />
        <button class="terminal-icon-btn" title="Open in external terminal" aria-label="Open in external terminal" disabled={!props.repoId} onClick={openExternal}>
          <Svg d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M11.5 9.5v4h-9v-9h4" />
        </button>
        <button class="terminal-icon-btn" title={mode() === 'minimized' ? 'Restore' : 'Minimize'} aria-label={mode() === 'minimized' ? 'Restore terminal' : 'Minimize terminal'} onClick={() => toggleMode('minimized')}>
          <Svg d={mode() === 'minimized' ? 'M3 10l5-5 5 5' : 'M3 6l5 5 5-5'} />
        </button>
        <button class="terminal-icon-btn" title={mode() === 'maximized' ? 'Restore' : 'Maximize'} aria-label={mode() === 'maximized' ? 'Restore terminal size' : 'Maximize terminal'} onClick={() => toggleMode('maximized')}>
          <Svg d={mode() === 'maximized' ? 'M5.5 2.5v3h-3M10.5 2.5v3h3M5.5 13.5v-3h-3M10.5 13.5v-3h3' : 'M2.5 6V2.5H6M10 2.5h3.5V6M2.5 10v3.5H6M13.5 10v3.5H10'} />
        </button>
        <span class="terminal-sep" aria-hidden="true" />
        <button class="terminal-icon-btn" title="Hide terminal" aria-label="Hide terminal" onClick={() => setTerminalOpen(false)}>
          <Svg d="M4 4l8 8M12 4l-8 8" size={10} />
        </button>
      </div>
      <div
        class="terminal-body"
        id="terminal-panel"
        role="tabpanel"
        aria-labelledby={active() ? `terminal-tab-${active()!.id}` : undefined}
        ref={el => bodyRef = el}
        onContextMenu={(e) => {
          const s = active();
          if (!s) return;
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, id: s.id });
        }}
      />
      <Show when={props.repoId && list().length === 0}>
        <div class="terminal-empty">
          <button class="btn-secondary" onClick={newSession}>New terminal session</button>
        </div>
      </Show>
      <Show when={!props.repoId}>
        <div class="terminal-empty">Open a repository to start a shell in it.</div>
      </Show>
      <Show when={completionPopup()?.sessionId === active()?.id && mode() !== 'minimized' ? completionPopup() : null}>
        {(p) => (
          <div
            class="terminal-complete"
            role="listbox"
            aria-label="Git completions"
            style={{ left: `${4 + p().x}px`, top: `${completionTop(p())}px` }}
            onMouseDown={e => e.preventDefault()}
          >
            <For each={p().items}>
              {(item, i) => (
                <div
                  class="terminal-complete-item"
                  classList={{ selected: i() === p().selected }}
                  role="option"
                  aria-selected={i() === p().selected}
                  onClick={() => acceptCompletion(item)}
                >
                  <span class="terminal-complete-value">{item.value}</span>
                  <span class="terminal-complete-kind">{item.kind}</span>
                </div>
              )}
            </For>
            <div class="terminal-complete-hint"><kbd>Tab</kbd> accepts · <kbd>↑↓</kbd> choose · <button class="terminal-complete-close" onClick={dismissCompletion}>Esc</button> hides</div>
          </div>
        )}
      </Show>
      <Show when={tabMenu()} keyed>
        {(m) => <TerminalTabMenu state={m} onClose={() => setTabMenu(null)} onRename={() => setRenaming(m.id)} />}
      </Show>
      <Show when={menu()} keyed>
        {(m) => <TerminalMenu state={m} onClose={() => setMenu(null)} />}
      </Show>
    </div>
  );
}

function TerminalTabMenu(props: { state: TabMenuState; onClose: () => void; onRename: () => void }) {
  let menuEl!: HTMLDivElement;
  const id = props.state.id;
  const pick = (fn: () => void) => () => { props.onClose(); fn(); };
  onMount(() => {
    const h = menuEl.getBoundingClientRect().height;
    const { x, y, above } = props.state;
    fitMenu(menuEl, x, above !== undefined && y + h > window.innerHeight - 8 ? above - 4 - h : y);
    focusFirstMenuItem(menuEl);
  });
  return (
    <div
      ref={menuEl}
      role="menu"
      class="wt-menu"
      aria-label="Terminal tab"
      style={{ left: `${props.state.x}px`, top: `${props.state.y}px` }}
      onKeyDown={ev => { if (ev.key === 'Tab') { ev.preventDefault(); props.onClose(); } else handleMenuKey(ev, menuEl); }}
      onMouseDown={ev => ev.stopPropagation()}
      onContextMenu={ev => ev.preventDefault()}
    >
      <button role="menuitem" class="wt-menu-item" onClick={pick(props.onRename)}>Rename</button>
      {/* A move that cannot happen is left out, not shown disabled: its position already says why. */}
      <Show when={canMoveSession(id, -1)}><button role="menuitem" class="wt-menu-item" onClick={pick(() => moveSession(id, -1))}>Move left</button></Show>
      <Show when={canMoveSession(id, 1)}><button role="menuitem" class="wt-menu-item" onClick={pick(() => moveSession(id, 1))}>Move right</button></Show>
      <div class="wt-menu-sep" />
      <button role="menuitem" class="wt-menu-item" onClick={pick(() => void closeSession(id))}>Close</button>
      <button role="menuitem" class="wt-menu-item wt-danger" onClick={pick(() => void closeAllTerminals(props.state.repoId))}>Close all terminals…</button>
    </div>
  );
}

function TerminalMenu(props: { state: MenuState; onClose: () => void }) {
  let menuEl!: HTMLDivElement;
  const id = props.state.id;
  const pick = (fn: () => void) => () => { props.onClose(); fn(); };
  onMount(() => { fitMenu(menuEl, props.state.x, props.state.y); focusFirstMenuItem(menuEl); });
  return (
    <div
      ref={menuEl}
      role="menu"
      class="wt-menu"
      style={{ left: `${props.state.x}px`, top: `${props.state.y}px` }}
      onKeyDown={ev => { if (ev.key === 'Tab') { ev.preventDefault(); props.onClose(); } else handleMenuKey(ev, menuEl); }}
      onMouseDown={ev => ev.stopPropagation()}
      onContextMenu={ev => ev.preventDefault()}
    >
      <button role="menuitem" class="wt-menu-item" onClick={pick(() => void copySelection(id))}>Copy</button>
      <button role="menuitem" class="wt-menu-item" onClick={pick(() => void pasteClipboard(id))}>Paste</button>
      <button role="menuitem" class="wt-menu-item" onClick={pick(() => selectAll(id))}>Select all</button>
      <div class="wt-menu-sep" />
      <button role="menuitem" class="wt-menu-item" onClick={pick(() => clearSession(id))}>Clear</button>
      <button role="menuitem" class="wt-menu-item wt-danger" onClick={pick(() => void confirm({ title: 'Kill the process in this terminal?', message: 'Unsaved work in it is lost.', confirmLabel: 'Kill process', dangerConfirm: true }).then(ok => { if (ok) void killSession(id); }))}>Kill process…</button>
    </div>
  );
}
