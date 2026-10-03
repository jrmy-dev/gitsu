import { createSignal, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { activeModal, closeModal } from '../../stores/appStore';
import { getActiveRepo, selectedCommitSha } from '../../stores/repoStore';
import { asCommitSha } from '../graph/graphStore';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';
import { validateRefName } from '../../utils/refNames';

export function NewBranch() {
  // Graph context menu may pass { sha } to branch from a specific commit.
  const presetSha = () => (activeModal()?.props as { sha?: string } | undefined)?.sha;
  const startSha = presetSha() ?? asCommitSha(selectedCommitSha());

  const [name, setName] = createSignal('');
  const [touched, setTouched] = createSignal(false);
  const [base, setBase] = createSignal<'head' | 'commit'>(startSha ? 'commit' : 'head');
  const [checkout, setCheckout] = createSignal(true);
  const [loading, setLoading] = createSignal(false);

  const error = () => validateRefName(name(), 'branch');
  const canCreate = () => !error() && !loading();

  async function create() {
    setTouched(true);
    const repo = getActiveRepo();
    if (!repo || !canCreate()) return;
    const branch = name();
    const fromSha = base() === 'commit' && startSha ? startSha : null;
    setLoading(true);
    try {
      await exclusive(repo.id, 'create branch', async () => {
        try {
          await invoke('cmd_create_branch', { repoId: repo.id, name: branch, fromSha });
          if (checkout()) {
            try {
              await invoke('cmd_checkout', { repoId: repo.id, refName: branch });
            } catch (e) {
              toastError(e, `Created ${branch}, but checkout failed`);
              closeModal();
              return;
            }
          }
          showToast(
            checkout() ? `Switched to new branch ${branch}` : `Created branch ${branch}`,
            'success',
            fromSha ? `from ${fromSha.slice(0, 7)}` : `from ${repo.branch}`,
          );
          closeModal();
        } catch (e) {
          toastError(e, 'Could not create branch');
        }
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <ModalFrame
      title="New branch"
      width={460}
      busy={loading()}
      onSubmit={create}
      footer={
        <>
          <button class="btn-secondary" disabled={loading()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!canCreate()} onClick={create}>
            {loading() ? 'Creating…' : checkout() ? 'Create & checkout' : 'Create branch'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Branch name</label>
        <input
          class="form-input mono"
          classList={{ invalid: touched() && !!error() }}
          autofocus
          placeholder="feat/my-feature"
          value={name()}
          onInput={e => { setName(e.currentTarget.value); setTouched(true); }}
        />
        <Show when={touched() && error()}>
          <span class="form-error">{error()}</span>
        </Show>

        <label class="form-label" style="margin-top:12px">Start from</label>
        <label class="form-checkbox">
          <input type="radio" name="branch-base" checked={base() === 'head'} onChange={() => setBase('head')} />
          Current branch <span class="mono">{getActiveRepo()?.branch ?? 'HEAD'}</span>
        </label>
        <Show when={startSha}>
          <label class="form-checkbox" style="margin-top:4px">
            <input type="radio" name="branch-base" checked={base() === 'commit'} onChange={() => setBase('commit')} />
            Selected commit <span class="mono">{startSha!.slice(0, 7)}</span>
          </label>
        </Show>

        <label class="form-checkbox" style="margin-top:12px">
          <input type="checkbox" checked={checkout()} onChange={e => setCheckout(e.currentTarget.checked)} />
          Check out the new branch
        </label>
      </div>
    </ModalFrame>
  );
}
