// "Find in this view": the visible file view, diff or editor registers how to open its find
// bar; the palette action and Ctrl/⌘+F reach the one that has the focus (or the latest).

export interface Finder {
  open: () => void;
  /** Element the finder lives in, to pick the one holding the focus. */
  root: () => HTMLElement | undefined;
}

const finders: Finder[] = [];

export function registerFinder(f: Finder): () => void {
  finders.push(f);
  return () => {
    const i = finders.lastIndexOf(f);
    if (i >= 0) finders.splice(i, 1);
  };
}

export function hasFinder(): boolean {
  return finders.length > 0;
}

// Rows are not focusable: the last click tells which view the user is looking at.
let lastPointerTarget: EventTarget | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', e => { lastPointerTarget = e.target; }, true);
}

function holder(): Finder | undefined {
  const nodes = [document.activeElement, lastPointerTarget].filter((n): n is Node => n instanceof Node);
  for (const n of nodes) {
    const f = [...finders].reverse().find(x => x.root()?.contains(n));
    if (f) return f;
  }
  return undefined;
}

/**
 * Opens the find bar of the view the user is working in (focus or last click); false when
 * none, so Ctrl/⌘+F can fall back to its other meaning (the commit graph filter).
 */
export function openFindInFocus(): boolean {
  const f = holder();
  if (!f) return false;
  f.open();
  return true;
}

/** Opens the find bar of the view holding the focus, else the most recently shown one. */
export function openFind(): boolean {
  if (!finders.length) return false;
  (holder() ?? finders[finders.length - 1]).open();
  return true;
}
