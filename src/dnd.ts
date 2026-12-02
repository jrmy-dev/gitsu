// Pointer-based drag and drop (HTML5 drag and drop is unreliable in WebView2). A source starts
// a drag after a few pixels of movement; registered targets are hit-tested under the pointer.
// The drop calls the target's handler, which may open a menu at the drop point.
import {
  dragging,
  dragSource,
  setDragHover,
  setDragPointer,
  startDrag, endDrag,
} from './stores/dragStore';
import type { DragSource, DropTarget } from './stores/dragStore';
import { dropBlockedReason, type DragSubject } from './utils/dropPlan';

// ── Ghost: a compact chip following the pointer ──────────────────────────────

let ghostEl: HTMLElement | null = null;

function mountGhost(src: DragSource, x: number, y: number) {
  ghostEl = document.createElement('div');
  ghostEl.className = `dnd-ghost dnd-ghost-${src.kind}`;
  ghostEl.textContent = src.label;
  document.body.appendChild(ghostEl);
  moveGhost(x, y);
}

function moveGhost(x: number, y: number) {
  if (ghostEl) ghostEl.style.transform = `translate3d(${x + 14}px,${y + 10}px,0)`;
}

function unmountGhost() {
  ghostEl?.remove();
  ghostEl = null;
}

// ── Drop target registry ───────────────────────────────────────────────────────

interface RegisteredTarget {
  el:      HTMLElement;
  target:  DropTarget;
  accepts: string[];
  onDrop:  (info: DropInfo) => void;
  canDrop?: (src: DragSource) => boolean;
}

export interface DropInfo {
  sourceKind:    string;
  sourceId:      string;
  sourcePayload: unknown;
  targetKind:    string;
  targetId:      string;
  targetPayload: unknown;
  /** Pointer position of the drop (viewport coordinates). */
  x:             number;
  y:             number;
}

const targets: RegisteredTarget[] = [];

/** Registers `el` as a drop target for the `accepts` source kinds; `canDrop` refines it per source. */
export function registerDropTarget(
  el: HTMLElement,
  target: DropTarget,
  accepts: string[],
  onDrop: (info: DropInfo) => void,
  canDrop?: (src: DragSource) => boolean,
): () => void {
  const entry: RegisteredTarget = { el, target, accepts, onDrop, canDrop };
  targets.push(entry);
  return () => {
    const i = targets.indexOf(entry);
    if (i >= 0) targets.splice(i, 1);
    el.classList.remove('gitsu-drop-target-accept', 'gitsu-drop-target-hover', 'gitsu-drop-target-invalid');
  };
}

const accepted = (t: RegisteredTarget, src: DragSource) => t.accepts.includes(src.kind) && t.el.isConnected;
const valid = (t: RegisteredTarget, src: DragSource) => accepted(t, src) && (t.canDrop?.(src) ?? true);

/** Smallest accepting target under the pointer (a ref pill wins over its commit row). */
function hitTest(x: number, y: number): RegisteredTarget | null {
  const src = dragSource();
  if (!src) return null;
  let best: RegisteredTarget | null = null;
  let bestArea = Infinity;
  for (const t of targets) {
    if (!accepted(t, src)) continue;
    const r = t.el.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    const area = r.width * r.height;
    if (area < bestArea) { best = t; bestArea = area; }
  }
  return best;
}

function applyDropTargetClasses() {
  const src = dragSource();
  if (!src) return;
  for (const t of targets) if (valid(t, src)) t.el.classList.add('gitsu-drop-target-accept');
}

function clearDropTargetClasses() {
  for (const t of targets) t.el.classList.remove('gitsu-drop-target-accept', 'gitsu-drop-target-hover', 'gitsu-drop-target-invalid');
}

// ── Global drag listeners ──────────────────────────────────────────────────────

let startX = 0, startY = 0;
let pendingSource: DragSource | null = null;
let hovered: RegisteredTarget | null = null;

/** Ends a drag (or a press that never became one) without dropping anything. */
export function cancelDrag() {
  pendingSource = null;
  hovered = null;
  if (!dragging()) return;
  unmountGhost();
  clearDropTargetClasses();
  endDrag();
}

function setHovered(hit: RegisteredTarget | null) {
  if (hit === hovered) return;
  hovered?.el.classList.remove('gitsu-drop-target-hover', 'gitsu-drop-target-invalid');
  hovered = hit;
  const src = dragSource();
  const ok = !!hit && !!src && valid(hit, src);
  if (hit) hit.el.classList.add(ok ? 'gitsu-drop-target-hover' : 'gitsu-drop-target-invalid');
  document.body.classList.toggle('dnd-invalid', !!hit && !ok);
  if (ghostEl) {
    if (hit && !ok && src) {
      const s = src.payload as DragSubject | null, t = hit.target.payload as DragSubject | null;
      ghostEl.dataset.reason = s && t && ('kind' in s) && ('kind' in t) ? dropBlockedReason(s, t) : 'Cannot drop here';
    }
    else delete ghostEl.dataset.reason;
  }
  setDragHover(hit ? hit.target : null);
}

function onMouseMove(e: MouseEvent) {
  setDragPointer({ x: e.clientX, y: e.clientY });

  if (pendingSource && !dragging()) {
    // The button was released outside the window: no mouseup reached us.
    if (e.buttons === 0) { pendingSource = null; return; }
    if (Math.hypot(e.clientX - startX, e.clientY - startY) <= 4) return;
    window.getSelection()?.removeAllRanges();
    mountGhost(pendingSource, e.clientX, e.clientY);
    startDrag(pendingSource);
    applyDropTargetClasses();
  }

  if (!dragging()) return;
  if (e.buttons === 0) { cancelDrag(); return; }
  moveGhost(e.clientX, e.clientY);
  setHovered(hitTest(e.clientX, e.clientY));
}

function onMouseUp(e: MouseEvent) {
  if (!dragging()) {
    pendingSource = null;
    return;
  }
  const hit = hitTest(e.clientX, e.clientY);
  const src = dragSource();
  const drop = hit && src && valid(hit, src) ? { hit, src } : null;
  cancelDrag();
  // A drag never ends as a click on the row it was released over.
  const swallow = (ev: MouseEvent) => { ev.stopPropagation(); ev.preventDefault(); };
  window.addEventListener('click', swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
  if (drop) {
    drop.hit.onDrop({
      sourceKind: drop.src.kind, sourceId: drop.src.id, sourcePayload: drop.src.payload,
      targetKind: drop.hit.target.kind, targetId: drop.hit.target.id, targetPayload: drop.hit.target.payload,
      x: e.clientX, y: e.clientY,
    });
  }
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape' && (dragging() || pendingSource)) {
    e.preventDefault();
    e.stopPropagation();
    cancelDrag();
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup',   onMouseUp);
  window.addEventListener('keydown',   onKeyDown, true);
  window.addEventListener('blur',      cancelDrag);
}

// ── useDraggable hook ─────────────────────────────────────────────────────────

export function useDraggable(source: DragSource | (() => DragSource | null)) {
  return {
    onMouseDown(e: MouseEvent) {
      if (e.button !== 0) return;
      const src = typeof source === 'function' ? source() : source;
      if (!src) return;
      startX = e.clientX;
      startY = e.clientY;
      pendingSource = src;
    },
  };
}

