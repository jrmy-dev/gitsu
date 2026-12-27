import { createSignal, For, Show, createEffect, createUniqueId, on, onCleanup, onMount } from 'solid-js';
import type { JSX, ParentProps } from 'solid-js';
import { setupDialogFocus } from '../utils/a11y';
import { Icon } from '../icons';
import { activeModal } from '../stores/appStore';

/** Focus trap + restore for the confirm / prompt cards (they don't use ModalFrame). */
function useDialogFocus(getRoot: () => HTMLElement | undefined, initial: () => HTMLElement | null | undefined) {
  onMount(() => {
    const root = getRoot();
    if (root) onCleanup(setupDialogFocus(root, initial));
  });
}

// A short or full commit id: hex with at least one digit and one letter, so plain numbers and words ("defaced")
// stay prose. A hex run inside a ref or a path ("feature/1a2b3c4", "fix-1a2b3c4") is part of a name, not an id.
const SHA_TOKEN = /(?<![-/\w])((?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40})(?![-/\w])/;

/** Prose with its commit ids set in mono, as everywhere else in the app (messages and subtitles are plain strings). */
export function withShas(text: string): JSX.Element {
  const parts = text.split(new RegExp(SHA_TOKEN.source, 'g'));
  if (parts.length === 1) return text;
  return parts.map((part, i) => (i % 2 ? <span class="prose-sha">{part}</span> : part));
}

/** Warning triangle shared by the danger and trust dialogs: the app's one warning glyph. */
export function WarningIcon() {
  return <span class="confirm-icon" aria-hidden="true">{Icon.warning(18)}</span>;
}

/** A risk sentence: plain text led by a small warning icon, so it is not a third danger signal. */
export function WarningLine(props: { id: string; text: string }) {
  return <p class="confirm-warning" id={props.id}><span class="confirm-warning-icon" aria-hidden="true">{Icon.warning(12)}</span><span>{withShas(props.text)}</span></p>;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  /** Optional monospace block (SHA, reflog entry, path...) shown under the message. */
  detail?: string;
  /** Label shown directly above `detail` ("Likely conflicts (2 files)"). */
  detailLabel?: string;
  /** Monospace detail (default): SHAs, paths and URLs are code. Pass false when it lists sentences (what is lost). */
  mono?: boolean;
  /** A risk sentence, emphasised, shown after the message and the detail. */
  warning?: string;
  /** A secondary closing line (the Undo note), shown last. */
  note?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  dangerConfirm?: boolean;
  /** A trust decision: warning icon and colour, and the risky confirm button is not the accent one. */
  warn?: boolean;
  /** Consent prompts: focus Cancel so a reflexive Enter does not act, without the warning visuals. */
  focusCancel?: boolean;
  /** A third button between Cancel and the confirm button (see `confirmChoice`). */
  extraLabel?: string;
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (value: boolean) => void;
  onExtra?: () => void;
  /** The modal open when it was asked (null from the main window or a palette action, which closes first). */
  owner: string | null;
}

const [pending, setPending] = createSignal<PendingConfirm | null>(null);

/**
 * Promise-based replacement for window.confirm(). Resolves true when the user
 * confirms, false on cancel / Escape / backdrop click. Requires <ConfirmProvider>
 * to be mounted (it is, in App); without it, falls back to window.confirm.
 */
export function confirm(opts: ConfirmOptions): Promise<boolean> {
  if (!providerMounted) {
    const text = [opts.title, opts.message, opts.detail].filter(Boolean).join('\n\n');
    return Promise.resolve(window.confirm(text));
  }
  // Only one dialog at a time: a second request while one is open is treated as cancelled.
  if (pending()) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => setPending({ ...opts, resolve, owner: activeModal()?.name ?? null }));
}

/** `confirm` with a third button (`extraLabel`): resolves which button was used. */
export function confirmChoice(opts: ConfirmOptions & { extraLabel: string }): Promise<'confirm' | 'extra' | 'cancel'> {
  if (!providerMounted || pending()) return confirm(opts).then(ok => (ok ? 'confirm' : 'cancel'));
  return new Promise((resolve) => {
    setPending({
      ...opts,
      resolve: (ok) => resolve(ok ? 'confirm' : 'cancel'),
      onExtra: () => resolve('extra'),
      owner: activeModal()?.name ?? null,
    });
  });
}

let providerMounted = false;

/** True while a confirm or text prompt is waiting for the user. */
export function isDialogOpen(): boolean {
  return pending() !== null || pendingPrompt() !== null;
}

function settle(value: boolean) {
  const p = pending();
  setPending(null);
  p?.resolve(value);
}

export function ConfirmProvider(props: ParentProps) {
  providerMounted = true;
  onCleanup(() => { providerMounted = false; settle(false); });

  // A confirm asked by a modal is that modal's question: once another modal replaces it, or it closes, the answer is "cancel".
  // Compared by name: openModal('settings', tab) makes a new state object while Settings stays on screen.
  createEffect(on(() => activeModal()?.name ?? null, (name) => { const p = pending(); if (p?.owner && p.owner !== name) settle(false); }, { defer: true }));

  createEffect(() => {
    if (!pending()) return;
    // Capture phase + stopPropagation so Escape/Enter don't also reach an underlying modal.
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); settle(false); return; }
      if (e.key !== 'Enter') return;
      e.stopPropagation();
      const target = e.target as HTMLElement | null;
      // Enter activates the focused dialog button natively: Tab to Cancel + Enter must cancel,
      // never confirm a hard reset / drop / discard.
      if (target?.closest?.('.confirm-dialog') && target.closest('button')) return;
      // Focus outside the dialog (behind the backdrop): swallow Enter instead of guessing.
      e.preventDefault();
    };
    window.addEventListener('keydown', handler, true);
    onCleanup(() => window.removeEventListener('keydown', handler, true));
  });

  return (
    <>
      {props.children}
      <PromptHost />
      <Show when={pending()}>
        {(p) => {
          let card: HTMLDivElement | undefined;
          const ids = { title: createUniqueId(), message: createUniqueId(), detail: createUniqueId(), warning: createUniqueId(), note: createUniqueId() };
          // The first line says what happens; the following ones (what is lost, Undo) are a quieter paragraph each.
          const paragraphs = () => p().message.split('\n').filter(line => line.trim());
          // The whole body is announced when the alertdialog opens, not only its first sentence.
          const describedBy = () => [
            ...paragraphs().map((_, i) => `${ids.message}-${i}`),
            p().detail && ids.detail, p().warning && ids.warning, p().note && ids.note,
          ].filter(Boolean).join(' ');
          // Destructive dialogs focus Cancel, so a reflexive Enter never discards work.
          useDialogFocus(() => card, () => card?.querySelector<HTMLElement>(p().dangerConfirm || p().warn || p().focusCancel ? '.confirm-cancel' : '.confirm-ok'));
          return (
          <div class="confirm-backdrop" onClick={() => settle(false)}>
            <div
              ref={card}
              class="confirm-dialog gitsu-fadein"
              classList={{ 'is-danger': !!p().dangerConfirm, 'is-warn': !!p().warn && !p().dangerConfirm, 'has-extra': !!p().extraLabel && !!p().onExtra }}
              role="alertdialog"
              aria-modal="true"
              aria-labelledby={ids.title}
              aria-describedby={describedBy()}
              onClick={(e) => e.stopPropagation()}
            >
              <div class="confirm-head">
                <Show when={p().dangerConfirm || p().warn}><WarningIcon /></Show>
                <h3 class="confirm-title" id={ids.title}>{withShas(p().title)}</h3>
              </div>
              <For each={paragraphs()}>
                {(line, i) => <p class={i() === 0 ? 'confirm-message' : 'confirm-message-more'} id={`${ids.message}-${i()}`}>{withShas(line)}</p>}
              </For>
              <Show when={p().detail}>
                <Show when={p().detailLabel}><p class="confirm-detail-label">{p().detailLabel}</p></Show>
                <pre class="confirm-detail" classList={{ 'confirm-detail-prose': p().mono === false }} id={ids.detail}>
                  {p().mono === false ? withShas(p().detail!) : p().detail}
                </pre>
              </Show>
              <Show when={p().warning}>{(w) => <WarningLine id={ids.warning} text={w()} />}</Show>
              <Show when={p().note}><p class="confirm-note" id={ids.note}>{withShas(p().note!)}</p></Show>
              <div class="confirm-actions">
                <button class="btn-secondary confirm-cancel" onClick={() => settle(false)}>{p().cancelLabel ?? 'Cancel'}</button>
                <Show when={p().extraLabel && p().onExtra}>
                  <button class="btn-secondary confirm-extra" onClick={() => { const extra = p().onExtra; setPending(null); extra?.(); }}>{p().extraLabel}</button>
                </Show>
                <button
                  class="btn-primary confirm-ok"
                  classList={{ 'confirm-danger': !!p().dangerConfirm, 'confirm-warn': !!p().warn && !p().dangerConfirm }}
                  onClick={() => settle(true)}
                >
                  {p().confirmLabel ?? 'Confirm'}
                </button>
              </div>
            </div>
          </div>
          );
        }}
      </Show>
    </>
  );
}

/** Kept for existing callers; prefer importing `confirm` directly. */
export function useConfirm(): { confirm: (opts: ConfirmOptions) => Promise<boolean> } {
  return { confirm };
}

// ── Text prompt (shell agent) ───────────────────────────────────────────────

export interface PromptOptions {
  title: string;
  message?: string;
  label?: string;
  initial?: string;
  placeholder?: string;
  /** One line under the field saying what to type (instead of a generic "Enter a value"). */
  hint?: string;
  /** An empty value is accepted and resolves ''. */
  optional?: boolean;
  confirmLabel?: string;
  /** Returns an error message to block submission, or null when the value is acceptable. */
  validate?: (value: string) => string | null;
  /** A multi-line text area (commit messages): Enter adds a line, Ctrl / ⌘ + Enter submits. */
  multiline?: boolean;
  /** A risk sentence (force push needed afterwards), shown like a confirm's warning under the message. */
  warning?: string;
  /** A keyboard hint ("Ctrl+Enter to apply") in the footer's left slot, while no blocking reason is shown there. */
  footerHint?: string;
  /** Monospace value (default): refs, paths and patterns are code. Pass false for prose (stash message, lock reason, names). */
  mono?: boolean;
}

interface PendingPrompt extends PromptOptions {
  resolve: (value: string | null) => void;
}

const [pendingPrompt, setPendingPrompt] = createSignal<PendingPrompt | null>(null);

/** "Ctrl+Enter to apply": the shortcut drawn as keys, like the palette footer, so it does not read as a stray sentence. */
function FooterHint(props: { text: string }) {
  const parts = () => /^(\S+\+\S+)\s(.+)$/.exec(props.text);
  return (
    <span class="modal-why prompt-footer-hint">
      <Show when={parts()} fallback={props.text}>
        {(m) => <>
          <For each={m()[1]!.split('+')}>{(k, i) => <>{i() > 0 ? '+' : ''}<kbd class="palette-kbd">{k}</kbd></>}</For>
          {' '}{m()[2]}
        </>}
      </Show>
    </span>
  );
}

/** Promise-based replacement for window.prompt(). Resolves the trimmed value, or null when cancelled. */
export function promptText(opts: PromptOptions): Promise<string | null> {
  pendingPrompt()?.resolve(null);
  return new Promise<string | null>((resolve) => setPendingPrompt({ ...opts, resolve }));
}

function PromptHost() {
  const [value, setValue] = createSignal('');
  const [error, setError] = createSignal<string | null>(null);
  // A prefilled value is not an error before the user has typed: validation shows only after an edit.
  const [touched, setTouched] = createSignal(false);

  const close = (result: string | null) => {
    const p = pendingPrompt();
    setPendingPrompt(null);
    p?.resolve(result);
  };

  // Why the button is disabled; shown as an error only once the user has typed.
  const blockReason = () => {
    const p = pendingPrompt();
    const v = value().trim();
    if (!v) return p?.optional ? null : p?.validate?.('') ?? p?.hint ?? 'Enter a value';
    return p?.validate?.(v) ?? null;
  };
  const shownError = () => error() ?? (touched() && value().trim() ? blockReason() : null);
  const footerReason = () => (shownError() ? null : blockReason());
  const blocked = () => !!blockReason();

  const submit = () => {
    const p = pendingPrompt();
    if (!p) return;
    const v = value().trim();
    const err = !v ? (p.optional ? null : 'Value required') : p.validate?.(v) ?? null;
    if (err) { setError(err); return; }
    close(v);
  };

  createEffect(() => {
    const p = pendingPrompt();
    if (!p) return;
    setValue(p.initial ?? '');
    setError(null);
    setTouched(false);
  });

  return (
    <Show when={pendingPrompt()}>
      {(p) => {
        let card: HTMLDivElement | undefined;
        let input: HTMLInputElement | HTMLTextAreaElement | undefined;
        const titleId = createUniqueId();
        useDialogFocus(() => card, () => input);
        return (
        <div class="confirm-backdrop" onClick={() => close(null)}>
          <div ref={card} class="confirm-dialog gitsu-fadein" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
            <h3 class="confirm-title" id={titleId}>{withShas(p().title)}</h3>
            <Show when={p().message}>{(m) => <p class="confirm-message">{withShas(m())}</p>}</Show>
            <Show when={p().warning}>{(w) => <WarningLine id={`${titleId}-warning`} text={w()} />}</Show>
            <Show when={p().label}><label class="form-label" for={`${titleId}-input`}>{p().label}</label></Show>
            <Show when={p().multiline}>
              <textarea
                id={`${titleId}-input`}
                class="form-input prompt-input prompt-textarea"
                classList={{ invalid: !!shownError(), mono: p().mono !== false, 'prompt-input-prose': p().mono === false }}
                aria-invalid={!!shownError()}
                value={value()}
                rows={8}
                placeholder={p().placeholder ?? ''}
                aria-label={p().label ? undefined : p().title}
                ref={(el) => { input = el; }}
                onInput={(e) => { setValue(e.currentTarget.value); setError(null); setTouched(true); }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); }
                  else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); submit(); }
                  else e.stopPropagation();
                }}
              />
            </Show>
            <Show when={!p().multiline}>
            <input
              id={`${titleId}-input`}
              class="form-input prompt-input"
              classList={{ invalid: !!shownError(), mono: p().mono !== false, 'prompt-input-prose': p().mono === false }}
              aria-invalid={!!shownError()}
              value={value()}
              placeholder={p().placeholder ?? ''}
              aria-label={p().label ? undefined : p().title}
              ref={(el) => { input = el; }}
              onInput={(e) => { setValue(e.currentTarget.value); setError(null); setTouched(true); }}
              onKeyDown={(e) => {
                // Stop here so an underlying modal / global shortcut doesn't also react.
                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); }
                else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); submit(); }
              }}
            />
            </Show>
            <Show when={p().hint && !shownError() && footerReason() !== p().hint}><div class="modal-hint prompt-hint">{p().hint}</div></Show>
            <Show when={shownError()}><div class="prompt-error form-error" role="alert">{shownError()}</div></Show>
            <div class="confirm-actions">
              <Show when={footerReason()} fallback={<Show when={p().footerHint}>{(h) => <FooterHint text={h()} />}</Show>}>
                <span class="modal-why" id={`${titleId}-why`}>{footerReason()}</span>
              </Show>
              <button class="btn-secondary" onClick={() => close(null)}>Cancel</button>
              {/* A disabled button leaves the Tab order: the reason is tied to it so it is announced with it. */}
              <button class="btn-primary" disabled={blocked()} aria-describedby={footerReason() ? `${titleId}-why` : undefined} onClick={submit}>{p().confirmLabel ?? 'OK'}</button>
            </div>
          </div>
        </div>
        );
      }}
    </Show>
  );
}
