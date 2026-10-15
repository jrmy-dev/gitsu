// Graph column header: one cell per visible column, drag to reorder, drag the right edge
// to resize, right-click for the column menu (show / hide, description, compact, reset).
import { createSignal, For, onCleanup, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import {
  AUTO_WIDTH, COLUMN_LABELS, columnLayout, FIXED_VISIBLE, moveColumnBefore, resetColumnLayout, resizeColumn,
  saveColumnLayout, setCompact, toggleColumn, updateColumnLayout, visibleColumns, type ColumnId, type ColumnLayout,
} from './columns';
import { MenuHeader, MenuItem, MenuSep, MenuShell } from './GraphMenu';

const DRAG_THRESHOLD = 4;

interface GraphHeaderProps {
  /** Extra controls shown in the Branch / Tag cell (hidden refs, pin, options). */
  refsTools: JSX.Element;
  /** Columns actually shown (narrow windows drop some); defaults to the stored layout. */
  layout?: () => ColumnLayout;
  ref?: (el: HTMLDivElement) => void;
}

export function ColumnMenu(props: { x: number; y: number; onClose: () => void }): JSX.Element {
  const l = columnLayout;
  const act = (fn: () => void) => () => { props.onClose(); fn(); };
  return (
    <MenuShell x={props.x} y={props.y} onClose={props.onClose}>
      <MenuHeader kind="Graph" title="Columns" />
      <For each={l().columns.filter(c => !FIXED_VISIBLE.has(c.id))}>
        {(c) => <MenuItem label={COLUMN_LABELS[c.id]} checked={c.visible} onClick={act(() => updateColumnLayout(x => toggleColumn(x, c.id)))} />}
      </For>
      <MenuSep />
      <MenuItem label="Commit description" checked={l().description} onClick={act(() => updateColumnLayout(x => ({ ...x, description: !x.description })))} />
      <MenuItem label="Compact layout" checked={l().compact} onClick={act(() => updateColumnLayout(x => setCompact(x, !x.compact)))} />
      <MenuSep />
      <MenuItem label="Reset columns to defaults" onClick={act(resetColumnLayout)} />
    </MenuShell>
  );
}

export function GraphHeader(props: GraphHeaderProps): JSX.Element {
  let el!: HTMLDivElement;
  const [menu, setMenu] = createSignal<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = createSignal<ColumnId | null>(null);
  const [dropBefore, setDropBefore] = createSignal<ColumnId | null | undefined>(undefined);
  let cleanup: (() => void) | null = null;
  onCleanup(() => cleanup?.());

  const cells = () => [...el.querySelectorAll<HTMLElement>('[data-col]')];

  /** Visible column before which a drop at `x` lands (null: after the last one). */
  function targetAt(x: number): ColumnId | null {
    for (const c of cells()) {
      const r = c.getBoundingClientRect();
      if (x < r.left + r.width / 2) return c.dataset.col as ColumnId;
    }
    return null;
  }

  function track(onMove: (e: MouseEvent) => void, onUp: (e: MouseEvent) => void) {
    const move = (e: MouseEvent) => onMove(e);
    const up = (e: MouseEvent) => { stop(); onUp(e); };
    const stop = () => {
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', up, true);
      document.body.classList.remove('gr-col-dragging');
      cleanup = null;
    };
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mouseup', up, true);
    cleanup = stop;
  }

  function startReorder(e: MouseEvent, id: ColumnId) {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, .gr-col-resize')) return;
    const startX = e.clientX;
    track(
      (m) => {
        if (!dragging() && Math.abs(m.clientX - startX) < DRAG_THRESHOLD) return;
        if (!dragging()) { setDragging(id); document.body.classList.add('gr-col-dragging'); }
        setDropBefore(targetAt(m.clientX));
      },
      () => {
        const before = dropBefore();
        if (dragging() && before !== undefined && before !== id) {
          updateColumnLayout(l => moveColumnBefore(l, id, before));
        }
        setDragging(null);
        setDropBefore(undefined);
      },
    );
  }

  function startResize(e: MouseEvent, id: ColumnId) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = columnLayout().columns.find(c => c.id === id)?.width ?? 0;
    document.body.classList.add('gr-col-dragging');
    track(
      (m) => updateColumnLayout(l => resizeColumn(l, id, startW + m.clientX - startX), false),
      () => saveColumnLayout(),
    );
  }

  return (
    <div
      class="gr-header"
      ref={(e) => { el = e; props.ref?.(e); }}
      onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}
    >
      <For each={visibleColumns(props.layout?.() ?? columnLayout())}>
        {(c) => (
          <div
            data-col={c.id}
            class={`gr-h-cell gr-h-${c.id}`}
            classList={{ dragging: dragging() === c.id, 'drop-before': dragging() !== null && dropBefore() === c.id }}
            title={c.id === 'refs' ? undefined : `${COLUMN_LABELS[c.id]} — drag to move, right-click for columns`}
            onMouseDown={(e) => startReorder(e, c.id)}
          >
            <Show when={c.id === 'refs'} fallback={<span class="gr-h-label">{COLUMN_LABELS[c.id]}</span>}>
              <span class="gr-h-label">{COLUMN_LABELS.refs}</span>
              {props.refsTools}
            </Show>
            <Show when={!AUTO_WIDTH.has(c.id)}>
              <span class="gr-col-resize" title="Drag to resize" onMouseDown={(e) => startResize(e, c.id)} />
            </Show>
          </div>
        )}
      </For>
      <Show when={dragging() !== null && dropBefore() === null}><span class="gr-h-drop-end" /></Show>
      <Show when={menu()} keyed>
        {(m) => <ColumnMenu x={m.x} y={m.y} onClose={() => setMenu(null)} />}
      </Show>
    </div>
  );
}
