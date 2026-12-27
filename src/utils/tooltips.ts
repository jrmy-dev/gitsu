// One tooltip for the whole app. Every `title` attribute, written by any component, becomes `data-tip` and is shown
// in the app's own bubble: a native title tooltip cannot be styled, ignores keyboard focus and cannot be dismissed
// with Escape (WCAG 1.4.13). Toolbar buttons use it too, through `data-tip` (with `\n` lines) and `data-tip-kbd`.

const SHOW_DELAY_MS = 400;
/** Time to cross the gap between a trigger and its bubble without losing it (the bubble is hoverable). */
const HIDE_GRACE_MS = 150;
const GAP = 8;
const EDGE = 8;
const TIP_ID = 'app-tooltip';
/** Which accessible attribute the migration wrote, so a later title change updates it instead of leaving it stale. */
const OWNED = 'data-tip-aria';

let bubble: HTMLDivElement | null = null;
let trigger: HTMLElement | null = null;
let pending: HTMLElement | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let hideTimer: ReturnType<typeof setTimeout> | undefined;
let prevDescribedBy: string | null = null;
/** The trigger got aria-describedby from show(), so hide() restores it. */
let described = false;
let frame = 0;
let lastPoint: { x: number; y: number; target: EventTarget | null } | null = null;

function skipped(el: Element): boolean {
  return el.tagName === 'IFRAME';
}

/** A field with a <label>, an image with alt text or an explicit ARIA name: the title must not replace that name. */
function hasOwnName(el: Element): boolean {
  if (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') || el.hasAttribute('alt')) return true;
  const labels = (el as HTMLInputElement).labels;
  return (!!labels && labels.length > 0) || !!el.closest('label');
}

const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']);

// A text field matches :focus-visible even after a click: a tip there would cover what is being typed.
function isTextEntry(el: HTMLElement): boolean {
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(el.type);
  return el.isContentEditable;
}

function clearTip(el: Element) {
  el.removeAttribute('data-tip');
  const owned = el.getAttribute(OWNED);
  if (owned === 'label') el.removeAttribute('aria-label');
  if (owned === 'description') el.removeAttribute('aria-description');
  el.removeAttribute(OWNED);
  if (el === trigger) hide();
}

/** Moves `title` to `data-tip` and gives an icon-only control its name, or another control a description. */
export function migrateTitle(el: Element): void {
  const text = el.getAttribute('title');
  if (text === null || skipped(el)) return;
  el.removeAttribute('title');
  if (!text.trim()) { clearTip(el); return; }
  el.setAttribute('data-tip', text);
  const visible = (el.textContent ?? '').trim();
  const owned = el.getAttribute(OWNED);
  if (owned === 'label' || (!owned && !visible && !hasOwnName(el))) {
    el.setAttribute('aria-label', text);
    el.setAttribute(OWNED, 'label');
  } else if (owned === 'description'
    || (!owned && !el.hasAttribute('aria-description') && text.trim() !== visible && el.getAttribute('aria-label') !== text)) {
    el.setAttribute('aria-description', text);
    el.setAttribute(OWNED, 'description');
  }
  if (trigger && el === trigger && bubble) { fill(bubble, el); place(trigger); }
}

/** First `data-tip` line as the label, further lines as reasons, then the shortcut from `data-tip-kbd`. */
function fill(tip: HTMLElement, el: Element) {
  const [first, ...rest] = (el.getAttribute('data-tip') ?? '').split('\n');
  // The text sits in one inline box: the bubble is a flex row, which would put each reason beside the label.
  const text = document.createElement('span');
  text.textContent = first;
  for (const line of rest) {
    const span = document.createElement('span');
    span.className = 'toolbar-tooltip-reason';
    span.textContent = line;
    text.appendChild(span);
  }
  tip.replaceChildren(text);
  const kbd = el.getAttribute('data-tip-kbd');
  if (kbd) {
    const span = document.createElement('span');
    span.className = 'tooltip-kbd';
    span.textContent = kbd;
    tip.appendChild(span);
  }
}

function sweep(root: ParentNode) {
  if (root instanceof Element && root.hasAttribute('title')) migrateTitle(root);
  for (const el of root.querySelectorAll('[title]')) migrateTitle(el);
}

function ensureBubble(): HTMLDivElement {
  if (bubble) return bubble;
  bubble = document.createElement('div');
  bubble.className = 'toolbar-tooltip app-tooltip';
  bubble.id = TIP_ID;
  bubble.setAttribute('role', 'tooltip');
  return bubble;
}

function place(el: HTMLElement) {
  if (!bubble) return;
  // Measured from the origin: left at the previous spot (a right-edge tip) would shrink a wrapping bubble.
  bubble.style.left = '0px';
  bubble.style.top = '0px';
  const r = el.getBoundingClientRect();
  const b = bubble.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(EDGE, Math.min(r.left + r.width / 2 - b.width / 2, vw - b.width - EDGE));
  let top = r.bottom + GAP;
  if (top + b.height > vh - EDGE && r.top - GAP - b.height >= EDGE) top = r.top - GAP - b.height;
  bubble.style.left = `${Math.round(left)}px`;
  bubble.style.top = `${Math.round(top)}px`;
}

function show(el: HTMLElement) {
  cancelPending();
  const text = el.getAttribute('data-tip');
  if (!text || !el.isConnected) return;
  // Opt-in for clipped labels: the tip only repeats the text, so it is noise when nothing is cut off.
  if (el.hasAttribute('data-tip-truncated') && el.scrollWidth <= el.clientWidth) return;
  if (trigger && trigger !== el) hide();
  const tip = ensureBubble();
  fill(tip, el);
  if (!tip.isConnected) document.body.appendChild(tip);
  if (trigger !== el) {
    trigger = el;
    // Only a control focus can reach is described, and not when its name or description already is this text
    // (migrated from its title, or set beside the data-tip): a reader would hear the same words twice.
    const owned = el.getAttribute(OWNED);
    described = el.tabIndex >= 0 && owned !== 'label' && owned !== 'description'
      && el.getAttribute('aria-label') !== text && el.getAttribute('aria-description') !== text;
    prevDescribedBy = el.getAttribute('aria-describedby');
    if (described) el.setAttribute('aria-describedby', prevDescribedBy ? `${prevDescribedBy} ${TIP_ID}` : TIP_ID);
  }
  place(el);
}

function cancelPending() {
  clearTimeout(timer);
  timer = undefined;
  pending = null;
}

function cancelHide() {
  clearTimeout(hideTimer);
  hideTimer = undefined;
}

function hide() {
  cancelPending();
  cancelHide();
  if (trigger && described) {
    if (prevDescribedBy) trigger.setAttribute('aria-describedby', prevDescribedBy);
    else trigger.removeAttribute('aria-describedby');
  }
  trigger = null;
  prevDescribedBy = null;
  described = false;
  bubble?.remove();
}

function schedule(el: HTMLElement) {
  if (pending === el || trigger === el) return;
  cancelPending();
  pending = el;
  timer = setTimeout(() => { const t = pending; pending = null; if (t) show(t); }, SHOW_DELAY_MS);
}

function tipAt(target: EventTarget | null, x: number, y: number): HTMLElement | null {
  const direct = target instanceof Element ? target.closest<HTMLElement>('[data-tip]') : null;
  if (direct) return direct;
  // A disabled button gets no pointer events in Chromium: hit-test the point to still explain why it is disabled.
  const hit = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null;
  return hit?.closest<HTMLElement>('[data-tip]') ?? null;
}

function onPointer(target: EventTarget | null, x: number, y: number) {
  if (bubble?.isConnected && target instanceof Node && bubble.contains(target)) { cancelPending(); cancelHide(); return; }
  const el = tipAt(target, x, y);
  if (el && el === trigger) { cancelPending(); cancelHide(); return; }
  if (el) { if (trigger) hide(); schedule(el); return; }
  cancelPending();
  if (trigger && !hideTimer) hideTimer = setTimeout(hide, HIDE_GRACE_MS);
}

function onPointerMove(e: PointerEvent) {
  // A held button means a press or a drag, never a hover.
  if (e.buttons !== 0) return;
  lastPoint = { x: e.clientX, y: e.clientY, target: e.target };
  if (frame) return;
  const run = () => { frame = 0; if (lastPoint) onPointer(lastPoint.target, lastPoint.x, lastPoint.y); };
  if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(run); else run();
}

function onFocusIn(e: FocusEvent) {
  const t = e.target;
  if (!(t instanceof HTMLElement)) return;
  let keyboard = false;
  try { keyboard = t.matches(':focus-visible'); } catch { keyboard = false; }
  const el = keyboard && !isTextEntry(t) ? t.closest<HTMLElement>('[data-tip]') : null;
  if (el) show(el); else if (trigger) hide();
}

function onFocusOut(e: FocusEvent) {
  if (trigger && e.target instanceof Node && trigger.contains(e.target)) hide();
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !trigger) return;
  // The dialog or menu under the tooltip stays open: this Escape only dismisses the tooltip (as ToolbarBtn does).
  e.stopPropagation();
  hide();
}

function onMouseOut(e: MouseEvent) {
  if (!e.relatedTarget) hide();
}

function onAnyHide() { hide(); }

/** Starts the manager once (from index.tsx); returns a disposer for tests. */
export function initTooltips(): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return () => {};
  sweep(document.body);
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') {
        if (r.attributeName !== 'title') {
          // A trigger that writes `data-tip` itself (toolbar reason) changed while its bubble is open.
          if (r.target === trigger && bubble) { fill(bubble, trigger); place(trigger); }
        } else if (r.target instanceof Element) migrateTitle(r.target);
      } else {
        for (const n of r.addedNodes) if (n instanceof Element) sweep(n);
      }
    }
    if (trigger && !trigger.isConnected) hide();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['title', 'data-tip', 'data-tip-kbd'] });

  // Solid removes a title that became undefined; with the attribute already moved, no mutation would say so.
  const nativeRemove = Element.prototype.removeAttribute;
  Element.prototype.removeAttribute = function (this: Element, name: string) {
    if (name === 'title' && !this.hasAttribute('title') && this.hasAttribute('data-tip')) clearTip(this);
    return nativeRemove.call(this, name);
  };

  const opts = { capture: true, passive: true } as const;
  document.addEventListener('pointermove', onPointerMove, opts);
  document.addEventListener('pointerover', onPointerMove as EventListener, opts);
  document.addEventListener('pointerdown', onAnyHide, opts);
  document.addEventListener('dragstart', onAnyHide, opts);
  document.addEventListener('scroll', onAnyHide, opts);
  document.addEventListener('wheel', onAnyHide, opts);
  document.addEventListener('mouseout', onMouseOut, opts);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('blur', onAnyHide);

  return () => {
    observer.disconnect();
    Element.prototype.removeAttribute = nativeRemove;
    document.removeEventListener('pointermove', onPointerMove, opts);
    document.removeEventListener('pointerover', onPointerMove as EventListener, opts);
    document.removeEventListener('pointerdown', onAnyHide, opts);
  document.removeEventListener('dragstart', onAnyHide, opts);
    document.removeEventListener('scroll', onAnyHide, opts);
    document.removeEventListener('wheel', onAnyHide, opts);
    document.removeEventListener('mouseout', onMouseOut, opts);
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('focusout', onFocusOut, true);
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('blur', onAnyHide);
    if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    frame = 0;
    hide();
    bubble = null;
  };
}
