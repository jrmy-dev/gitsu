import { createEffect, createResource, createSignal, For, onCleanup, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { closeModal, openModal } from '../../stores/appStore';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { parseRemoteUrl } from '../../utils/shellUtils';
import { suggestRemoteName, urlProtocol, validateRemoteName } from '../../utils/remotes';
import type { HostedRepo } from '../../utils/cloneOptions';
import { LoadError } from '../LoadError';
import { sortWorkspaces, workspaceBlocker, workspaceLabel, type BitbucketWorkspace } from '../../utils/bitbucketWorkspaces';
import { lastInputModality, quietFocus } from '../../utils/a11y';

export interface ForkDialogProps {
  /** The remote whose repository is forked. */
  remoteUrl: string;
  /** Remote names in use, for the new remote's name. */
  existing: string[];
}

const LABELS: Record<string, string> = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket' };
const POLL_MS = 2000;
const POLL_LIMIT = 90;

type ForkState = { state: 'pending' | 'ready' } | { state: 'failed'; message: string };

/** Forks a remote's repository into the connected account, waits for it, then adds it as a remote. */
export function ForkDialog(props: { repoId: string } & ForkDialogProps) {
  const target = parseRemoteUrl(props.remoteUrl);
  const provider = target && LABELS[target.provider] ? target.provider : null;
  const fullName = target ? `${target.owner}/${target.name}` : '';
  const [user] = createResource(() => provider, (p) => invoke<{ login: string } | null>('cmd_get_provider_user', { provider: p }).catch(() => null));
  // Bitbucket forks go to a workspace of the account.
  // The failure is a value: reading a failed resource would throw inside the dialog.
  const [workspaceResult, { refetch: refetchWorkspaces }] = createResource(
    () => (provider === 'bitbucket' && user() ? user()!.login : undefined),
    async (login): Promise<{ list: BitbucketWorkspace[]; error: string | null }> => {
      try {
        return { list: sortWorkspaces(await invoke<BitbucketWorkspace[]>('cmd_list_bitbucket_workspaces'), login), error: null };
      } catch (e) {
        return { list: [], error: errorMessage(e, 'Could not list your Bitbucket workspaces') };
      }
    },
  );
  const workspaces = () => workspaceResult()?.list;
  const [workspace, setWorkspace] = createSignal('');
  createEffect(() => { const list = workspaces(); if (list?.length && !workspace()) setWorkspace(list[0].slug); });
  const workspaceProblem = () => (provider === 'bitbucket' ? (workspaceResult()?.error ?? workspaceBlocker(workspaces(), workspace())) : null);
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

  // Neutral dialogs open on their primary, but "Create fork" is still disabled while the account loads, so the frame's
  // opening focus falls back to Cancel: hand it over once it can act. A Bitbucket workspace choice takes it first.
  let cancelBtn: HTMLButtonElement | undefined;
  let createBtn: HTMLButtonElement | undefined;
  let workspaceSelect: HTMLSelectElement | undefined;
  createEffect(() => {
    if (!user() || phase() !== 'idle') return;
    const list = workspaces();
    if (provider === 'bitbucket' && !list?.length) return;
    queueMicrotask(() => {
      const target = provider === 'bitbucket' && list!.length > 1 ? workspaceSelect : createBtn;
      const frame = target?.closest('.modal-frame');
      const active = document.activeElement;
      // Only the opening fallbacks (Cancel, the frame, or focus still outside) are replaced, never a user's choice.
      if (!target || target.disabled || !frame || (frame.contains(active) && active !== cancelBtn && active !== frame)) return;
      target.focus();
      if (lastInputModality() === 'pointer') quietFocus(target);
    });
  });

  async function start() {
    if (!provider || !user() || phase() !== 'idle' || workspaceProblem()) return;
    setError(null);
    setPhase('forking');
    try {
      const created = await invoke<HostedRepo>('cmd_fork_repo', { provider, fullName, workspace: provider === 'bitbucket' ? workspace() : null });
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
          <button ref={cancelBtn} class="btn-secondary" disabled={busy()} onClick={closeModal}>{phase() === 'ready' ? 'Done' : 'Cancel'}</button>
          <Show when={phase() === 'ready'} fallback={
            <button ref={createBtn} class="btn-primary" disabled={!provider || !user() || phase() !== 'idle' || !!workspaceProblem()} aria-busy={phase() === 'forking' || phase() === 'waiting' ? 'true' : undefined} title={workspaceProblem() ?? undefined} onClick={start}>
              {phase() === 'forking' ? 'Forking…' : phase() === 'waiting' ? 'Waiting for the fork…' : 'Create fork'}
            </button>
          }>
            <button class="btn-primary" disabled={!!nameError() || busy()} onClick={addRemote}>Add as remote</button>
          </Show>
        </>
      }
    >
      <div class="modal-form">
        <Show when={provider} fallback={<p class="modal-hint">Forking is available for repositories on GitHub, GitLab and Bitbucket.</p>}>
          <Show when={!user.loading && !user()}>
            <p class="modal-hint">
              Connect your {LABELS[provider!]} account first.{' '}
              <button class="sidebar-add-btn-text" onClick={() => openModal('settings', 'accounts')}>Settings › Accounts…</button>
            </p>
          </Show>
          <Show when={user()}>
            {(u) => (
              <p class="modal-hint">
                {/* Bitbucket forks go to the workspace picked below, not necessarily the signed-in account. The
                    repository is already the subtitle, so the sentence does not name it again. */}
                <Show when={provider !== 'bitbucket'} fallback={<>Creates a copy in the workspace chosen below, then offers to add it as a remote.</>}>
                  Creates a copy in the {LABELS[provider!]} account {u().login}, then offers to add it as a remote.
                </Show>
              </p>
            )}
          </Show>
          <Show when={provider === 'bitbucket' && user()}>
            {/* Nothing to choose (failed request or no workspace): one load-error line instead of an empty select, as in New repository. */}
            <Show when={workspaceResult.loading || workspaces()?.length} fallback={<>
              <span class="form-label">Fork into workspace</span>
              <LoadError error={workspaceProblem()} fallback="Could not list your Bitbucket workspaces" onRetry={workspaceResult()?.error ? () => void refetchWorkspaces() : undefined} />
            </>}>
              {/* One workspace is a fact, not a choice: a select that opens onto nothing else reads as broken. */}
              <Show when={workspaces()?.length !== 1} fallback={<>
                <span class="form-label">Fork into workspace</span>
                <p class="modal-hint">{workspaceLabel(workspaces()![0])}</p>
              </>}>
                <label class="form-label" for="fork-workspace">Fork into workspace</label>
                <select ref={workspaceSelect} id="fork-workspace" class="form-input" value={workspace()} disabled={phase() !== 'idle' || !workspaces()?.length} onChange={e => setWorkspace(e.currentTarget.value)}>
                  <For each={workspaces() ?? []}>{(w) => <option value={w.slug}>{workspaceLabel(w)}</option>}</For>
                </select>
              </Show>
              <Show when={workspaceProblem() && !workspaceResult.loading}><span class="form-error" role="alert">{workspaceProblem()}</span></Show>
            </Show>
          </Show>
          <Show when={phase() === 'waiting'}><p class="merge-preview" role="status">{LABELS[provider!]} is creating the fork…</p></Show>
          <Show when={fork() && (phase() === 'ready' || phase() === 'adding')}>
            <p class="merge-preview" role="status">Fork ready: <span class="mono">{fork()!.full_name}</span></p>
            <label class="form-label" for="fork-remote-name">Remote name</label>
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
