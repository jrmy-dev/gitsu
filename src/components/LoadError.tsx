import type { JSX } from 'solid-js';
import { Show } from 'solid-js';
import { errorMessage } from '../utils/errorHandler';
import { Icon } from '../icons';

/**
 * Inline failure of a loading resource, with a Retry button. Only the icon carries the danger colour.
 * `title` makes it a centred block for panes where the error replaces the whole content: the title says what failed,
 * `hint` (optional) says what to do in one human sentence, and the raw message waits under "Technical details".
 */
export function LoadError(props: { error: unknown; fallback: string; onRetry?: () => void; title?: string; hint?: JSX.Element }): JSX.Element {
  // Backend messages often start lowercase ("tag not found: …"); shown alone they read as a sentence.
  const message = () => {
    const msg = errorMessage(props.error, props.fallback);
    // Command names (ssh-add, gpg, git) and leading paths or identifiers (src/a.ts, index.lock) keep their case.
    return /^(git|gpg|gpgsm|ssh|ssh-add|ssh-keygen|git-lfs)\b/.test(msg) || /^[^\s:]*[\/\\._]/.test(msg)
      ? msg : msg.charAt(0).toUpperCase() + msg.slice(1);
  };
  const retry = () => (
    <Show when={props.onRetry}>
      <button class="btn-secondary load-error-btn" onClick={() => props.onRetry!()}>Retry</button>
    </Show>
  );
  return (
    <Show when={props.title} fallback={
      <div class="load-error" role="alert">
        {/* A warning, not a cross: × reads as "close". */}
        <span class="load-error-icon" aria-hidden="true">{Icon.warning(14)}</span>
        {/* A load-error line is a sentence (field errors stay labels): close it when the message lacks end punctuation. */}
        <span class="load-error-text">{/[\p{L}\p{N}]$/u.test(message()) ? `${message()}.` : message()}</span>
        {retry()}
      </div>
    }>
      {/* A titled error is a block with no icon: the title already says it failed, and Retry sits under the details. */}
      <div class="load-error load-error-block" role="alert">
        <div class="load-error-body">
          <div class="load-error-title">{props.title}</div>
          <Show when={props.hint}><div class="load-error-hint">{props.hint}</div></Show>
          {/* An empty error falls back to the title's own words: no disclosure that would only repeat them. */}
          <Show when={message() !== props.fallback}>
            <details class="load-error-details">
              <summary><span class="load-error-chev" aria-hidden="true">{Icon.chev(10, 'right')}</span>Technical details</summary>
              <pre class="load-error-text">{message()}</pre>
            </details>
          </Show>
          {retry()}
        </div>
      </div>
    </Show>
  );
}
