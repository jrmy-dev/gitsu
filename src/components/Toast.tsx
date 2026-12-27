import type { JSX } from 'solid-js';
import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { Icon } from '../icons';
import type { ToastPosition } from '../stores/appStore';
import { toastStackOffset, toastStackOverModal, type StackOffset } from '../utils/toastPlacement';
import { motionReduced } from '../utils/motion';

export type ToastKind = 'success' | 'error' | 'info' | 'warn';

/** At most one follow-up per toast (Pull after a rejected push, Retry after a failed fetch). */
export interface ToastAction { label: string; run: () => void }
export interface ToastOptions { action?: ToastAction; /** The meta is an id or a ref: shown in the code font. */ metaMono?: boolean }

interface ToastItem { id: string; kind: ToastKind; title: string; meta?: string; detail?: string; action?: ToastAction; metaMono?: boolean; /** What its live region was given. */ spoken: string; }

const [toasts, setToasts] = createSignal<ToastItem[]>([]);
const [leaving, setLeaving] = createSignal<ReadonlySet<string>>(new Set());
/** Auto-dismiss timers; `remaining` lets a paused timer resume where it stopped. */
const timers = new Map<string, { handle?: ReturnType<typeof setTimeout>; remaining: number; startedAt: number }>();
let paused = false;
/** Matches the .toast.leaving animation in polish.css. */
const LEAVE_MS = 160;
let stackEl: HTMLDivElement | undefined;
const [stackOffset, setStackOffset] = createSignal<StackOffset | null>(null);

/** Screen readers hear each toast once: errors (with their meta) from an assertive region, the rest by title from a polite one.
    The visible stack is not a live region, which also kept its buttons out of the announcement. */
const [lastErrorTitle, setLastErrorTitle] = createSignal('');
const [lastStatusTitle, setLastStatusTitle] = createSignal('');
const pending = { error: '', status: '' };

/** A live region ignores a write that leaves its text unchanged: clear it first so a repeated message is read again.
    The deferred write reads the latest title, so a newer message or a dismissal in the same tick is not overwritten. */
function announce(kind: 'error' | 'status', title: string) {
  const [read, write] = kind === 'error' ? [lastErrorTitle, setLastErrorTitle] : [lastStatusTitle, setLastStatusTitle];
  pending[kind] = title;
  if (read() !== title) { write(title); return; }
  write('');
  queueMicrotask(() => write(pending[kind]));
}

/** Moves the stack off the element marked `data-toast-avoid` (the commit composer) and the update banner;
    over a modal, above the topmost dialog's buttons instead (the composer is behind the backdrop then). */
function placeStack() {
  const position = (document.documentElement.dataset.toastPosition ?? 'bottom-right') as ToastPosition;
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  if (document.querySelector('.modal-backdrop')) {
    const footers = document.querySelectorAll<HTMLElement>('.modal-footer, .confirm-actions');
    setStackOffset(toastStackOverModal(position, footers.length ? footers[footers.length - 1].getBoundingClientRect() : null, viewport));
    return;
  }
  const box = document.querySelector<HTMLElement>('[data-toast-avoid]')?.getBoundingClientRect();
  const banner = document.querySelector<HTMLElement>('.update-banner')?.getBoundingClientRect().height ?? 0;
  setStackOffset(toastStackOffset(
    position, box && box.width && box.height ? box : null,
    viewport, Math.max(280, stackEl?.offsetWidth ?? 0), banner,
  ));
}

/** FLIP: the remaining toasts glide into the gap instead of jumping. */
function removeWithReflow(id: string) {
  const els = stackEl ? [...stackEl.children] as HTMLElement[] : [];
  const before = new Map(els.map(el => [el, el.getBoundingClientRect().top]));
  const gone = toasts().find(t => t.id === id);
  setToasts(ts => ts.filter(t => t.id !== id));
  // A dismissed toast must not stay readable in its live region for the browse cursor, even while others remain.
  if (!toasts().some(t => t.kind === 'error') || (gone && lastErrorTitle() === gone.spoken)) { pending.error = ''; setLastErrorTitle(''); }
  if (!toasts().some(t => t.kind !== 'error') || (gone && lastStatusTitle() === gone.spoken)) { pending.status = ''; setLastStatusTitle(''); }
  setLeaving(s => { const next = new Set(s); next.delete(id); return next; });
  if (motionReduced()) return;
  for (const [el, top] of before) {
    if (!el.isConnected || typeof el.animate !== 'function') continue;
    const dy = top - el.getBoundingClientRect().top;
    if (dy) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.16, 1, .3, 1)' });
  }
}

function keepToast(id: string) {
  clearTimeout(timers.get(id)?.handle);
  timers.delete(id);
}

function startTimer(id: string) {
  const t = timers.get(id);
  if (!t) return;
  t.startedAt = Date.now();
  t.handle = setTimeout(() => dismissToast(id), t.remaining);
}

// Reading a toast (pointer over it or focus inside) must not race its timer (WCAG 2.2.1).
function pauseTimers() {
  if (paused) return;
  paused = true;
  for (const t of timers.values()) {
    clearTimeout(t.handle);
    t.handle = undefined;
    t.remaining = Math.max(1000, t.remaining - (Date.now() - t.startedAt));
  }
}

function resumeTimers() {
  if (!paused) return;
  paused = false;
  for (const id of timers.keys()) startTimer(id);
}

function dismissToast(id: string) {
  keepToast(id);
  if (leaving().has(id) || !toasts().some(t => t.id === id)) return;
  if (motionReduced()) { removeWithReflow(id); return; }
  setLeaving(s => new Set(s).add(id));
  setTimeout(() => removeWithReflow(id), LEAVE_MS);
}

/** `detail` (e.g. a hook's output) is shown on demand and can be copied. Errors stay until dismissed. */
export function showToast(title: string, kind: ToastKind = 'info', meta?: string, detail?: string, durationMs?: number, opts: ToastOptions = {}) {
  const id = Math.random().toString(36).slice(2);
  placeStack();
  // An error is read with its cause, and told where its follow-up waits (the region itself holds no button).
  const parts = kind === 'error' ? [title, meta, opts.action && `${opts.action.label} is available in the notifications`].filter((p): p is string => !!p) : [title];
  const spoken = parts.length === 1 ? title : parts.map(p => (/[.!?]$/.test(p) ? p : `${p}.`)).join(' ');
  setToasts(ts => [...ts, { id, kind, title, meta, detail, action: opts.action, metaMono: opts.metaMono, spoken }]);
  if (kind === 'error') {
    announce('error', spoken);
    return;
  }
  announce('status', title);
  timers.set(id, { remaining: durationMs ?? (detail ? 10000 : 4500), startedAt: Date.now() });
  if (!paused) startTimer(id);
}

export function ToastContainer(): JSX.Element {
  onMount(() => {
    window.addEventListener('resize', placeStack);
    onCleanup(() => window.removeEventListener('resize', placeStack));
  });
  const px = (v: number | undefined) => (v === undefined ? undefined : `${v}px`);
  return (
    <>
    {/* The stack itself is not live: the two regions below announce titles. */}
    <div
      class="toasts"
      ref={stackEl}
      role="region"
      aria-label="Notifications"
      style={{ left: px(stackOffset()?.left), right: px(stackOffset()?.right), bottom: px(stackOffset()?.bottom) }}
      onMouseEnter={pauseTimers}
      onMouseLeave={() => { if (!stackEl?.contains(document.activeElement)) resumeTimers(); }}
      onFocusIn={pauseTimers}
      onFocusOut={(e) => { if (!stackEl?.contains(e.relatedTarget as Node | null) && !stackEl?.matches(':hover')) resumeTimers(); }}
    >
      <For each={toasts()}>{(t) => (
        <div class={`toast ${t.kind}`} classList={{ leaving: leaving().has(t.id) }}>
          <span class="ico" aria-hidden="true">
            {t.kind === 'success' ? Icon.check(16) : t.kind === 'error' ? Icon.cross(16) : t.kind === 'warn' ? Icon.warning(16) : Icon.info(16)}
          </span>
          <div class="toast-body">
            <span class="toast-title" title={t.title}>{t.title}</span>
            {t.meta && <span class="meta" classList={{ mono: !!t.metaMono }} title={t.meta}>{t.meta}</span>}
            {/* One row under the text: the disclosure on the left, the follow-up as a button on the right. */}
            <Show when={t.detail || t.action}>
            <div class="toast-foot">
            <Show when={t.detail}>
              {/* Opening the output keeps the toast until it is dismissed. */}
              <details class="toast-detail" onToggle={e => { if (e.currentTarget.open) keepToast(t.id); }}>
                <summary><span class="toast-detail-chev" aria-hidden="true">{Icon.chev(10, 'right')}</span><span class="toast-show">Show output</span><span class="toast-hide">Hide output</span></summary>
                {/* The copy control sits over the output's corner (as in the Activity panel) instead of a row of its own. */}
                <div class="toast-detail-output">
                  <pre>{t.detail}</pre>
                  <button type="button" class="output-copy" aria-label="Copy output" data-tip="Copy output"
                    onClick={() => void navigator.clipboard?.writeText(t.detail ?? '').catch(() => {})}>{Icon.copy(12)}</button>
                </div>
              </details>
            </Show>
            <Show when={t.action}>{(a) => (
              <button type="button" class="toast-action" onClick={() => { dismissToast(t.id); a().run(); }}>{a().label}</button>
            )}</Show>
            </div>
            </Show>
          </div>
          <button type="button" class="toast-close" aria-label="Dismiss notification" title="Dismiss" onClick={() => dismissToast(t.id)}>{Icon.cross(10)}</button>
        </div>
      )}</For>
    </div>
    {/* A live region only announces content added after it exists, so both are always rendered. */}
    <div class="sr-only" role="status">{lastStatusTitle()}</div>
    <div class="sr-only" role="alert">{lastErrorTitle()}</div>
    </>
  );
}
