import type { JSX } from 'solid-js';
import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { Icon } from '../icons';
import type { ToastPosition } from '../stores/appStore';
import { toastStackOffset, type StackOffset } from '../utils/toastPlacement';

export type ToastKind = 'success' | 'error' | 'info' | 'warn';

interface ToastItem { id: string; kind: ToastKind; title: string; meta?: string; detail?: string; }

const [toasts, setToasts] = createSignal<ToastItem[]>([]);
const [leaving, setLeaving] = createSignal<ReadonlySet<string>>(new Set());
const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** Matches the .toast.leaving animation in polish.css. */
const LEAVE_MS = 160;
let stackEl: HTMLDivElement | undefined;
const [stackOffset, setStackOffset] = createSignal<StackOffset | null>(null);

/** Moves the stack off the element marked `data-toast-avoid` (the commit composer). */
function placeStack() {
  const box = document.querySelector<HTMLElement>('[data-toast-avoid]')?.getBoundingClientRect();
  const position = (document.documentElement.dataset.toastPosition ?? 'bottom-right') as ToastPosition;
  setStackOffset(toastStackOffset(
    position, box && box.width && box.height ? box : null,
    { width: window.innerWidth, height: window.innerHeight }, Math.max(280, stackEl?.offsetWidth ?? 0),
  ));
}

function motionReduced(): boolean {
  return document.documentElement.hasAttribute('data-reduce-motion')
    || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
}

/** FLIP: the remaining toasts glide into the gap instead of jumping. */
function removeWithReflow(id: string) {
  const els = stackEl ? [...stackEl.children] as HTMLElement[] : [];
  const before = new Map(els.map(el => [el, el.getBoundingClientRect().top]));
  setToasts(ts => ts.filter(t => t.id !== id));
  setLeaving(s => { const next = new Set(s); next.delete(id); return next; });
  if (motionReduced()) return;
  for (const [el, top] of before) {
    if (!el.isConnected || typeof el.animate !== 'function') continue;
    const dy = top - el.getBoundingClientRect().top;
    if (dy) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.16, 1, .3, 1)' });
  }
}

function keepToast(id: string) {
  clearTimeout(timers.get(id));
  timers.delete(id);
}

function dismissToast(id: string) {
  keepToast(id);
  if (leaving().has(id) || !toasts().some(t => t.id === id)) return;
  if (motionReduced()) { removeWithReflow(id); return; }
  setLeaving(s => new Set(s).add(id));
  setTimeout(() => removeWithReflow(id), LEAVE_MS);
}

/** `detail` (e.g. a hook's output) is shown on demand and can be copied. */
export function showToast(title: string, kind: ToastKind = 'info', meta?: string, detail?: string, durationMs?: number) {
  const id = Math.random().toString(36).slice(2);
  placeStack();
  setToasts(ts => [...ts, { id, kind, title, meta, detail }]);
  timers.set(id, setTimeout(() => dismissToast(id), durationMs ?? (detail ? 10000 : 4500)));
}

export function ToastContainer(): JSX.Element {
  onMount(() => {
    window.addEventListener('resize', placeStack);
    onCleanup(() => window.removeEventListener('resize', placeStack));
  });
  const px = (v: number | undefined) => (v === undefined ? undefined : `${v}px`);
  return (
    <div
      class="toasts"
      ref={stackEl}
      style={{ left: px(stackOffset()?.left), right: px(stackOffset()?.right), bottom: px(stackOffset()?.bottom) }}
    >
      <For each={toasts()}>{(t) => (
        <div class={`toast ${t.kind}`} classList={{ leaving: leaving().has(t.id) }} role={t.kind === 'error' ? 'alert' : 'status'}>
          <span class="ico" aria-hidden="true">
            {t.kind === 'success' ? Icon.check(11) : t.kind === 'error' ? Icon.cross(11) : t.kind === 'warn' ? '!' : 'i'}
          </span>
          <div class="toast-body">
            <span class="toast-title" title={t.title}>{t.title}</span>
            {t.meta && <span class="meta">{t.meta}</span>}
            <Show when={t.detail}>
              {/* Opening the output keeps the toast until it is dismissed. */}
              <details class="toast-detail" onToggle={e => { if (e.currentTarget.open) keepToast(t.id); }}>
                <summary>Show output</summary>
                <pre>{t.detail}</pre>
                <div class="toast-detail-actions">
                  <button type="button" onClick={() => void navigator.clipboard?.writeText(t.detail ?? '').catch(() => {})}>Copy</button>
                  <button type="button" onClick={() => dismissToast(t.id)}>Dismiss</button>
                </div>
              </details>
            </Show>
          </div>
          <button type="button" class="toast-close" aria-label="Dismiss notification" title="Dismiss" onClick={() => dismissToast(t.id)}>{Icon.cross(10)}</button>
        </div>
      )}</For>
    </div>
  );
}
