export interface MenuPlacement { left: number; top: number; maxHeight: number; }

const MARGIN = 8;

/**
 * Places a menu of the measured size at the pointer, shifted so that all four sides stay inside
 * the viewport. A menu taller than the window gets the available height and scrolls inside.
 */
export function placeMenu(
  x: number, y: number, size: { width: number; height: number }, viewport: { width: number; height: number },
): MenuPlacement {
  const maxHeight = Math.max(80, viewport.height - 2 * MARGIN);
  const height = Math.min(size.height, maxHeight);
  return {
    left: Math.max(MARGIN, Math.min(x, viewport.width - size.width - MARGIN)),
    top: Math.max(MARGIN, Math.min(y, viewport.height - height - MARGIN)),
    maxHeight,
  };
}

/** Positions a fixed-position menu element in place, after it has been rendered. */
export function fitMenu(el: HTMLElement, x: number, y: number): void {
  const r = el.getBoundingClientRect();
  const p = placeMenu(x, y, { width: r.width, height: r.height }, { width: window.innerWidth, height: window.innerHeight });
  el.style.left = `${p.left}px`;
  el.style.top = `${p.top}px`;
  el.style.maxHeight = `${p.maxHeight}px`;
}
