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
 * `bottomInset` is the height of a bar docked above the status bar (the update banner), which the
 * CSS bottom gap does not include.
 */
export function toastStackOffset(
  position: ToastPosition, avoid: Box | null, viewport: { width: number; height: number }, stackWidth: number,
  bottomInset = 0,
): StackOffset | null {
  if (!position.startsWith('bottom')) return null;
  const base: StackOffset | null = bottomInset > 0 ? { bottom: BOTTOM + bottomInset } : null;
  if (!avoid) return base;
  if (avoid.bottom < viewport.height - BOTTOM - bottomInset - 120 || avoid.bottom <= avoid.top) return base;
  if (position === 'bottom-right') {
    const stackLeft = viewport.width - EDGE - stackWidth;
    if (avoid.right <= stackLeft || avoid.left >= viewport.width - EDGE) return base;
    if (avoid.left - GAP - stackWidth >= 8) return { ...base, right: viewport.width - avoid.left + GAP };
  } else {
    const stackRight = EDGE + stackWidth;
    if (avoid.left >= stackRight || avoid.right <= EDGE) return base;
    if (viewport.width - avoid.right - GAP - stackWidth >= 8) return { ...base, left: avoid.right + GAP };
  }
  return { bottom: viewport.height - avoid.top + GAP };
}

/**
 * Over a modal the stack sits just above the topmost footer, where the dialog's buttons are, in its usual corner:
 * a dialog is centred, so moving sideways would only cover its body. `null` keeps the CSS position (top corners, or
 * the 92 px fallback when the footer cannot be measured).
 */
export function toastStackOverModal(
  position: ToastPosition, footer: Box | null, viewport: { width: number; height: number },
): StackOffset | null {
  if (!position.startsWith('bottom') || !footer || footer.bottom <= footer.top) return null;
  return { bottom: viewport.height - footer.top + GAP };
}
