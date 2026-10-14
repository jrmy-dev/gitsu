// Keeps the toast stack off the commit composer: a toast in the composer's corner hid its
// controls (the "skip hooks" box under a hook error, for instance).
import type { ToastPosition } from '../stores/appStore';

export interface Box { left: number; top: number; right: number; bottom: number; }
export interface StackOffset { left?: number; right?: number; bottom?: number; }

/** Default gaps of `.toasts` (tokens.css). */
const EDGE = 20;
const BOTTOM = 40;
const GAP = 12;

/**
 * Where the stack goes so that it leaves `avoid` uncovered: beside it when there is room for a
 * toast, else above it. `null` keeps the CSS position (top corners, or nothing in the way).
 */
export function toastStackOffset(
  position: ToastPosition, avoid: Box | null, viewport: { width: number; height: number }, stackWidth: number,
): StackOffset | null {
  if (!avoid || !position.startsWith('bottom')) return null;
  if (avoid.bottom < viewport.height - BOTTOM - 120 || avoid.bottom <= avoid.top) return null;
  if (position === 'bottom-right') {
    const stackLeft = viewport.width - EDGE - stackWidth;
    if (avoid.right <= stackLeft || avoid.left >= viewport.width - EDGE) return null;
    if (avoid.left - GAP - stackWidth >= 8) return { right: viewport.width - avoid.left + GAP };
  } else {
    const stackRight = EDGE + stackWidth;
    if (avoid.left >= stackRight || avoid.right <= EDGE) return null;
    if (viewport.width - avoid.right - GAP - stackWidth >= 8) return { left: avoid.right + GAP };
  }
  return { bottom: viewport.height - avoid.top + GAP };
}
