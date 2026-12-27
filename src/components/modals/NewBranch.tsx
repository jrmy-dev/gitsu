import { createResource, createSignal, onMount, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { activeModal, closeModal } from '../../stores/appStore';
import { getActiveRepo, selectedCommitSha } from '../../stores/repoStore';
import { asCommitSha } from '../graph/graphStore';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';
import { validateRefName } from '../../utils/refNames';
import { commitSubject } from '../../utils/dialogCopy';
import type { BranchInfo, CommitDetailsInfo } from '../../types';

export function NewBranch() {
  // Graph context menu may pass { sha } to branch from a specific commit.
  const presetSha = () => (activeModal()?.props as { sha?: string } | undefined)?.sha;
  const startSha = presetSha() ?? asCommitSha(selectedCommitSha());

  // The branch switcher passes the name typed in its filter.
  const presetName = (activeModal()?.props as { name?: string } | undefined)?.name ?? '';
  const [name, setName] = createSignal(presetName);
  // A typed-in name is checked at once: "my branch" says why it cannot be created before any edit.
  const [touched, setTouched] = createSignal(!!presetName);
  const [base, setBase] = createSignal<'head' | 'commit'>(startSha ? 'commit' : 'head');
  const [checkout, setCheckout] = createSignal(true);
  const [loading, setLoading] = createSignal(false);

  const [startCommit] = createResource(
    () => (startSha && getActiveRepo() ? { repoId: getActiveRepo()!.id, sha: startSha } : null),
    (k) => invoke<CommitDetailsInfo>('cmd_get_commit_details', k).catch(() => null),
  );

  const [existing, setExisting] = createSignal<string[]>([]);
  onMount(async () => {
    const repo = getActiveRepo();
    if (!repo) return;
    try {
      const all = await invoke<BranchInfo[]>('cmd_list_branches', { repoId: repo.id });
      setExisting(all.filter(b => b.is_local).map(b => b.name));
    } catch { /* validation falls back to the backend error on submit */ }
  });

  const error = () => validateRefName(name(), 'branch')
    ?? (existing().includes(name().trim()) ? `A branch named “${name().trim()}” already exists` : null);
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
          {/* Once the field shows its own error, the footer does not repeat it. */}
          <Show when={!name().trim() && !loading() && !touched()}><span class="modal-why" id="newbranch-why">Enter a branch name</span></Show>
          <button class="btn-primary" disabled={!canCreate()} aria-busy={loading() ? 'true' : undefined} aria-describedby={!name().trim() && !touched() ? 'newbranch-why' : undefined} onClick={create}>
            {loading() ? 'Creating…' : checkout() ? 'Create and check out' : 'Create branch'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label" for="newbranch-name">Branch name</label>
        <input
          id="newbranch-name"
          class="form-input mono"
          classList={{ invalid: touched() && !!error() }}
          aria-invalid={touched() && !!error()}
          autofocus
          placeholder="feat/my-feature"
          value={name()}
          onInput={e => { setName(e.currentTarget.value); setTouched(true); }}
        />
        <Show when={touched() && error()}>
          <span class="form-error" role="alert">{error()}</span>
        </Show>

        {/* A radio group needs two options: with no commit selected the start point is a plain statement. */}
        <Show
          when={startSha}
          fallback={<p class="modal-hint" style="margin-top:12px">Starts from <span class="mono">{getActiveRepo()?.branch ?? 'HEAD'}</span></p>}
        >
          {/* The caption names the radio group: a <label> with no control of its own named nothing. */}
          <div class="form-label" id="newbranch-base-label" style="margin-top:12px">Start from</div>
          <div class="nb-base-radios" role="radiogroup" aria-labelledby="newbranch-base-label">
            <label class="form-checkbox">
              <input type="radio" name="branch-base" checked={base() === 'head'} onChange={() => setBase('head')} />
              Current branch <span class="mono">{getActiveRepo()?.branch ?? 'HEAD'}</span>
            </label>
            <label class="form-checkbox">
              <input type="radio" name="branch-base" checked={base() === 'commit'} onChange={() => setBase('commit')} />
              Commit <span class="mono">{startSha!.slice(0, 7)}</span>
              <Show when={startCommit()}>{(c) => <span class="form-checkbox-note" title={c().message_short ?? c().message}>{commitSubject(c().message_short ?? c().message, 48)}</span>}</Show>
            </label>
          </div>
        </Show>

        <label class="form-checkbox" style="margin-top:12px">
          <input type="checkbox" checked={checkout()} onChange={e => setCheckout(e.currentTarget.checked)} />
          Check out the new branch
        </label>
      </div>
    </ModalFrame>
  );
}
