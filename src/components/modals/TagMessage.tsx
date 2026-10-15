import { createEffect, createResource, createSignal, on, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { runRepoAction } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { appSettings, closeModal } from '../../stores/appStore';
import { confirm } from '../ConfirmDialog';
import { errorMessage } from '../../utils/errorHandler';
import { formatDate } from '../../utils/dateFormat';

export interface TagMessageProps {
  name: string;
}

interface TagDetails {
  name: string;
  target_sha: string;
  annotated: boolean;
  message: string | null;
  tagger: string | null;
  date: number | null;
  signed: boolean;
}

/** Shows a tag's message; an annotated tag's message can be edited (the tag is re-created on its target). */
export function TagMessage(props: { repoId: string } & TagMessageProps) {
  const [details] = createResource(() => invoke<TagDetails>('cmd_tag_details', { repoId: props.repoId, name: props.name }));
  const [text, setText] = createSignal('');
  const [editing, setEditing] = createSignal(false);
  const [sign, setSign] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  createEffect(on(details, (d) => {
    if (!d) return;
    setText(d.message ?? '');
    setSign(d.signed);
  }));

  async function save() {
    const d = details();
    if (!d || busy() || !text().trim()) return;
    const ok = await confirm({
      title: `Re-create tag ${d.name}?`,
      message: `The tag is replaced by a new one on the same commit (${d.target_sha.slice(0, 7)}) with your message${sign() ? ', signed' : d.signed ? ', unsigned' : ''}, and you as tagger. Remotes keep the old tag until you push this one with force (or delete it there and push again).`,
      confirmLabel: 'Re-create tag',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const done = await runRepoAction(
        props.repoId,
        () => invoke('cmd_edit_tag_message', { repoId: props.repoId, name: d.name, message: text(), sign: sign() }),
        `Updated the message of ${d.name}`,
        'Could not edit the tag',
      );
      if (done) closeModal();
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title={`Tag ${props.name}`}
      subtitle={details() ? `${details()!.annotated ? 'Annotated' : 'Lightweight'} tag on ${details()!.target_sha.slice(0, 7)}` : undefined}
      width={560}
      busy={busy()}
      onSubmit={() => (editing() ? save() : undefined)}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>{editing() ? 'Cancel' : 'Close'}</button>
          <Show when={details()?.annotated}>
            <Show when={editing()} fallback={<button class="btn-secondary" onClick={() => setEditing(true)}>Edit message…</button>}>
              <button class="btn-primary" disabled={busy() || !text().trim()} onClick={save}>Save</button>
            </Show>
          </Show>
        </>
      }
    >
      <div class="modal-form">
        <Show when={details.error}><p class="form-error" role="alert">{errorMessage(details.error)}</p></Show>
        <Show when={details()}>
          {(d) => (
            <>
              <Show when={!d().annotated}>
                <p class="modal-hint">A lightweight tag is only a name for a commit: it has no message, tagger or signature.</p>
              </Show>
              <Show when={d().annotated}>
                <p class="modal-hint">
                  {d().tagger ?? 'Unknown tagger'}{d().date ? ` · ${formatDate(d().date!)}` : ''}{d().signed ? ' · signed' : ''}
                </p>
                <textarea
                  class="form-input mono"
                  aria-label="Tag message"
                  spellcheck={appSettings().commit_spellcheck}
                  rows={10}
                  readOnly={!editing()}
                  value={text()}
                  onInput={e => setText(e.currentTarget.value)}
                />
                <Show when={editing()}>
                  <label class="form-checkbox" style="margin-top:8px">
                    <input type="checkbox" checked={sign()} onChange={e => setSign(e.currentTarget.checked)} />
                    Sign the tag
                  </label>
                </Show>
              </Show>
            </>
          )}
        </Show>
      </div>
    </ModalFrame>
  );
}
