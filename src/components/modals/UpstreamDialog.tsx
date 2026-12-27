import { createResource, createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { setUpstream } from '../../utils/refActions';
import type { BranchInfo } from '../../types';
import type { RemoteInfo } from '../../utils/remotes';

export interface UpstreamDialogProps {
  branch: string;
  current: string | null;
}

/** Picks the remote branch a local branch tracks: an existing one, or `<remote>/<name>` to push later. */
export function UpstreamDialog(props: { repoId: string } & UpstreamDialogProps) {
  const [data] = createResource(async () => {
    const [branches, remotes] = await Promise.all([
      invoke<BranchInfo[]>('cmd_list_branches', { repoId: props.repoId }).catch(() => [] as BranchInfo[]),
      invoke<RemoteInfo[]>('cmd_get_remotes', { repoId: props.repoId }).catch(() => [] as RemoteInfo[]),
    ]);
    return { remoteBranches: branches.filter(b => !b.is_local && !b.name.endsWith('/HEAD')).map(b => b.name), remotes: remotes.map(r => r.name) };
  });
  const defaultValue = () => props.current ?? '';
  const [value, setValue] = createSignal(defaultValue());
  const [busy, setBusy] = createSignal(false);
  const valueError = () => {
    const v = value().trim();
    if (!v) return 'Choose a remote branch';
    const remotes = data()?.remotes ?? [];
    if (!remotes.some(r => v.startsWith(`${r}/`) && v.length > r.length + 1)) return 'Use <remote>/<branch> with a remote of this repository';
    return null;
  };
  const exists = () => data()?.remoteBranches.includes(value().trim()) ?? false;

  async function save(upstream: string | null) {
    if (busy() || (upstream !== null && valueError())) return;
    setBusy(true);
    try {
      if (await setUpstream(props.repoId, props.branch, upstream)) closeModal();
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title={`Set upstream for “${props.branch}”`}
      width={480}
      busy={busy()}
      onSubmit={() => save(value().trim())}
      footer={
        <>
          <Show when={props.current}>
            {/* Unsetting is a reversible setting, not a destructive action: no red. */}
            <button class="btn-secondary" style="margin-right:auto" disabled={busy()} onClick={() => save(null)}>Unset upstream</button>
          </Show>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={busy() || !!valueError()} onClick={() => save(value().trim())}>Set upstream</button>
        </>
      }
    >
      <div class="modal-form">
        <p class="modal-hint upstream-current">
          {props.current ? <>Currently tracking <span class="mono">{props.current}</span>.</> : 'This branch does not track a remote branch yet.'}
        </p>
        <p class="modal-hint upstream-help">Pull, push and the commit counts beside the branch use the upstream.</p>
        <label class="form-label" for="upstream-input">Remote branch</label>
        <input id="upstream-input" class="form-input mono" autofocus list="upstream-options" placeholder="origin/main" value={value()} onInput={e => setValue(e.currentTarget.value)} />
        <datalist id="upstream-options">
          <For each={data()?.remoteBranches ?? []}>{(b) => <option value={b} />}</For>
        </datalist>
        <Show when={value().trim() && valueError()}><span class="form-error">{valueError()}</span></Show>
        <Show when={!valueError() && !exists()}>
          <p class="modal-hint">This branch is not among the fetched remote branches: if it does not exist yet, the next push creates it.</p>
        </Show>
      </div>
    </ModalFrame>
  );
}
