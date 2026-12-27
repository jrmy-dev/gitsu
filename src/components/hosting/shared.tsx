// Building blocks shared by the pull request view, issues and the launchpad.
import { createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { externalHref, renderMarkdown } from '../../utils/markdown';
import { openExternal } from '../../utils/external';
import { friendlyError, statusClass, statusLabel } from '../../utils/hosting';
import { exactDate, formatDate } from '../../utils/dateFormat';
import { hasSuggestion, splitSuggestions, type Suggestion } from '../../utils/suggestions';
import type { StatusState } from '../../types';
import { Icon } from '../../icons';
import { AuthorAvatar } from '../graph/AuthorAvatar';
import '../../styles/fileviews.css';
import '../../styles/hosting.css';

/** Sanitized Markdown (see utils/markdown.ts); links open in the browser. */
export function MarkdownBody(props: { source: string | null | undefined; empty?: string }): JSX.Element {
  const onClick = (e: MouseEvent) => {
    const a = (e.target as HTMLElement | null)?.closest?.('a');
    if (!a) return;
    e.preventDefault();
    const url = externalHref(a.getAttribute('href'));
    if (url) void openExternal(url);
  };
  return (
    <Show when={(props.source ?? '').trim()} fallback={<p class="hx-empty">{props.empty ?? 'No description.'}</p>}>
      {/* innerHTML is safe here: renderMarkdown sanitizes with DOMPurify. */}
      <div class="md-preview hx-md" onClick={onClick} innerHTML={renderMarkdown(props.source ?? '')} />
    </Show>
  );
}

export function StatusDot(props: { state: StatusState | null | undefined; title?: string }): JSX.Element {
  return <span class={`hx-status hx-status-${statusClass(props.state)}`} role="img" title={props.title ?? statusLabel(props.state)} aria-label={props.title ?? statusLabel(props.state)} />;
}

export function Chips(props: { items: string[]; kind?: string }): JSX.Element {
  return (
    <span class="hx-chips">
      <For each={props.items}>{(i) => <span class={`hx-chip ${props.kind ?? ''}`}>{i}</span>}</For>
    </span>
  );
}

/** `suggestion` renders a ```suggestion block of the comment (review threads only). */
export function CommentItem(props: { author: string; body: string; createdAt: number; suggestion?: (s: Suggestion) => JSX.Element }): JSX.Element {
  return (
    <div class="hx-comment">
      <div class="hx-comment-head">
        {/* Logins only (no email): the avatar is generated locally from the name, never fetched. */}
        <AuthorAvatar name={props.author || '?'} email="" size={18} />
        <span class="hx-comment-author">{props.author || 'unknown'}</span>
        <Show when={props.createdAt}><span class="hx-dim" title={exactDate(props.createdAt)}>· {formatDate(props.createdAt)}</span></Show>
      </div>
      <Show when={props.suggestion && hasSuggestion(props.body)} fallback={<MarkdownBody source={props.body} empty="(empty)" />}>
        <For each={splitSuggestions(props.body)}>
          {(part) => part.kind === 'text' ? <MarkdownBody source={part.text} /> : props.suggestion!(part.suggestion)}
        </For>
      </Show>
    </div>
  );
}

/** A textarea with a send button; Ctrl/⌘+Enter sends. Clears itself once `onSend` resolves true. */
export function ReplyBox(props: { placeholder: string; label: string; onSend: (body: string) => Promise<boolean>; compact?: boolean }): JSX.Element {
  const [body, setBody] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const send = async () => {
    if (!body().trim() || busy()) return;
    setBusy(true);
    try {
      if (await props.onSend(body().trim())) setBody('');
    } finally {
      setBusy(false);
    }
  };
  // A compact reply under each review thread stays one line until it is used: an open editor per thread was noise.
  const [focused, setFocused] = createSignal(false);
  const expanded = () => !props.compact || focused() || !!body() || busy();
  return (
    <div class="hx-reply" classList={{ compact: !!props.compact, expanded: expanded() }}>
      <textarea
        class="form-input"
        rows={props.compact ? (expanded() ? 4 : 1) : 3}
        placeholder={props.placeholder}
        aria-label={props.label}
        value={body()}
        onInput={e => setBody(e.currentTarget.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); void send(); } }}
      />
      <Show when={expanded()}>
        {/* mousedown keeps the textarea focused, so the click that sends is not lost to the collapse on blur. */}
        <button class="btn-secondary" disabled={busy() || !body().trim()} onMouseDown={e => e.preventDefault()} onClick={send}>{busy() ? 'Sending…' : props.label}</button>
      </Show>
    </div>
  );
}

/** Empty / not-connected / error state: a title, a hint and the actions that get the user out of it. */
export function StateNotice(props: { title: string; text?: string; detail?: string; tone?: 'error' | 'warn'; icon?: JSX.Element; children?: JSX.Element }): JSX.Element {
  // A footnote that the title or the text already says is left out: it read as the same sentence twice.
  const footnote = () => {
    const d = props.detail?.trim() ?? '';
    return d && !`${props.title} ${props.text ?? ''}`.toLowerCase().includes(d.toLowerCase()) ? d : '';
  };
  return (
    <div class="hx-notice" classList={{ error: props.tone === 'error', warn: props.tone === 'warn' }} role={props.tone ? 'alert' : 'status'}>
      <Show when={props.icon}><span class="hx-notice-icon" aria-hidden="true">{props.icon}</span></Show>
      <p class="hx-notice-title">{props.title}</p>
      <Show when={props.text}><p class="hx-notice-text">{props.text}</p></Show>
      <Show when={footnote()}><p class="hx-notice-detail">{footnote()}</p></Show>
      <Show when={props.children}><div class="hx-notice-actions">{props.children}</div></Show>
    </div>
  );
}

/** A failed request: friendly title, raw message as secondary detail, retry and (when useful) reconnect. */
export function ErrorNotice(props: { message: string; onRetry?: () => void; onReconnect?: () => void; heading?: string }): JSX.Element {
  const f = () => friendlyError(props.message);
  // Under a heading the unclassified title would only add "Something went wrong": the detail says it once.
  const text = () => props.heading
    ? (f().title === 'Something went wrong' ? '' : f().title + (f().hint ? `. ${f().hint}` : ''))
    : f().hint;
  return (
    // A warning sign, not the cross: the cross means "close" everywhere else in the app.
    <StateNotice tone={f().wait ? 'warn' : 'error'} icon={Icon.warning(16)} title={props.heading ?? f().title} text={text()} detail={f().detail}>
      <Show when={props.onReconnect && f().reauth}><button class="btn-primary" onClick={props.onReconnect}>Reconnect account…</button></Show>
      {/* Retrying a resource that is gone gives the same answer. */}
      <Show when={props.onRetry && !f().gone}><button class="btn-secondary" onClick={props.onRetry}>Retry</button></Show>
    </StateNotice>
  );
}
