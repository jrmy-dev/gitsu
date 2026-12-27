import { createSignal, createResource, createUniqueId, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { activeModal, closeModal } from '../../stores/appStore';
import { getActiveRepo, selectedCommitSha } from '../../stores/repoStore';
import { asCommitSha } from '../graph/graphStore';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { openConflictsIfNeeded } from '../../gitActions';
import { cherryPickBlocker } from '../cherryPickPlan';
import type { CommitDetailsInfo } from '../../types';

export function CherryPickModal() {
  // Pairs each visible label with its field, so the field is named by it (not by its placeholder).
  const fid = createUniqueId();
  // Graph drag & drop may pass the commit SHA as modal props.
  const preset = () => {
    const p = activeModal()?.props;
    return typeof p === 'string' ? p : (p as { sha?: string } | undefined)?.sha;
  };
  const [sha, setSha] = createSignal(preset() ?? asCommitSha(selectedCommitSha()) ?? '');
  const [loading, setLoading] = createSignal(false);

  // Shows which commit will be applied; silently empty while the user is typing a partial SHA.
  const [commit] = createResource(
    () => {
      const id = getActiveRepo()?.id;
      const s = sha().trim();
      return id && s.length >= 7 ? { id, s } : null;
    },
    async ({ id, s }) => {
      try { return await invoke<CommitDetailsInfo>('cmd_get_commit_details', { repoId: id, sha: s }); }
      catch { return null; }
    },
  );

  const blocker = () => cherryPickBlocker(sha(), commit.loading ? undefined : sha().trim().length >= 7 ? commit() != null : undefined, commit.loading);

  async function pick() {
    const r = getActiveRepo();
    const input = sha().trim();
    if (!r || !input || loading() || blocker()) return;
    setLoading(true);
    try {
      await exclusive(r.id, 'cherry-pick', async () => {
        try {
          await invoke('cmd_cherry_pick', { repoId: r.id, commitSha: input });
          showToast(`Cherry-picked ${(commit()?.sha ?? input).slice(0, 7)} onto ${r.branch}`, 'success', commit()?.message_short);
          closeModal();
        } catch (e) {
          // Opening the resolver replaces this modal; other errors keep it open for a retry.
          if (await openConflictsIfNeeded(r.id)) {
            showToast('Cherry-pick stopped on conflicts', 'warn', errorMessage(e));
          } else {
            toastError(e, 'Cherry-pick failed');
          }
        }
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <ModalFrame
      title="Cherry-pick"
      width={460}
      busy={loading()}
      onSubmit={pick}
      footer={
        <>
          <button class="btn-secondary" disabled={loading()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!!blocker() || loading()} aria-busy={loading() ? 'true' : undefined} onClick={pick}>
            {loading() ? 'Applying…' : 'Cherry-pick'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label" for={`${fid}-sha`}>Commit SHA</label>
        <input
          id={`${fid}-sha`}
          class="form-input mono"
          autofocus
          placeholder="e.g. abc1234"
          value={sha()}
          onInput={e => setSha(e.currentTarget.value)}
        />
        <Show when={sha().trim() && blocker()}>
          {(why) => <p class="form-error" role="status">{why()}</p>}
        </Show>
        <Show when={commit()}>
          {(c) => (
            <div class="modal-commit-preview">
              <span class="mono">{c().sha.slice(0, 7)}</span>
              <span class="modal-commit-subject">{c().message_short}</span>
              <span class="modal-commit-author">{c().author}</span>
            </div>
          )}
        </Show>
        <p class="modal-hint">
          Apply the changes from this commit onto {getActiveRepo()?.branch ?? 'the current branch'} as a new commit.
        </p>
      </div>
    </ModalFrame>
  );
}
