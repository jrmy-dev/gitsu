import { createEffect, createResource, createSignal, For, on, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { getActiveRepo } from '../../stores/repoStore';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';
import { settled } from '../../utils/resource';
import { LoadError } from '../LoadError';
import { validateRefName } from '../../utils/refNames';
import { splitRemoteBranch } from '../../utils/shellUtils';
import type { BranchInfo } from '../../types';
import type { RemoteInfo } from '../../utils/remotes';

export interface PushDialogProps {
  /** Local branch to push; null: the checked-out one. */
  branch: string | null;
}

/** Push a branch to a chosen remote under a chosen name, optionally tracking it. */
export function PushDialog(props: { repoId: string } & PushDialogProps) {
  const [data, { refetch }] = createResource(async () => {
    const [branches, remotes] = await Promise.all([
      invoke<BranchInfo[]>('cmd_list_branches', { repoId: props.repoId }),
      invoke<RemoteInfo[]>('cmd_get_remotes', { repoId: props.repoId }),
    ]);
    const local = branches.find(b => b.is_local && (props.branch ? b.name === props.branch : b.is_head)) ?? null;
    return { local, remotes: remotes.map(r => r.name) };
  });
  const branchName = () => settled(data)?.local?.name ?? props.branch ?? getActiveRepo()?.branch ?? '';
  const upstream = () => (settled(data)?.local?.upstream ? splitRemoteBranch(settled(data)!.local!.upstream!, settled(data)!.remotes) : null);
  const [remote, setRemote] = createSignal('');
  const [remoteBranch, setRemoteBranch] = createSignal('');
  const [track, setTrack] = createSignal(false);
  const [busy, setBusy] = createSignal(false);

  createEffect(on(() => settled(data), (d) => {
    if (!d || remote()) return;
    const up = upstream();
    setRemote(up?.remote ?? (d.remotes.includes('origin') ? 'origin' : d.remotes[0] ?? ''));
    setTrack(!up);
  }));
  // The name follows the remote: the upstream's name on the upstream remote, else the branch's.
  createEffect(on(remote, (r) => {
    const up = upstream();
    setRemoteBranch(up && up.remote === r ? up.branch : branchName());
  }));

  // Already tracking exactly this target: the option would be a no-op, so it is not offered.
  const alreadyTracked = () => !!upstream() && upstream()!.remote === remote() && upstream()!.branch === remoteBranch().trim();
  const nameError = () => validateRefName(remoteBranch(), 'branch');

  async function push() {
    if (busy() || nameError() || !remote()) return;
    setBusy(true);
    try {
      await exclusive(props.repoId, 'push', async () => {
        try {
          await invoke('cmd_push_to', {
            repoId: props.repoId, branch: branchName() || null, remote: remote(), remoteBranch: remoteBranch().trim(),
            setUpstream: track() && !alreadyTracked(), force: null, interactive: true,
          });
          showToast(`Pushed ${branchName()} to ${remote()}/${remoteBranch().trim()}`, 'success', track() && !alreadyTracked() ? 'Tracked as its upstream' : undefined);
          closeModal();
        } catch (e) {
          toastError(e, 'Push failed');
        }
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title={`Push ${branchName() || 'branch'}`}
      width={460}
      busy={busy()}
      onSubmit={push}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={busy() || !!nameError() || !remote()} onClick={push}>{busy() ? 'Pushing…' : 'Push'}</button>
        </>
      }
    >
      <div class="modal-form">
        <Show when={data.error}><LoadError error={data.error} fallback="Could not read the branches and remotes" onRetry={() => void refetch()} /></Show>
        <Show when={!data.loading && !data.error && !settled(data)?.remotes.length}><p class="modal-hint">This repository has no remote. Add one in the sidebar first.</p></Show>
        <label class="form-label" for="push-remote">Remote</label>
        <select id="push-remote" class="form-input" autofocus value={remote()} onChange={e => setRemote(e.currentTarget.value)}>
          <For each={settled(data)?.remotes ?? []}>{(r) => <option value={r} selected={r === remote()}>{r}</option>}</For>
        </select>
        <label class="form-label" for="push-name" style="margin-top:12px">Branch on the remote</label>
        <input id="push-name" class="form-input mono" classList={{ invalid: !!nameError() }} value={remoteBranch()} onInput={e => setRemoteBranch(e.currentTarget.value)} />
        <Show when={nameError()}><span class="form-error">{nameError()}</span></Show>
        <Show when={!alreadyTracked()}>
          <label class="form-checkbox" style="margin-top:12px">
            <input type="checkbox" checked={track()} onChange={e => setTrack(e.currentTarget.checked)} />
            Track {remote() || '…'}/{remoteBranch() || '…'} as upstream
          </label>
        </Show>
        <Show when={upstream()}>{(u) => <p class="modal-hint">Current upstream: <span class="mono">{u().remote}/{u().branch}</span></p>}</Show>
      </div>
    </ModalFrame>
  );
}
