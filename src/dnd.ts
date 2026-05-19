import {
  dragging,
  dragSource, setDragSource,
  dragHover, setDragHover,
  dragPointer, setDragPointer,
  startDrag, endDrag, showRadialMenu,
  DND_ACTION_MAP,
} from './stores/dragStore';
import type { DragSource, DropTarget } from './stores/dragStore';

// ── Spring ghost ───────────────────────────────────────────────────────────────

let ghostEl: HTMLElement | null = null;
let ghostX = 0, ghostY = 0;
let vx = 0, vy = 0;
let rafId = 0;

function animateGhost() {
  const ptr = dragPointer();
  const targetX = ptr.x + 12;
  const targetY = ptr.y + 8;
  vx += (targetX - ghostX) * 0.32;
  vy += (targetY - ghostY) * 0.32;
  vx *= 0.7; vy *= 0.7;
  ghostX += vx; ghostY += vy;
  if (ghostEl) {
    ghostEl.style.transform = `translate3d(${ghostX}px,${ghostY}px,0)`;
  }
  rafId = requestAnimationFrame(animateGhost);
}

function mountGhost(sourceEl: HTMLElement) {
  ghostEl = document.createElement('div');
  ghostEl.className = 'dnd-ghost';
  ghostEl.innerHTML = sourceEl.outerHTML;
  ghostEl.style.cssText = [
    'position:fixed;top:0;left:0;pointer-events:none;z-index:9999;',
    'opacity:0.85;box-shadow:var(--shadow-pop);border-radius:var(--radius-md);',
    'background:var(--bg-2);padding:6px 12px;',
  ].join('');
  document.body.appendChild(ghostEl);
  rafId = requestAnimationFrame(animateGhost);
}

function unmountGhost() {
  cancelAnimationFrame(rafId);
  ghostEl?.remove();
  ghostEl = null;
  vx = 0; vy = 0;
}

// ── Drop target registry ───────────────────────────────────────────────────────

interface RegisteredTarget {
  el:      HTMLElement;
  target:  DropTarget;
  accepts: string[];
  onDrop:  (info: DropInfo) => void;
}

export interface DropInfo {
  action:        string;
  sourceKind:    string;
  sourceId:      string;
  sourcePayload: unknown;
  targetKind:    string;
  targetId:      string;
}

const targets: RegisteredTarget[] = [];

export function registerDropTarget(
  el: HTMLElement,
  target: DropTarget,
  accepts: string[],
  onDrop: (info: DropInfo) => void
): () => void {
  const entry = { el, target, accepts, onDrop };
  targets.push(entry);
  return () => {
    const i = targets.indexOf(entry);
    if (i >= 0) targets.splice(i, 1);
  };
}

function hitTest(x: number, y: number): RegisteredTarget | null {
  const src = dragSource();
  if (!src) return null;
  const matching = targets
    .filter(t => t.accepts.includes(src.kind))
    .filter(t => {
      const r = t.el.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    })
    .sort((a, b) => {
      const ra = a.el.getBoundingClientRect();
      const rb = b.el.getBoundingClientRect();
      return (ra.width * ra.height) - (rb.width * rb.height);
    });
  return matching[0] ?? null;
}

function applyDropTargetClasses() {
  const src = dragSource();
  if (!src) return;
  for (const t of targets) {
    if (t.accepts.includes(src.kind)) {
      t.el.classList.add('gitsu-drop-target-accept');
    }
  }
}

function clearDropTargetClasses() {
  for (const t of targets) {
    t.el.classList.remove('gitsu-drop-target-accept', 'gitsu-drop-target-hover');
  }
}

// ── Global drag listeners ──────────────────────────────────────────────────────

let startX = 0, startY = 0;
let pendingSource: { src: DragSource; el: HTMLElement } | null = null;
let didStartDrag = false;

function onMouseMove(e: MouseEvent) {
  setDragPointer({ x: e.clientX, y: e.clientY });

  if (pendingSource && !didStartDrag) {
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.sqrt(dx*dx + dy*dy) > 4) {
      didStartDrag = true;
      ghostX = e.clientX + 12;
      ghostY = e.clientY + 8;
      mountGhost(pendingSource.el);
      startDrag(pendingSource.src);
      applyDropTargetClasses();
    }
    return;
  }

  if (!dragging() || dragging() === 'menu') return;

  const hit  = hitTest(e.clientX, e.clientY);
  const prev = dragHover();

  if (hit?.target.id !== prev?.id) {
    if (prev) {
      const prevEl = targets.find(t => t.target.id === prev.id);
      prevEl?.el.classList.remove('gitsu-drop-target-hover');
    }
    if (hit) {
      hit.el.classList.add('gitsu-drop-target-hover');
      setDragHover(hit.target);
    } else {
      setDragHover(null);
    }
  }
}

function onMouseUp(e: MouseEvent) {
  if (!didStartDrag) {
    pendingSource = null;
    return;
  }

  const hit = hitTest(e.clientX, e.clientY);
  const src = dragSource();

  unmountGhost();
  clearDropTargetClasses();

  if (hit && src) {
    const key = `${src.kind}|${hit.target.kind}`;
    const actions = DND_ACTION_MAP[key] ?? [];

    if (actions.length === 1) {
      hit.onDrop({
        action: actions[0].action,
        sourceKind: src.kind, sourceId: src.id, sourcePayload: src.payload,
        targetKind: hit.target.kind, targetId: hit.target.id,
      });
      endDrag();
    } else if (actions.length > 1) {
      showRadialMenu(actions);
    } else {
      endDrag();
    }
  } else {
    endDrag();
  }

  pendingSource = null;
  didStartDrag = false;
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape' && dragging()) {
    unmountGhost();
    clearDropTargetClasses();
    endDrag();
    pendingSource = null;
    didStartDrag = false;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup',   onMouseUp);
  window.addEventListener('keydown',   onKeyDown);
}

// ── useDraggable hook ─────────────────────────────────────────────────────────

export function useDraggable(source: DragSource) {
  return {
    onMouseDown(e: MouseEvent) {
      if (e.button !== 0) return;
      startX = e.clientX;
      startY = e.clientY;
      pendingSource = { src: source, el: e.currentTarget as HTMLElement };
      didStartDrag = false;
    },
  };
}

// ── Radial menu dispatch ──────────────────────────────────────────────────────

export function dispatchRadialAction(action: string) {
  const src   = dragSource();
  const hover = dragHover();
  if (!src || !hover) { endDrag(); return; }
  const t = targets.find(t => t.target.id === hover.id);
  if (t) {
    t.onDrop({
      action,
      sourceKind: src.kind, sourceId: src.id, sourcePayload: src.payload,
      targetKind: hover.kind, targetId: hover.id,
    });
  }
  endDrag();
}
