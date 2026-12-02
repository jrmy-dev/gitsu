import type { JSX } from 'solid-js';
import { Show } from 'solid-js';
import { errorMessage } from '../utils/errorHandler';

/** Inline failure of a loading resource, with a Retry button. */
export function LoadError(props: { error: unknown; fallback: string; onRetry?: () => void }): JSX.Element {
  return (
    <div class="repo-picker-error" role="alert">
      <span>{errorMessage(props.error, props.fallback)}</span>
      <Show when={props.onRetry}>
        <button class="btn-secondary repo-picker-error-btn" onClick={() => props.onRetry!()}>Retry</button>
      </Show>
    </div>
  );
}
