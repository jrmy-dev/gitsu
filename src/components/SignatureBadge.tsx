import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { requestSignature, signatureOf } from '../stores/signatures';
import { fitMenu } from '../utils/menuPlacement';
import { SIGNATURE_LABELS, signatureDetails, signatureTone } from '../utils/signing';
import { Icon } from '../icons';
import '../styles/signing.css';

const FINGERPRINT = 'Fingerprint: ';

// Drawn icons, like the rest of the app; an unsigned commit gets none: the words say it.
const signatureIcon = (tone: string) => (tone === 'good' ? Icon.check(11) : tone === 'bad' ? Icon.cross(11) : tone === 'none' ? null : Icon.warning(11));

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
            <Show when={signatureIcon(signatureTone(i().status))}>{(icon) => <span class="sig-icon" aria-hidden="true">{icon()}</span>}</Show>
            <Show when={!props.compact || signatureTone(i().status) === 'none'}>{SIGNATURE_LABELS[i().status]}</Show>
          </button>
          <Show when={open()}>
            <div class="sig-panel" role="dialog" aria-label="Signature details" ref={(el) => { const r = wrap!.getBoundingClientRect(); queueMicrotask(() => fitMenu(el, r.left, r.bottom + 4)); }} onClick={(e) => e.stopPropagation()}>
              <For each={signatureDetails(i(), raw())}>
                {(line, n) => {
                  // A fingerprint broken mid-hash reads as two values: one line, cut with an ellipsis, the whole value on hover.
                  const fpr = line.startsWith(FINGERPRINT) ? line.slice(FINGERPRINT.length) : null;
                  if (n() === 0) return <div class="sig-panel-title">{line}</div>;
                  return fpr
                    ? <div class="sig-panel-line sig-fpr-line">{FINGERPRINT}<code class="sig-fpr" title={fpr}>{fpr}</code></div>
                    : <div class="sig-panel-line">{line}</div>;
                }}
              </For>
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
