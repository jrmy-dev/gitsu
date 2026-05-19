import { createSignal } from 'solid-js';
import type { JSX } from 'solid-js';

export type DragSourceKind = 'commit' | 'branch' | 'file' | 'wip';
export type DropTargetKind = 'commit' | 'branch' | 'stage' | 'unstage';

export interface DragSource {
  kind:    DragSourceKind;
  id:      string;
  payload: unknown;
  ghost:   (rect: DOMRect) => JSX.Element;
}

export interface DropTarget {
  kind: DropTargetKind;
  id:   string;
}

export interface DragAction {
  label:   string;
  icon:    string;
  danger?: boolean;
  action:  string;
}

export const [dragging,    setDragging]    = createSignal<false | true | 'menu'>(false);
export const [dragSource,  setDragSource]  = createSignal<DragSource | null>(null);
export const [dragHover,   setDragHover]   = createSignal<DropTarget | null>(null);
export const [dragActions, setDragActions] = createSignal<DragAction[]>([]);
export const [dragPointer, setDragPointer] = createSignal({ x: 0, y: 0 });

export function startDrag(source: DragSource) {
  setDragSource(source);
  setDragging(true);
  document.body.style.cursor = 'grabbing';
}

export function endDrag() {
  setDragging(false);
  setDragSource(null);
  setDragHover(null);
  setDragActions([]);
  document.body.style.cursor = '';
}

export function showRadialMenu(actions: DragAction[]) {
  setDragActions(actions);
  setDragging('menu');
}

export const DND_ACTION_MAP: Record<string, DragAction[]> = {
  'commit|commit': [
    { label: 'Cherry-pick', icon: 'cherry', action: 'cherry-pick' },
    { label: 'Reorder',     icon: 'move',   action: 'reorder' },
    { label: 'Reset here',  icon: 'reset',  action: 'reset', danger: true },
  ],
  'commit|branch': [
    { label: 'Cherry-pick',  icon: 'cherry', action: 'cherry-pick' },
    { label: 'Reset branch', icon: 'reset',  action: 'reset-branch', danger: true },
  ],
  'branch|branch': [
    { label: 'Merge',   icon: 'merge',  action: 'merge' },
    { label: 'Rebase',  icon: 'rebase', action: 'rebase' },
    { label: 'Compare', icon: 'diff',   action: 'compare' },
  ],
  'branch|commit': [
    { label: 'Reset branch', icon: 'reset', action: 'reset-branch', danger: true },
  ],
  'file|stage':   [{ label: 'Stage',   icon: 'plus',  action: 'stage' }],
  'file|unstage': [{ label: 'Unstage', icon: 'minus', action: 'unstage' }],
};
