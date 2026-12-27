import { createSignal, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';
import { suggestRemoteName, validateRemoteName, validateRemoteUrl, type RemoteInfo } from '../../utils/remotes';
import { AccountRepoBrowser } from './CloneExtras';

export interface RemoteDialogProps {
  /** Remote to edit; absent adds a new one. */
  remote?: RemoteInfo;
  /** Names already used, for validation. */
  existing: string[];
  /** Prefill of a new remote (e.g. a fork just created). */
  preset?: { name: string; url: string };
}

/** Add or edit a remote: name, fetch URL, optional separate push URL. */
export function RemoteDialog(props: { repoId: string } & RemoteDialogProps) {
  const editing = !!props.remote;
  const [name, setName] = createSignal(props.remote?.name ?? props.preset?.name ?? '');
  const [url, setUrl] = createSignal(props.remote?.url ?? props.preset?.url ?? '');
  const [pushUrl, setPushUrl] = createSignal(props.remote?.push_url ?? '');
  const [separatePush, setSeparatePush] = createSignal(!!props.remote?.push_url);
  const [touched, setTouched] = createSignal(false);
  const [busy, setBusy] = createSignal(false);

  const others = () => props.existing.filter(n => n !== props.remote?.name);
  const nameError = () => validateRemoteName(name(), others());
  const urlError = () => validateRemoteUrl(url());
  const pushError = () => (separatePush() ? validateRemoteUrl(pushUrl(), false) : null);
  const valid = () => !nameError() && !urlError() && !pushError();
  // Typing something wrong is flagged at once; an empty field only after a submit attempt.
  const showName = () => (touched() || !!name().trim()) && nameError();
  const showUrl = () => (touched() || !!url().trim()) && urlError();
  const showPush = () => (touched() || !!pushUrl().trim()) && pushError();
  const why = () => nameError() ?? urlError() ?? pushError();

  async function save() {
    setTouched(true);
    if (!valid() || busy()) return;
    const push = separatePush() ? pushUrl().trim() || null : null;
    setBusy(true);
    try {
      await exclusive(props.repoId, editing ? 'edit remote' : 'add remote', async () => {
        try {
          if (editing) {
            await invoke('cmd_edit_remote', { repoId: props.repoId, name: props.remote!.name, newName: name().trim(), url: url().trim(), pushUrl: push });
            showToast(`Saved remote ${name().trim()}`, 'success');
          } else {
            await invoke('cmd_add_remote', { repoId: props.repoId, name: name().trim(), url: url().trim(), pushUrl: push });
            showToast(`Added remote ${name().trim()}`, 'success', 'Fetch it to see its branches.');
          }
          closeModal();
        } catch (e) {
          toastError(e, editing ? 'Could not save the remote' : 'Could not add the remote');
        }
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title={editing ? `Edit remote “${props.remote!.name}”` : 'Add remote'}
      width={560}
      busy={busy()}
      onSubmit={save}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          <Show when={!busy() && !valid() && !showName() && !showUrl() && !showPush()}><span class="modal-why" id="remote-why">{why()}</span></Show>
          <button class="btn-primary" disabled={busy() || !valid()} aria-busy={busy() ? 'true' : undefined} aria-describedby={!busy() && !valid() && !showName() && !showUrl() && !showPush() ? 'remote-why' : undefined} onClick={save}>
            {busy() ? 'Saving…' : editing ? 'Save' : 'Add remote'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label" for="remote-name">Name</label>
        <input
          id="remote-name"
          class="form-input mono"
          classList={{ invalid: !!showName() }}
          aria-invalid={!!showName()}
          autofocus
          placeholder="upstream"
          value={name()}
          onInput={e => setName(e.currentTarget.value)}
        />
        <Show when={showName()}><span class="form-error" role="alert">{nameError()}</span></Show>
        <Show when={editing && name().trim() !== props.remote!.name && !nameError()}>
          <p class="modal-hint">Remote branches and the upstream of local branches follow the new name.</p>
        </Show>

        <label class="form-label" for="remote-url">{separatePush() ? 'Fetch URL' : 'URL'}</label>
        <input
          id="remote-url"
          class="form-input mono"
          classList={{ invalid: !!showUrl() }}
          aria-invalid={!!showUrl()}
          placeholder="https://github.com/owner/repo.git"
          value={url()}
          onInput={e => setUrl(e.currentTarget.value)}
        />
        <Show when={showUrl()} fallback={url().trim() ? null : <p class="modal-hint">HTTPS or SSH, such as <span class="mono">git@github.com:owner/repo.git</span></p>}><span class="form-error" role="alert">{urlError()}</span></Show>

        <label class="form-checkbox form-option">
          <input type="checkbox" checked={separatePush()} onChange={e => setSeparatePush(e.currentTarget.checked)} />
          Use a different URL for push
        </label>
        <Show when={separatePush()}>
          <input
            class="form-input mono"
            aria-label="Push URL"
            classList={{ invalid: !!showPush() }}
            aria-invalid={!!showPush()}
            placeholder="Push URL (empty: same as fetch)"
            value={pushUrl()}
            onInput={e => setPushUrl(e.currentTarget.value)}
          />
          <Show when={showPush()}><span class="form-error" role="alert">{pushError()}</span></Show>
        </Show>
        {/* The required fields come first, as in Clone; browsing an account is the optional shortcut after them. */}
        <Show when={!editing}>
          <AccountRepoBrowser
            disabled={busy()}
            onPick={(u, repo) => {
              setUrl(u);
              if (!name().trim()) setName(suggestRemoteName(repo.full_name, props.existing));
            }}
          />
        </Show>
      </div>
    </ModalFrame>
  );
}
