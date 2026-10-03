import { createSignal } from 'solid-js';
import { clampSize } from '../stores/layoutStore';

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

/** 4px drag handle between two panels; keyboard operable (arrows, Home/End, Enter resets). */
export function Splitter(props: SplitterProps) {
  const [dragging, setDragging] = createSignal(false);
  const [now, setNow] = createSignal<number | null>(null);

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
    <div
      class={`splitter splitter-${props.axis} ${props.class}`}
      classList={{ dragging: dragging() }}
      role="separator"
      tabIndex={0}
      aria-label={`${props.label} (arrows resize, Enter resets)`}
      aria-orientation={props.axis === 'x' ? 'vertical' : 'horizontal'}
      aria-valuemin={props.min}
      aria-valuenow={now() ?? undefined}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onDblClick={() => { setNow(null); props.onReset(); }}
      onKeyDown={onKeyDown}
    />
  );
}
