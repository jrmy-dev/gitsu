// Keyboard / focus helpers shared by modals, menus and the sidebar tree.

const TABBABLE = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type=hidden])',
  'select:not([disabled])', 'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])',
].join(',');

const FIELDS = 'input:not([type=hidden]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly]), select:not([disabled])';

/** Pure index arithmetic for list navigation; -1 when the key is not a navigation key. */
export function nextIndex(current: number, count: number, key: string, wrap = true): number {
  if (count <= 0) return -1;
  switch (key) {
    case 'ArrowDown': return current < 0 ? 0 : current + 1 < count ? current + 1 : wrap ? 0 : count - 1;
    case 'ArrowUp':   return current < 0 ? count - 1 : current > 0 ? current - 1 : wrap ? count - 1 : 0;
    case 'Home':      return 0;
    case 'End':       return count - 1;
    default:          return -1;
  }
}

/** The ContextMenu key or Shift+F10: the keyboard equivalents of a right click. */
export function isContextMenuKey(e: KeyboardEvent): boolean {
  return e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10');
}

function visible(el: HTMLElement): boolean {
  return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
}

export function tabbables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(visible);
}

/** Keeps Tab / Shift+Tab inside `root`. Returns true when it moved focus itself. */
export function trapTab(e: KeyboardEvent, root: HTMLElement): boolean {
  if (e.key !== 'Tab') return false;
  const items = tabbables(root);
  if (!items.length) { e.preventDefault(); root.focus(); return true; }
  const first = items[0]!, last = items[items.length - 1]!;
  const active = document.activeElement as HTMLElement | null;
  const inside = !!active && root.contains(active);
  if (e.shiftKey && (active === first || !inside)) { e.preventDefault(); last.focus(); return true; }
  if (!e.shiftKey && (active === last || !inside)) { e.preventDefault(); first.focus(); return true; }
  return false;
}

const NAV_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

function quietFocus(el: HTMLElement): void {
  el.setAttribute('data-focus-quiet', '');
  const release = (e?: Event) => {
    if (e instanceof KeyboardEvent && !NAV_KEYS.has(e.key)) return;
    el.removeAttribute('data-focus-quiet');
    document.removeEventListener('keydown', release, true);
    el.removeEventListener('blur', release);
  };
  document.addEventListener('keydown', release, true);
  el.addEventListener('blur', release);
}

/**
 * Dialog focus management: remembers the element focused before opening, moves focus
 * into the dialog (first field, else first button, else the frame itself), traps Tab and
 * restores the previous focus on dispose. Call from onMount; pass the returned function
 * to onCleanup.
 */
export function setupDialogFocus(root: HTMLElement, initial?: () => HTMLElement | null | undefined): () => void {
  const previous = document.activeElement as HTMLElement | null;
  if (!root.hasAttribute('tabindex')) root.tabIndex = -1;
  queueMicrotask(() => {
    if (root.contains(document.activeElement)) return;
    const target = initial?.()
      ?? root.querySelector<HTMLElement>('[autofocus]')
      ?? root.querySelector<HTMLElement>(FIELDS)
      ?? tabbables(root).find(el => !el.classList.contains('modal-close-btn'))
      ?? root;
    target.focus();
    if (target instanceof HTMLInputElement && target.type === 'text') {
      // Only rename-style prompts pre-select; elsewhere a prefilled value (URL, path) is left unhighlighted.
      if (target.hasAttribute('data-select') || target.closest('.confirm-dialog')) target.select();
      else target.setSelectionRange(target.value.length, target.value.length);
    } else if (target instanceof HTMLButtonElement) {
      // A script-focused button shows no ring until the user starts navigating with the keyboard.
      quietFocus(target);
    }
  });
  const onKey = (e: KeyboardEvent) => {
    // Only the topmost dialog traps: a confirm opened over a modal owns the keyboard.
    if (e.defaultPrevented || !root.isConnected) return;
    const top = [...document.querySelectorAll('[aria-modal="true"]')].pop();
    if (top && top !== root && !root.contains(top)) return;
    trapTab(e, root);
  };
  document.addEventListener('keydown', onKey);
  return () => {
    document.removeEventListener('keydown', onKey);
    if (previous && previous.isConnected && typeof previous.focus === 'function') {
      queueMicrotask(() => previous.focus({ preventScroll: true }));
    }
  };
}

/** Enabled menu items of a role="menu" container, in DOM order. */
export function menuItems(menu: HTMLElement): HTMLElement[] {
  return [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled]), .gmenu-item:not([disabled])')]
    .filter((el, i, all) => all.indexOf(el) === i);
}

/** Arrow / Home / End navigation inside a menu. Returns true when the key was handled. */
export function handleMenuKey(e: KeyboardEvent, menu: HTMLElement): boolean {
  const items = menuItems(menu);
  const cur = items.indexOf(document.activeElement as HTMLElement);
  const idx = nextIndex(cur, items.length, e.key);
  if (idx < 0) return false;
  e.preventDefault();
  items[idx]?.focus();
  return true;
}

export function focusFirstMenuItem(menu: HTMLElement): void {
  menuItems(menu)[0]?.focus({ preventScroll: true });
}

/** Viewport point under the bottom-left of an element: where a keyboard-opened menu appears. */
export function menuPointFor(el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + Math.min(24, r.width / 2)), y: Math.round(r.bottom) };
}
