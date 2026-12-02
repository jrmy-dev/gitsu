import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { requestSignature, signatureOf } from '../stores/signatures';
import { fitMenu } from '../utils/menuPlacement';
import { SIGNATURE_LABELS, signatureDetails, signatureTone } from '../utils/signing';
import '../styles/signing.css';

const signatureIcon = (tone: string) => (tone === 'good' ? '✓' : tone === 'bad' ? '✕' : tone === 'none' ? '–' : '!');

/**
 * Signature status of a commit: a small pill with the details on hover, and a panel on click.
 * `compact` shows only the icon. Unsigned commits show nothing unless `showUnsigned`.
 */
export function SignatureBadge(props: { repoId: string; sha: string; compact?: boolean; showUnsigned?: boolean; /** Unsigned reads as plain text, not as a pill. */ plainUnsigned?: boolean }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [raw, setRaw] = createSignal(false);
  let wrap: HTMLSpanElement | undefined;
  createEffect(() => {
    if (!open()) return;
    const onDown = (e: MouseEvent) => { if (!wrap?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    onCleanup(() => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); });
  });
  createEffect(() => requestSignature(props.repoId, props.sha));
  const info = () => signatureOf(props.repoId, props.sha);
  const visible = () => {
    const i = info();
    return !!i && (i.status !== 'not_signed' || !!props.showUnsigned);
  };

  return (
    <Show when={visible() && info()}>
      {(i) => (
        <Show when={!(props.plainUnsigned && i().status === 'not_signed')} fallback={<span class="sig-plain">{SIGNATURE_LABELS.not_signed}</span>}>
        <span class="sig-wrap" ref={wrap}>
          <button
            type="button"
            class={`sig-badge sig-${signatureTone(i().status)}`}
            classList={{ compact: !!props.compact }}
            title={signatureDetails(i()).join('\n')}
            aria-label={`Signature: ${SIGNATURE_LABELS[i().status]}`}
            aria-expanded={open()}
            onClick={(e) => { e.stopPropagation(); setOpen(v => !v); }}
            onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}
          >
            <span aria-hidden="true">{signatureIcon(signatureTone(i().status))}</span>
            <Show when={!props.compact}>{SIGNATURE_LABELS[i().status]}</Show>
          </button>
          <Show when={open()}>
            <div class="sig-panel" role="dialog" aria-label="Signature details" ref={(el) => { const r = wrap!.getBoundingClientRect(); queueMicrotask(() => fitMenu(el, r.left, r.bottom + 4)); }} onClick={(e) => e.stopPropagation()}>
              <For each={signatureDetails(i(), raw())}>{(line, n) => <div class={n() === 0 ? 'sig-panel-title' : 'sig-panel-line'}>{line}</div>}</For>
              <Show when={i().status === 'verified' && i().detail}>
                <button type="button" class="sig-raw-toggle" aria-pressed={raw()} onClick={() => setRaw(v => !v)}>
                  {raw() ? 'Hide raw output' : 'Show raw output'}
                </button>
              </Show>
            </div>
          </Show>
        </span>
        </Show>
      )}
    </Show>
  );
}

/**
 * The icon of a signed commit's status with the details on hover, for dense rows (the graph).
 * Requests nothing: the list asks for its visible commits itself (`requestSignatures`).
 */
export function SignatureMark(props: { repoId: string; sha: string }): JSX.Element {
  const info = () => {
    const i = signatureOf(props.repoId, props.sha);
    return i && i.status !== 'not_signed' ? i : undefined;
  };
  return (
    <Show when={info()}>
      {(i) => (
        <span
          class={`sig-badge sig-mark compact sig-${signatureTone(i().status)}`}
          role="img"
          title={signatureDetails(i()).join('\n')}
          aria-label={`Signature: ${SIGNATURE_LABELS[i().status]}`}
        >
          <span aria-hidden="true">{signatureIcon(signatureTone(i().status))}</span>
        </span>
      )}
    </Show>
  );
}
