import { createResource, createSignal, onCleanup, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { closeModal, openModal } from '../../stores/appStore';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { parseRemoteUrl } from '../../utils/shellUtils';
import { suggestRemoteName, urlProtocol, validateRemoteName } from '../../utils/remotes';
import type { HostedRepo } from '../../utils/cloneOptions';

export interface ForkDialogProps {
  /** The remote whose repository is forked. */
  remoteUrl: string;
  /** Remote names in use, for the new remote's name. */
  existing: string[];
}

const LABELS: Record<string, string> = { github: 'GitHub', gitlab: 'GitLab' };
const POLL_MS = 2000;
const POLL_LIMIT = 90;

type ForkState = { state: 'pending' | 'ready' } | { state: 'failed'; message: string };

/** Forks a remote's repository into the connected account, waits for it, then adds it as a remote. */
export function ForkDialog(props: { repoId: string } & ForkDialogProps) {
  const target = parseRemoteUrl(props.remoteUrl);
  const provider = target && LABELS[target.provider] ? target.provider : null;
  const fullName = target ? `${target.owner}/${target.name}` : '';
  const [user] = createResource(() => provider, (p) => invoke<{ login: string } | null>('cmd_get_provider_user', { provider: p }).catch(() => null));
  const [phase, setPhase] = createSignal<'idle' | 'forking' | 'waiting' | 'ready' | 'adding'>('idle');
  const [fork, setFork] = createSignal<HostedRepo | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [remoteName, setRemoteName] = createSignal('');
  let cancelled = false;
  onCleanup(() => { cancelled = true; });

  const busy = () => phase() === 'forking' || phase() === 'adding';
  const forkUrl = () => {
    const f = fork();
    if (!f) return '';
    return urlProtocol(props.remoteUrl) === 'ssh' && f.ssh_url ? f.ssh_url : f.https_url;
  };
  const nameError = () => validateRemoteName(remoteName(), props.existing);

  async function start() {
    if (!provider || !user() || phase() !== 'idle') return;
    setError(null);
    setPhase('forking');
    try {
      const created = await invoke<HostedRepo>('cmd_fork_repo', { provider, fullName });
      setFork(created);
      setRemoteName(suggestRemoteName(created.full_name, props.existing));
      setPhase('waiting');
      for (let i = 0; i < POLL_LIMIT && !cancelled; i++) {
        // A network error is retried like a pending fork; a failed copy ends the wait.
        const st = await invoke<ForkState>('cmd_fork_ready', { provider, fullName: created.full_name }).catch((): ForkState => ({ state: 'pending' }));
        if (st.state === 'ready') {
          setPhase('ready');
          return;
        }
        if (st.state === 'failed') {
          setFork(null);
          setPhase('idle');
          setError(`${LABELS[provider]} could not create the fork: ${st.message}`);
          return;
        }
        await new Promise(r => setTimeout(r, POLL_MS));
      }
      if (!cancelled) {
        setPhase('ready');
        setError(`${LABELS[provider]} has not finished creating the fork yet; adding it as a remote works, fetching may fail for a moment.`);
      }
    } catch (e) {
      setPhase('idle');
      setError(errorMessage(e, 'Could not fork the repository'));
    }
  }

  async function addRemote() {
    if (nameError() || !fork()) return;
    setPhase('adding');
    try {
      await exclusive(props.repoId, 'add remote', async () => {
        try {
          await invoke('cmd_add_remote', { repoId: props.repoId, name: remoteName().trim(), url: forkUrl(), pushUrl: null });
          showToast(`Added your fork as ${remoteName().trim()}`, 'success', forkUrl());
          closeModal();
        } catch (e) {
          toastError(e, 'Could not add the remote');
          setPhase('ready');
        }
      });
    } finally {
      if (phase() === 'adding') setPhase('ready');
    }
  }

  return (
    <ModalFrame
      title="Fork repository"
      subtitle={fullName}
      width={500}
      busy={busy()}
      onSubmit={() => (phase() === 'ready' ? addRemote() : start())}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>{phase() === 'ready' ? 'Done' : 'Cancel'}</button>
          <Show when={phase() === 'ready'} fallback={
            <button class="btn-primary" disabled={!provider || !user() || phase() !== 'idle'} onClick={start}>
              {phase() === 'forking' ? 'Forking…' : phase() === 'waiting' ? 'Waiting for the fork…' : `Fork to ${user()?.login ?? 'my account'}`}
            </button>
          }>
            <button class="btn-primary" disabled={!!nameError() || busy()} onClick={addRemote}>Add as remote</button>
          </Show>
        </>
      }
    >
      <div class="modal-form">
        <Show when={provider} fallback={<p class="modal-hint">Forking is available for repositories on GitHub and GitLab.</p>}>
          <Show when={!user.loading && !user()}>
            <p class="modal-hint">
              Connect your {LABELS[provider!]} account first.{' '}
              <button class="sidebar-add-btn-text" onClick={() => openModal('settings', 'accounts')}>Settings › Accounts…</button>
            </p>
          </Show>
          <Show when={user()}>
            {(u) => <p class="modal-hint">Creates a copy of <span class="mono">{fullName}</span> in the {LABELS[provider!]} account <strong>{u().login}</strong>, then offers to add it as a remote of this repository.</p>}
          </Show>
          <Show when={phase() === 'waiting'}><p class="merge-preview" role="status">{LABELS[provider!]} is creating the fork…</p></Show>
          <Show when={fork() && (phase() === 'ready' || phase() === 'adding')}>
            <p class="merge-preview" role="status">Fork ready: <span class="mono">{fork()!.full_name}</span></p>
            <label class="form-label" for="fork-remote-name" style="margin-top:12px">Remote name</label>
            <input id="fork-remote-name" class="form-input mono" classList={{ invalid: !!nameError() }} value={remoteName()} onInput={e => setRemoteName(e.currentTarget.value)} />
            <Show when={nameError()}><span class="form-error">{nameError()}</span></Show>
            <p class="modal-hint mono">{forkUrl()}</p>
          </Show>
        </Show>
        <Show when={error()}><p class="form-error" role="alert">{error()}</p></Show>
      </div>
    </ModalFrame>
  );
}
