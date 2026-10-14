import { createSignal } from 'solid-js';

// User-resized panel sizes. null = responsive default from the stylesheet.
export interface PanelSizes {
  sidebar: number | null;      // px
  right: number | null;        // px
  graphSplit: number | null;   // fraction of the center column taken by the graph
  terminal: number | null;     // px
}

const KEY = 'gitsu_panel_sizes_v1';
const EMPTY: PanelSizes = { sidebar: null, right: null, graphSplit: null, terminal: null };

function load(): PanelSizes {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
    return { sidebar: num(raw.sidebar), right: num(raw.right), graphSplit: num(raw.graphSplit), terminal: num(raw.terminal) };
  } catch {
    return { ...EMPTY };
  }
}

export const [panelSizes, setPanelSizes] = createSignal<PanelSizes>(load());

export function setPanelSize(key: keyof PanelSizes, value: number | null): void {
  setPanelSizes(prev => ({ ...prev, [key]: value }));
}

export function savePanelSizes(): void {
  try { localStorage.setItem(KEY, JSON.stringify(panelSizes())); } catch {}
}

export function resetPanelSize(key: keyof PanelSizes): void {
  setPanelSize(key, null);
  savePanelSizes();
}

/** Clamps a dragged size; `max` below `min` (tiny window) collapses to `min`. */
export function clampSize(value: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(value, Math.max(min, max))));
}

// ── Collapsible side panels (Ctrl/⌘+J sidebar, Ctrl/⌘+K details / staging panel) ──
const HIDDEN_KEY = 'gitsu_hidden_panels_v1';

function loadHidden(): { sidebar: boolean; right: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '{}');
    return { sidebar: raw.sidebar === true, right: raw.right === true };
  } catch {
    return { sidebar: false, right: false };
  }
}

export const [hiddenPanels, setHiddenPanels] = createSignal(loadHidden());

export function togglePanel(panel: 'sidebar' | 'right', hidden?: boolean): void {
  setHiddenPanels(prev => ({ ...prev, [panel]: hidden ?? !prev[panel] }));
  try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(hiddenPanels())); } catch {}
}
