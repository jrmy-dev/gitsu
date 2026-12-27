import { createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';
import { validateRefName } from '../../utils/refNames';
import type { RemoteCheckoutStatus } from '../../utils/refActions';

export interface DivergedCheckoutProps {
  remoteBranch: string;
  status: RemoteCheckoutStatus;
  /** Local branch names in use, for the new branch's name. */
  existing: string[];
}

type Choice = 'reset' | 'local' | 'new';

/** Checking out a remote branch whose local branch exists and points elsewhere. */
export function DivergedCheckout(props: { repoId: string } & DivergedCheckoutProps) {
  const st = props.status;
  const [choice, setChoice] = createSignal<Choice>(st.ahead === 0 ? 'reset' : 'local');
  const [confirmLoss, setConfirmLoss] = createSignal(false);
  const suggested = () => {
    let name = `${st.local}-remote`;
    for (let i = 2; props.existing.includes(name); i++) name = `${st.local}-remote-${i}`;
    return name;
  };
  const [newName, setNewName] = createSignal(suggested());
  const [busy, setBusy] = createSignal(false);
  const nameError = () => validateRefName(newName(), 'branch') ?? (props.existing.includes(newName().trim()) ? 'A branch with this name exists' : null);
  const blocked = () => (choice() === 'reset' && st.ahead > 0 && !confirmLoss()) || (choice() === 'new' && !!nameError());
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

  async function run() {
    if (busy() || blocked()) return;
    setBusy(true);
    try {
      await exclusive(props.repoId, 'checkout', async () => {
        try {
          if (choice() === 'reset') {
            const r = await invoke<{ local: string; backup: string | null }>('cmd_reset_branch_to_remote', { repoId: props.repoId, remoteBranch: props.remoteBranch, allowUnpushed: st.ahead > 0 });
            showToast(`Reset ${r.local} to ${props.remoteBranch} and checked it out`, 'success', r.backup ? `Your previous commits are kept in ${r.backup}` : undefined);
          } else if (choice() === 'local') {
            await invoke('cmd_checkout', { repoId: props.repoId, refName: st.local });
            showToast(`Checked out ${st.local}`, 'success', `It still differs from ${props.remoteBranch}.`);
          } else {
            const name = newName().trim();
            await invoke('cmd_create_branch', { repoId: props.repoId, name, fromSha: props.remoteBranch });
            await invoke('cmd_set_upstream', { repoId: props.repoId, branch: name, upstream: props.remoteBranch });
            await invoke('cmd_checkout', { repoId: props.repoId, refName: name });
            showToast(`Switched to new branch ${name}`, 'success', `Tracking ${props.remoteBranch}`);
          }
          closeModal();
        } catch (e) {
          toastError(e, 'Checkout failed');
        }
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title={`Check out “${props.remoteBranch}”`}
      width={540}
      busy={busy()}
      onSubmit={run}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" classList={{ 'confirm-danger': choice() === 'reset' && st.ahead > 0 }} disabled={busy() || blocked()} onClick={run}>
            {choice() === 'reset' ? 'Reset and check out' : choice() === 'local' ? `Check out ${st.local}` : 'Create and check out'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <p class="modal-hint">
          Your local branch <span class="mono">{st.local}</span> differs from <span class="mono">{props.remoteBranch}</span>:
          {' '}{st.ahead ? <>{plural(st.ahead, 'commit')} only on <span class="mono">{st.local}</span></> : `no commit of its own`}, {plural(st.behind, 'commit')} only on <span class="mono">{props.remoteBranch}</span>.
        </p>
        <label class="form-checkbox diverged-option">
          <input type="radio" name="diverged" checked={choice() === 'local'} onChange={() => setChoice('local')} />
          <span>Check out <span class="mono">{st.local}</span> as it is</span>
        </label>
        <label class="form-checkbox diverged-option">
          <input type="radio" name="diverged" checked={choice() === 'new'} onChange={() => setChoice('new')} />
          <span>Create a new local branch from <span class="mono">{props.remoteBranch}</span></span>
        </label>
        <Show when={choice() === 'new'}>
          <input class="form-input mono diverged-indent" aria-label="New branch name" value={newName()} onInput={e => setNewName(e.currentTarget.value)} />
          <Show when={nameError()}><span class="form-error">{nameError()}</span></Show>
        </Show>
        <label class="form-checkbox diverged-option" classList={{ 'diverged-danger': st.ahead > 0 }}>
          <input type="radio" name="diverged" checked={choice() === 'reset'} onChange={() => setChoice('reset')} />
          <span>Reset <span class="mono">{st.local}</span> to <span class="mono">{props.remoteBranch}</span></span>
        </label>
        <Show when={st.ahead > 0 && choice() !== 'reset'}>
          <p class="modal-hint diverged-indent">
            Removes {plural(st.ahead, 'local commit')} from <span class="mono">{st.local}</span>. A backup reference is kept.
          </p>
        </Show>
        <Show when={choice() === 'reset' && st.ahead > 0}>
          <div class="modal-hint diverged-indent">
            You lose {plural(st.ahead, 'local commit')}. They leave <span class="mono">{st.local}</span>; Gitsu keeps them under <span class="mono">refs/gitsu-backup/branches/{st.local}/…</span>:
            <pre class="confirm-detail"><For each={st.unpushed}>{(c) => <>{c}{'\n'}</>}</For>{st.ahead > st.unpushed.length ? `… and ${st.ahead - st.unpushed.length} more` : ''}</pre>
            <label class="form-checkbox">
              <input type="checkbox" checked={confirmLoss()} onChange={e => setConfirmLoss(e.currentTarget.checked)} />
              <span>Remove {plural(st.ahead, 'commit')} from <span class="mono">{st.local}</span></span>
            </label>
          </div>
        </Show>
        <Show when={choice() === 'reset' && st.is_head}>
          <p class="modal-hint diverged-indent">It is the current branch: its files are updated, and the reset is refused if it would overwrite local changes.</p>
        </Show>
      </div>
    </ModalFrame>
  );
}
