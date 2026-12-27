import { Show, createMemo } from 'solid-js';
import type { JSX } from 'solid-js';
import { tasks } from '../stores/taskStore';
import '../styles/lifecycle.css';

/** Status bar item for the oldest running background task (and how many others run). */
export function TaskIndicator(): JSX.Element {
  const first = () => tasks()[0];
  // A live region must exist before its text changes, so it lives outside the <Show>;
  // percent is rounded to tens so a screen reader is not flooded with every step.
  const announcement = createMemo(() => {
    const t = first();
    if (!t) return '';
    return t.percent !== null ? `${t.label} ${Math.floor(t.percent / 10) * 10}%` : t.label;
  });
  return (
    <>
    <span class="sr-only" role="status">{announcement()}</span>
    <Show when={first()}>
      {(t) => (
        <>
          <span
            class="sb-mono sb-muted sb-task"
            role={t().percent !== null ? 'progressbar' : undefined}
            aria-label={t().percent !== null ? t().label : undefined}
            aria-valuenow={t().percent ?? undefined}
            aria-valuemin={t().percent !== null ? 0 : undefined}
            aria-valuemax={t().percent !== null ? 100 : undefined}
            title={t().detail ?? t().label}
          >
            <span class="spinner sb-task-spinner" aria-hidden="true" />
            {t().label}
            <Show when={t().percent !== null}>{` ${t().percent}%`}</Show>
            <Show when={tasks().length > 1}>{` (+${tasks().length - 1})`}</Show>
          </span>
          <span class="sb-sep">·</span>
        </>
      )}
    </Show>
    </>
  );
}
