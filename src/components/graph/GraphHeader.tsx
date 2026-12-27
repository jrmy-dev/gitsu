// Graph column header: one cell per visible column, drag to reorder, drag the right edge
// to resize, right-click for the column menu (show / hide, description, compact, reset).
// From the keyboard: arrows walk the cells, Alt+arrows move a focused cell, Alt+Shift+arrows resize it, Shift+F10 opens its menu.
import { createSignal, For, onCleanup, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import {
  AUTO_WIDTH, canMoveColumn, COLUMN_LABELS, columnLayout, FIXED_VISIBLE, moveColumnBefore, moveColumnBy, resetColumnLayout,
  resizeColumn, resizeColumnBy, RESIZE_STEP, saveColumnLayout, setCompact, toggleColumn, updateColumnLayout, visibleColumns,
  widthRange, type ColumnId, type ColumnLayout,
} from './columns';
import { MenuHeader, MenuItem, MenuSep, MenuShell } from './GraphMenu';
import { isContextMenuKey, menuPointFor } from '../../utils/a11y';
import { formatShortcut } from '../../shortcuts';

const DRAG_THRESHOLD = 4;

interface GraphHeaderProps {
  /** Extra controls shown in the Branch / Tag cell (hidden refs, pin, options). */
  refsTools: JSX.Element;
  /** Columns actually shown (narrow windows drop some); defaults to the stored layout. */
  layout?: () => ColumnLayout;
  ref?: (el: HTMLDivElement) => void;
}

/** Column menu; opened on a header cell (`column`), it starts with that column's move and resize actions. */
export function ColumnMenu(props: { x: number; y: number; onClose: () => void; column?: ColumnId; onMoved?: (id: ColumnId) => void }): JSX.Element {
  const l = columnLayout;
  const act = (fn: () => void) => () => { props.onClose(); fn(); };
  const move = (id: ColumnId, dir: -1 | 1) => act(() => { updateColumnLayout(x => moveColumnBy(x, id, dir)); props.onMoved?.(id); });
  return (
    <MenuShell x={props.x} y={props.y} onClose={props.onClose}>
      <Show when={props.column}>
        {(id) => (
          <>
            <MenuHeader title={COLUMN_LABELS[id()]} />
            <MenuItem label="Move left" hint={formatShortcut('Alt+ArrowLeft')} disabled={!canMoveColumn(l(), id(), -1)} title={canMoveColumn(l(), id(), -1) ? undefined : 'Already the first column'} onClick={move(id(), -1)} />
            <MenuItem label="Move right" hint={formatShortcut('Alt+ArrowRight')} disabled={!canMoveColumn(l(), id(), 1)} title={canMoveColumn(l(), id(), 1) ? undefined : 'Already the last column'} onClick={move(id(), 1)} />
            <Show when={!AUTO_WIDTH.has(id())}>
              <MenuItem label="Wider" hint={formatShortcut('Alt+Shift+ArrowRight')} onClick={act(() => updateColumnLayout(x => resizeColumnBy(x, id(), RESIZE_STEP)))} />
              <MenuItem label="Narrower" hint={formatShortcut('Alt+Shift+ArrowLeft')} onClick={act(() => updateColumnLayout(x => resizeColumnBy(x, id(), -RESIZE_STEP)))} />
            </Show>
            <MenuSep />
          </>
        )}
      </Show>
      <MenuHeader title="Columns" />
      <For each={l().columns.filter(c => !FIXED_VISIBLE.has(c.id))}>
        {(c) => <MenuItem label={COLUMN_LABELS[c.id]} checked={c.visible} onClick={act(() => updateColumnLayout(x => toggleColumn(x, c.id)))} />}
      </For>
      <MenuSep />
      <MenuItem label="Show message body" checked={l().description} onClick={act(() => updateColumnLayout(x => ({ ...x, description: !x.description })))} />
      <MenuItem label="Compact layout" checked={l().compact} onClick={act(() => updateColumnLayout(x => setCompact(x, !x.compact)))} />
      <MenuSep />
      <MenuItem label="Reset columns to defaults" onClick={act(resetColumnLayout)} />
    </MenuShell>
  );
}

export function GraphHeader(props: GraphHeaderProps): JSX.Element {
  let el!: HTMLDivElement;
  const [menu, setMenu] = createSignal<{ x: number; y: number; column?: ColumnId } | null>(null);
  const [dragging, setDragging] = createSignal<ColumnId | null>(null);
  const [dropBefore, setDropBefore] = createSignal<ColumnId | null | undefined>(undefined);
  // Roving tab stop: one Tab reaches the header, plain Left/Right walk its cells (toolbar pattern).
  const [focusCol, setFocusCol] = createSignal<ColumnId | null>(null);
  const shown = () => visibleColumns(props.layout?.() ?? columnLayout());
  const tabStop = () => { const f = focusCol(); return shown().some(c => c.id === f) ? f : shown()[0]?.id; };
  let cleanup: (() => void) | null = null;
  onCleanup(() => cleanup?.());

  const cells = () => [...el.querySelectorAll<HTMLElement>('[data-col]')];

  // Alt+arrows change the header silently otherwise: the live region says where the column went or how wide it is.
  const [announcement, setAnnouncement] = createSignal('');
  const announce = (text: string) => {
    // Cleared first, so the same message (a bound hit twice) is read again.
    setAnnouncement('');
    queueMicrotask(() => setAnnouncement(text));
  };
  const widthOf = (id: ColumnId) => columnLayout().columns.find(c => c.id === id)?.width ?? 0;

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

  // A moved cell can lose focus when its node moves: give it back so Alt+arrows can repeat.
  const refocus = (id: ColumnId) => queueMicrotask(() => el.querySelector<HTMLElement>(`[data-col="${id}"]`)?.focus());

  function onCellKey(e: KeyboardEvent, id: ColumnId) {
    // Keys typed in the Branch / Tag cell's own buttons belong to them.
    if (e.target !== e.currentTarget) return;
    if (isContextMenuKey(e)) {
      e.preventDefault();
      setMenu({ ...menuPointFor(e.currentTarget as Element), column: id });
      return;
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const dir = e.key === 'ArrowLeft' ? -1 : 1;
    if (!e.altKey) {
      const list = cells();
      list[list.indexOf(e.currentTarget as HTMLElement) + dir]?.focus();
      return;
    }
    if (e.shiftKey) {
      if (AUTO_WIDTH.has(id)) return;
      const before = widthOf(id);
      updateColumnLayout(l => resizeColumnBy(l, id, dir * RESIZE_STEP));
      const w = widthOf(id);
      announce(w !== before ? `${COLUMN_LABELS[id]} width ${w} px` : `${COLUMN_LABELS[id]} already the ${dir < 0 ? 'narrowest' : 'widest'}`);
    } else {
      updateColumnLayout(l => moveColumnBy(l, id, dir));
      const i = shown().findIndex(c => c.id === id);
      announce(`${COLUMN_LABELS[id]} column, position ${i + 1} of ${shown().length}`);
      refocus(id);
    }
  }

  return (
    <div
      class="gr-header"
      role="toolbar"
      aria-label="Graph columns"
      aria-orientation="horizontal"
      ref={(e) => { el = e; props.ref?.(e); }}
      onContextMenu={(e) => {
        e.preventDefault();
        const col = (e.target as HTMLElement).closest<HTMLElement>('[data-col]')?.dataset.col as ColumnId | undefined;
        setMenu({ x: e.clientX, y: e.clientY, column: col });
      }}
    >
      <For each={shown()}>
        {(c) => (
          <div
            data-col={c.id}
            class={`gr-h-cell gr-h-${c.id}`}
            classList={{ dragging: dragging() === c.id, 'drop-before': dragging() !== null && dropBefore() === c.id }}
            role="group"
            aria-roledescription="column"
            aria-label={COLUMN_LABELS[c.id]}
            tabIndex={c.id === tabStop() ? 0 : -1}
            onFocus={(e) => { if (e.target === e.currentTarget) setFocusCol(c.id); }}
            aria-keyshortcuts={AUTO_WIDTH.has(c.id) ? 'Alt+ArrowLeft Alt+ArrowRight' : 'Alt+ArrowLeft Alt+ArrowRight Alt+Shift+ArrowLeft Alt+Shift+ArrowRight'}
            title={c.id === 'refs' ? undefined : `${COLUMN_LABELS[c.id]}: drag to move, right-click for columns`}
            onMouseDown={(e) => startReorder(e, c.id)}
            onKeyDown={(e) => onCellKey(e, c.id)}
          >
            <Show when={c.id === 'refs'} fallback={<span class="gr-h-label">{COLUMN_LABELS[c.id]}</span>}>
              <span class="gr-h-label">{COLUMN_LABELS.refs}</span>
              {props.refsTools}
            </Show>
            <Show when={!AUTO_WIDTH.has(c.id)}>
              <span class="gr-col-resize" title="Drag to resize" onMouseDown={(e) => startResize(e, c.id)}
                role="separator" aria-orientation="vertical" tabIndex={-1} aria-label={`Resize ${COLUMN_LABELS[c.id]}`}
                aria-valuenow={columnLayout().columns.find(x => x.id === c.id)?.width} aria-valuemin={widthRange(c.id).min} aria-valuemax={widthRange(c.id).max} />
            </Show>
          </div>
        )}
      </For>
      <Show when={dragging() !== null && dropBefore() === null}><span class="gr-h-drop-end" /></Show>
      {/* Always mounted: a live region inserted with its text is often not read. */}
      <div class="sr-only" role="status">{announcement()}</div>
      <Show when={menu()} keyed>
        {(m) => <ColumnMenu x={m.x} y={m.y} column={m.column} onMoved={refocus} onClose={() => setMenu(null)} />}
      </Show>
    </div>
  );
}
