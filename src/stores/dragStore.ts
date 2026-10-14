import { createSignal } from 'solid-js';

export type DragSourceKind = 'commit' | 'ref' | 'file';
export type DropTargetKind = 'commit' | 'ref' | 'stage' | 'unstage' | 'terminal';

export interface DragSource {
  kind:    DragSourceKind;
  id:      string;
  payload: unknown;
  /** Text of the compact chip that follows the pointer. */
  label:   string;
}

export interface DropTarget {
  kind:     DropTargetKind;
  id:       string;
  payload?: unknown;
}

export const [dragging,    setDragging]    = createSignal(false);
export const [dragSource,  setDragSource]  = createSignal<DragSource | null>(null);
export const [dragHover,   setDragHover]   = createSignal<DropTarget | null>(null);
export const [dragPointer, setDragPointer] = createSignal({ x: 0, y: 0 });

export function startDrag(source: DragSource) {
  setDragSource(source);
  setDragging(true);
  document.body.classList.add('dnd-dragging');
}

export function endDrag() {
  setDragging(false);
  setDragSource(null);
  setDragHover(null);
  document.body.classList.remove('dnd-dragging', 'dnd-invalid');
}
