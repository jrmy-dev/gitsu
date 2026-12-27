import { For, onMount } from 'solid-js';
import { ModalFrame } from './ModalFrame';
import { closeModal, openModal } from '../../stores/appStore';
import { shortcutRows, type ShortcutRow } from '../../shortcuts';
import { CATEGORY_ORDER, type ActionCategory } from '../../actions/registry';
import { formatShortcut } from '../../keys';
import { quietFocus } from '../../utils/a11y';

/** Fixed keys handled by components, listed with the bindable ones. */
const FIXED: { category: ActionCategory; action: string; kbd: string }[] = [
  // Graph.tsx moves the selection with ↑ and ↓ only: ← and → do nothing there.
  { category: 'Graph', action: 'Move selection', kbd: '↑ / ↓, PgUp / PgDn, Home / End' },
  { category: 'Graph', action: 'Extend selection', kbd: `${formatShortcut('Shift+ArrowUp')} / ${formatShortcut('Shift+ArrowDown')}` },
  { category: 'Graph', action: 'Commit details', kbd: formatShortcut('Enter') },
  { category: 'Graph', action: 'Commit menu', kbd: formatShortcut('Shift+F10') },
  // Graph.tsx handles these while the graph has focus: they reorder history, so they must be listed.
  { category: 'Graph', action: 'Move commit up / down', kbd: `${formatShortcut('Alt+ArrowUp')} / ${formatShortcut('Alt+ArrowDown')}` },
  { category: 'Application', action: 'Close dialog / panel', kbd: formatShortcut('Escape') },
];

/** Numbered "go to tab N" rows fold into one row each ("Go to tab 1–8"): eight near-identical rows hide the rest. */
const NUMBERED = /^(tab|terminal)\.goto([1-8])$/;

export function collapseNumbered(rows: ShortcutRow[]): ShortcutRow[] {
  const out: ShortcutRow[] = [];
  const runs = new Map<string, ShortcutRow[]>();
  for (const r of rows) {
    const m = NUMBERED.exec(r.id);
    if (!m) { out.push(r); continue; }
    const run = runs.get(m[1]);
    if (run) { run.push(r); continue; }
    const fresh = [r];
    runs.set(m[1], fresh);
    out.push(r);
  }
  return out.map(r => {
    const m = NUMBERED.exec(r.id);
    const run = m ? runs.get(m[1])! : null;
    if (!run || run.length < 2) return r;
    const last = run[run.length - 1];
    const n = last.id.slice(-1);
    // "Ctrl+Shift+1–8" fits the key column; "Ctrl+Shift+1 … Ctrl+Shift+8" wrapped.
    const prefix = r.kbd.slice(0, -1);
    const kbd = r.kbd.endsWith('1') && last.kbd === `${prefix}${n}` ? `${r.kbd}–${n}` : `${r.kbd} … ${last.kbd}`;
    return { ...r, action: r.action.replace(/ 1$/, ` 1–${n}`), kbd };
  });
}

export function groupRows(rows: ShortcutRow[]): { category: ActionCategory; rows: { action: string; kbd: string }[] }[] {
  rows = collapseNumbered(rows);
  return CATEGORY_ORDER
    .map(category => ({
      category,
      rows: [...rows.filter(r => r.category === category), ...FIXED.filter(f => f.category === category)],
    }))
    .filter(g => g.rows.length > 0);
}

/** Ctrl/⌘+/ — every key binding by category. */
export function ShortcutOverlay() {
  const groups = () => groupRows(shortcutRows());
  let listEl!: HTMLDivElement;
  // The list takes focus to scroll with the keys, without a ring around the whole dialog; quietFocus gives the ring back at the first navigation key.
  // Tied to the focus event, not a microtask: the dialog moves focus in its own microtask, and racing it left the ring on.
  onMount(() => listEl.addEventListener('focus', () => quietFocus(listEl), { once: true }));
  return (
    <ModalFrame
      title="Keyboard shortcuts"
      width="760px"
      footer={
        <>
          <button class="btn-secondary" style="margin-right:auto" onClick={() => openModal('settings', 'shortcuts')}>Customize…</button>
          <button class="btn-secondary" onClick={() => closeModal()}>Close</button>
        </>
      }
    >
      {/* The overlay is read-only: it opens on the list (arrows and PgUp/PgDn scroll it), not on "Customize…", which leaves it. */}
      <div ref={listEl} class="shortcut-overlay" tabIndex={-1} autofocus role="region" aria-label="Shortcut list">
        <For each={groups()}>
          {(g) => (
            <section class="shortcut-group">
              <h3 class="settings-section-title">{g.category}</h3>
              <div class="shortcuts-grid">
                <For each={g.rows}>
                  {(r) => (
                    <div class="shortcut-row">
                      <span class="shortcut-action">{r.action}</span>
                      <kbd class="shortcut-kbd">{r.kbd}</kbd>
                    </div>
                  )}
                </For>
              </div>
            </section>
          )}
        </For>
      </div>
    </ModalFrame>
  );
}
