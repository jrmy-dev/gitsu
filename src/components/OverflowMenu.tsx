import { createSignal, For, Show } from 'solid-js';
import { MenuItem, MenuSep, MenuShell } from './graph/GraphMenu';
import { Icon } from '../icons';

export interface OverflowItem {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** Set for toggles: shows a check mark. */
  checked?: boolean;
  title?: string;
  sepBefore?: boolean;
}

/**
 * Where the menu of a "…" button opens, from the menu's measured size: right-aligned with the button, below it, or above
 * it in a modal footer (below, it would leave the modal and cover the buttons beside it) or when it would not fit below.
 */
export function overflowMenuPoint(r: Pick<DOMRect, 'top' | 'bottom' | 'right'>, menuW: number, menuH: number, inFooter: boolean, viewportH: number): { x: number; y: number } {
  const up = inFooter || r.bottom + 4 + menuH > viewportH - 8;
  return { x: r.right - menuW, y: up ? r.top - 4 - menuH : r.bottom + 4 };
}

/**
 * "…" button for toolbars: secondary actions move here when the pane is too narrow for
 * them. Rendered only when some item is hidden from the bar (see createToolbarFit).
 */
export function OverflowMenu(props: { items: OverflowItem[]; label?: string; buttonClass?: string }) {
  const [at, setAt] = createSignal<{ x: number; y: number; place: (menu: HTMLDivElement) => { x: number; y: number } } | null>(null);
  return (
    <Show when={props.items.length > 0}>
      <button
        class={`diff-tool-btn icon tb-overflow${props.buttonClass ? ` ${props.buttonClass}` : ''}`}
        classList={{ 'has-active': props.items.some(i => i.checked) }}
        aria-haspopup="menu"
        aria-expanded={at() !== null}
        aria-label={props.label ?? 'More actions'}
        title={props.label ?? 'More actions'}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const inFooter = !!e.currentTarget.closest('.modal-footer');
          // The first frame uses an estimate; the rendered menu then aligns on its real width and height.
          const first = overflowMenuPoint(r, 220, props.items.length * 28 + 8, inFooter, window.innerHeight);
          setAt({ ...first, place: (menu) => overflowMenuPoint(r, menu.offsetWidth, menu.offsetHeight, inFooter, window.innerHeight) });
        }}
      >{Icon.more(14)}</button>
      <Show when={at()} keyed>
        {(p) => (
          <MenuShell x={p.x} y={p.y} place={p.place} onClose={() => setAt(null)}>
            <For each={props.items}>
              {(it) => (
                <>
                  <Show when={it.sepBefore}><MenuSep /></Show>
                  <MenuItem
                    label={it.label}
                    title={it.title}
                    checked={it.checked}
                    disabled={it.disabled}
                    onClick={() => { setAt(null); it.onClick(); }}
                  />
                </>
              )}
            </For>
          </MenuShell>
        )}
      </Show>
    </Show>
  );
}
