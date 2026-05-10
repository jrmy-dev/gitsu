import type { JSX } from 'solid-js';
import { createSignal, For } from 'solid-js';
import { Icon } from '../icons';

export type ToastKind = 'success' | 'error' | 'info' | 'warn';

interface ToastItem { id: string; kind: ToastKind; title: string; meta?: string; }

const [toasts, setToasts] = createSignal<ToastItem[]>([]);

export function showToast(title: string, kind: ToastKind = 'info', meta?: string) {
  const id = Math.random().toString(36).slice(2);
  setToasts(ts => [...ts, { id, kind, title, meta }]);
  setTimeout(() => setToasts(ts => ts.filter(t => t.id !== id)), 4500);
}

export function ToastContainer(): JSX.Element {
  return (
    <div class="toasts">
      <For each={toasts()}>{(t) => (
        <div class={`toast ${t.kind}`}>
          <span class="ico">
            {t.kind === 'success' ? Icon.check(11) : t.kind === 'error' ? Icon.cross(11) : '!'}
          </span>
          <div style={{ display: "flex", "flex-direction": "column", "line-height": "1.35" }}>
            <span>{t.title}</span>
            {t.meta && <span class="meta">{t.meta}</span>}
          </div>
        </div>
      )}</For>
    </div>
  );
}
