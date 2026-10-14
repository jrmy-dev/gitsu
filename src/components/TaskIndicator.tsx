import { Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { tasks } from '../stores/taskStore';
import '../styles/lifecycle.css';

/** Status bar item for the oldest running background task (and how many others run). */
export function TaskIndicator(): JSX.Element {
  const first = () => tasks()[0];
  return (
    <Show when={first()}>
      {(t) => (
        <>
          <span class="sb-mono sb-muted sb-task" role="status" title={t().detail ?? t().label}>
            <span class="spinner sb-task-spinner" aria-hidden="true" />
            {t().label}
            <Show when={t().percent !== null}>{` ${t().percent}%`}</Show>
            <Show when={tasks().length > 1}>{` (+${tasks().length - 1})`}</Show>
          </span>
          <span class="sb-sep">·</span>
        </>
      )}
    </Show>
  );
}
