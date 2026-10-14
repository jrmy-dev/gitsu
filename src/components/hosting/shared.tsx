// Building blocks shared by the pull request view, issues and the launchpad.
import { createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { externalHref, renderMarkdown } from '../../utils/markdown';
import { openExternal } from '../../utils/external';
import { statusClass, statusLabel } from '../../utils/hosting';
import { exactDate, formatDate } from '../../utils/dateFormat';
import type { StatusState } from '../../types';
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
  return <span class={`hx-status hx-status-${statusClass(props.state)}`} title={props.title ?? statusLabel(props.state)} aria-label={props.title ?? statusLabel(props.state)} />;
}

export function Chips(props: { items: string[]; kind?: string }): JSX.Element {
  return (
    <span class="hx-chips">
      <For each={props.items}>{(i) => <span class={`hx-chip ${props.kind ?? ''}`}>{i}</span>}</For>
    </span>
  );
}

export function CommentItem(props: { author: string; body: string; createdAt: number }): JSX.Element {
  return (
    <div class="hx-comment">
      <div class="hx-comment-head">
        <span class="hx-comment-author">{props.author || 'unknown'}</span>
        <Show when={props.createdAt}><span class="hx-dim" title={exactDate(props.createdAt)}>· {formatDate(props.createdAt)}</span></Show>
      </div>
      <MarkdownBody source={props.body} empty="(empty)" />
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
  return (
    <div class="hx-reply" classList={{ compact: !!props.compact }}>
      <textarea
        class="form-input"
        rows={props.compact ? 2 : 3}
        placeholder={props.placeholder}
        value={body()}
        onInput={e => setBody(e.currentTarget.value)}
        onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); void send(); } }}
      />
      <button class="btn-secondary" disabled={busy() || !body().trim()} onClick={send}>{busy() ? 'Sending…' : props.label}</button>
    </div>
  );
}
