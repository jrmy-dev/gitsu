import { createSignal, For, Show } from 'solid-js';
import { MenuItem, MenuSep, MenuShell } from './graph/GraphMenu';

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
 * "…" button for toolbars: secondary actions move here when the pane is too narrow for
 * them. Rendered only when some item is hidden from the bar (see createToolbarFit).
 */
export function OverflowMenu(props: { items: OverflowItem[]; label?: string }) {
  const [at, setAt] = createSignal<{ x: number; y: number } | null>(null);
  return (
    <Show when={props.items.length > 0}>
      <button
        class="diff-tool-btn icon tb-overflow"
        aria-haspopup="menu"
        aria-expanded={at() !== null}
        aria-label={props.label ?? 'More actions'}
        title={props.label ?? 'More actions'}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.right - 200, y: r.bottom + 4 });
        }}
      >…</button>
      <Show when={at()} keyed>
        {(p) => (
          <MenuShell x={p.x} y={p.y} onClose={() => setAt(null)}>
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
