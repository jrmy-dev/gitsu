import { createSignal } from 'solid-js';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { toastError } from '../utils/errorHandler';

/** Zoom levels in percent, as offered by browsers. */
export const ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 140, 150, 175, 200, 250, 300] as const;
export const DEFAULT_ZOOM = 100;

const KEY = 'gitsu_zoom';

/** Nearest step from `current` in direction `dir`; a value between steps moves to the next one. */
export function stepZoom(current: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find(s => s > current) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) if (ZOOM_STEPS[i] < current) return ZOOM_STEPS[i];
  return ZOOM_STEPS[0];
}

/** A stored value, snapped to the closest step (old or hand-edited values). */
export function clampZoom(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_ZOOM;
  return ZOOM_STEPS.reduce((best, s) => (Math.abs(s - n) < Math.abs(best - n) ? s : best), DEFAULT_ZOOM as number);
}

function load(): number {
  try {
    const v = localStorage.getItem(KEY);
    return v === null ? DEFAULT_ZOOM : clampZoom(v);
  } catch { return DEFAULT_ZOOM; }
}

export const [zoom, setZoomSignal] = createSignal<number>(load());

// The interface scale (Settings › Appearance) and the Ctrl zoom multiply: one applier, so neither overwrites the other.
const [uiScale, setUiScaleSignal] = createSignal(100);

/** The webview zoom factor for an interface scale and a Ctrl zoom, both in percent (clamped to what the webview takes). */
export function zoomFactor(scale: number, percent: number): number {
  return Math.min(3, Math.max(0.5, (scale / 100) * (percent / 100)));
}

/** What the user sees, in percent: interface scale × Ctrl zoom, as clamped for the webview. */
export const effectiveScale = () => Math.round(zoomFactor(uiScale(), zoom()) * 100);

/** The interface scale setting, in percent. */
export const interfaceScale = uiScale;

export function setUiScale(percent: number): void {
  setUiScaleSignal(percent);
  void apply(zoom());
}

let reported = false;

async function apply(percent: number): Promise<void> {
  try {
    await getCurrentWebview().setZoom(zoomFactor(uiScale(), percent));
  } catch (e) {
    // Outside Tauri (tests, plain browser) there is no webview to zoom.
    if (!reported && (window as any).__TAURI_INTERNALS__) { reported = true; toastError(e, 'Could not change zoom'); }
  }
}

export function setZoom(percent: number): void {
  const p = clampZoom(percent);
  setZoomSignal(p);
  try {
    if (p === DEFAULT_ZOOM) localStorage.removeItem(KEY); else localStorage.setItem(KEY, String(p));
  } catch {}
  void apply(p);
}

export const zoomIn = () => setZoom(stepZoom(zoom(), 1));
export const zoomOut = () => setZoom(stepZoom(zoom(), -1));
export const resetZoom = () => setZoom(DEFAULT_ZOOM);

/** Re-applies the persisted zoom at startup (the webview always starts at 100 %). */
export function applyStoredZoom(): void {
  if (zoom() !== DEFAULT_ZOOM) void apply(zoom());
}
