import { For } from 'solid-js';
import { ModalFrame } from './ModalFrame';
import { closeModal, openModal } from '../../stores/appStore';
import { shortcutRows, type ShortcutRow } from '../../shortcuts';
import { CATEGORY_ORDER, type ActionCategory } from '../../actions/registry';

/** Fixed keys handled by components, listed with the bindable ones. */
const FIXED: { category: ActionCategory; action: string; kbd: string }[] = [
  { category: 'Graph', action: 'Move selection', kbd: '↑ / ↓ / PgUp / PgDn / Home / End' },
  { category: 'Graph', action: 'Commit details', kbd: 'Enter' },
  { category: 'Graph', action: 'Commit menu', kbd: 'Shift+F10' },
  { category: 'Application', action: 'Close dialog / panel', kbd: 'Esc' },
];

export function groupRows(rows: ShortcutRow[]): { category: ActionCategory; rows: { action: string; kbd: string }[] }[] {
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
      <div class="shortcut-overlay">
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
