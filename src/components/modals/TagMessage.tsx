import { createEffect, createResource, createSignal, on, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { runRepoAction } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { appSettings, closeModal } from '../../stores/appStore';
import { confirm } from '../ConfirmDialog';
import { settled } from '../../utils/resource';
import { LoadError } from '../LoadError';
import { formatDate } from '../../utils/dateFormat';
import { tagRewritePrompt } from '../../utils/tagMove';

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

/** Shows a tag's message; an annotated tag's message can be edited (the tag is re-created on its target), a lightweight tag can get one (it becomes annotated). */
export function TagMessage(props: { repoId: string } & TagMessageProps) {
  const [details, { refetch }] = createResource(() => invoke<TagDetails>('cmd_tag_details', { repoId: props.repoId, name: props.name }));
  const [text, setText] = createSignal('');
  const [editing, setEditing] = createSignal(false);
  const [sign, setSign] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  createEffect(on(() => settled(details), (d) => {
    if (!d) return;
    setText(d.message ?? '');
    setSign(d.signed);
  }));

  async function save() {
    const d = settled(details);
    if (!d || busy() || !text().trim()) return;
    const ok = await confirm(tagRewritePrompt(d, sign()));
    if (!ok) return;
    setBusy(true);
    try {
      const done = await runRepoAction(
        props.repoId,
        () => invoke('cmd_edit_tag_message', { repoId: props.repoId, name: d.name, message: text(), sign: sign() }),
        d.annotated ? `Updated the message of ${d.name}` : `${d.name} is now an annotated tag`,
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
      subtitle={settled(details) ? `${settled(details)!.annotated ? 'Annotated' : 'Lightweight'} tag on ${settled(details)!.target_sha.slice(0, 7)}` : undefined}
      width={560}
      busy={busy()}
      onSubmit={() => (editing() ? save() : undefined)}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>{editing() ? 'Cancel' : 'Close'}</button>
          <Show when={settled(details)}>
            {(d) => (
              <Show when={editing()} fallback={<button class="btn-secondary" onClick={() => setEditing(true)}>{d().annotated ? 'Edit message…' : 'Add message…'}</button>}>
                <button class="btn-primary" disabled={busy() || !text().trim()} onClick={save}>{d().annotated ? 'Save' : 'Create annotated tag'}</button>
              </Show>
            )}
          </Show>
        </>
      }
    >
      <div class="modal-form">
        <Show when={details.error}><LoadError error={details.error} fallback="Could not read the tag" onRetry={() => void refetch()} /></Show>
        <Show when={settled(details)}>
          {(d) => (
            <>
              <Show when={!d().annotated}>
                <p class="modal-hint">
                  {editing()
                    ? 'The tag becomes an annotated tag on the same commit, with this message and you as tagger.'
                    : 'A lightweight tag is only a name for a commit: it has no message, tagger or signature. Add a message to turn it into an annotated tag.'}
                </p>
              </Show>
              <Show when={d().annotated || editing()}>
                <Show when={d().annotated}>
                  <p class="modal-hint">
                    {d().tagger ?? 'Unknown tagger'}{d().date ? ` · ${formatDate(d().date!)}` : ''}{d().signed ? ' · signed' : ''}
                  </p>
                </Show>
                <textarea
                  class="form-input mono"
                  aria-label="Tag message"
                  spellcheck={appSettings().commit_spellcheck}
                  rows={10}
                  autofocus={!d().annotated}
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
