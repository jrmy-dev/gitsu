import { createSignal, Show } from 'solid-js';
import { clampSize } from '../stores/layoutStore';
import { MenuItem, MenuShell } from './graph/GraphMenu';

interface SplitterProps {
  /** 'x' resizes a width (vertical bar), 'y' a height (horizontal bar). */
  axis: 'x' | 'y';
  label: string;
  class: string;
  /** Current rendered size of the resized panel, in px. */
  measure: () => number;
  /** The panel grows when dragging left / up (its handle is on its leading edge). */
  invert?: boolean;
  min: number;
  max: () => number;
  onResize: (px: number) => void;
  onCommit: () => void;
  /** Double-click / Enter: back to the default size. */
  onReset: () => void;
}

const KEY_STEP = 16;
/** Step of the right-click menu's Wider / Narrower: a single-pointer path for those who cannot drag (WCAG 2.5.7). */
const MENU_STEP = 48;

/** 4px drag handle between two panels; keyboard operable (arrows, Home/End, Enter resets). */
export function Splitter(props: SplitterProps) {
  const [dragging, setDragging] = createSignal(false);
  const [now, setNow] = createSignal<number | null>(null);
  const [menu, setMenu] = createSignal<{ x: number; y: number } | null>(null);
  const step = (delta: number) => { apply(props.measure() + delta); props.onCommit(); };

  function apply(px: number) {
    const v = clampSize(px, props.min, props.max());
    setNow(v);
    props.onResize(v);
  }

  function onPointerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const start = props.axis === 'x' ? e.clientX : e.clientY;
    const startSize = props.measure();
    const sign = props.invert ? -1 : 1;
    setDragging(true);
    const move = (ev: PointerEvent) => apply(startSize + sign * ((props.axis === 'x' ? ev.clientX : ev.clientY) - start));
    const up = () => {
      setDragging(false);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      props.onCommit();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  function onKeyDown(e: KeyboardEvent) {
    const grow = props.axis === 'x'
      ? (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0)
      : (e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0);
    if (grow) {
      e.preventDefault();
      apply(props.measure() + (props.invert ? -grow : grow) * KEY_STEP);
      props.onCommit();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      apply(e.key === 'Home' ? props.min : props.max());
      props.onCommit();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      setNow(null);
      props.onReset();
    }
  }

  return (
    <>
    <div
      class={`splitter splitter-${props.axis} ${props.class}`}
      classList={{ dragging: dragging() }}
      role="separator"
      tabIndex={0}
      aria-label={`${props.label} (arrows resize, Enter resets)`}
      aria-orientation={props.axis === 'x' ? 'vertical' : 'horizontal'}
      aria-valuemin={props.min}
      aria-valuemax={Math.round(props.max())}
      aria-valuenow={now() === null ? undefined : Math.round(now()!)}
      data-tip="Drag to resize · double-click to reset · right-click for sizes"
      onPointerDown={onPointerDown}
      onDblClick={() => { setNow(null); props.onReset(); }}
      onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}
      // The size is only known once laid out: read it when focus arrives so screen readers announce a value.
      onFocus={() => setNow(props.measure())}
      onKeyDown={onKeyDown}
    />
    <Show when={menu()} keyed>
      {(m) => (
        <MenuShell x={m.x} y={m.y} label={props.label} onClose={() => setMenu(null)}>
          {/* A height splitter names the height. */}
          <MenuItem label={props.axis === 'x' ? 'Wider' : 'Taller'} onClick={() => { setMenu(null); step(MENU_STEP); }} />
          <MenuItem label={props.axis === 'x' ? 'Narrower' : 'Shorter'} onClick={() => { setMenu(null); step(-MENU_STEP); }} />
          <MenuItem label="Reset size" onClick={() => { setMenu(null); setNow(null); props.onReset(); }} />
        </MenuShell>
      )}
    </Show>
    </>
  );
}
