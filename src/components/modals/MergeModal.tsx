import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { activeModal, appSettings, closeModal, openModal } from '../../stores/appStore';
import { commitDraft, getActiveRepo, selectedCommitSha, setCommitDraft } from '../../stores/repoStore';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';
import { mergePreview } from '../../utils/mergePreview';
import { predictionNote, type ConflictPrediction } from '../../utils/conflictPrediction';
import type { BranchInfo, CommitInfo, MergeResult, SquashResult } from '../../types';

// Enough history for a preview in most repositories; beyond it the preview is simply omitted.
const PREVIEW_COMMITS = 3000;

export interface ConflictModalProps {
  /** Branch / ref being merged in, used for the default merge commit message. */
  fromBranch?: string;
}

export function MergeModal() {
  const repo = () => getActiveRepo();
  // Callers (graph context menu, drag & drop, palette) may preselect the source branch and squash.
  const presets = activeModal()?.props as { fromBranch?: string; squash?: boolean } | undefined;
  const preset = () => presets?.fromBranch;
  const [fromBranch, setFromBranch] = createSignal('');
  const [message, setMessage] = createSignal('');
  const [squash, setSquash] = createSignal(!!presets?.squash);
  const [loading, setLoading] = createSignal(false);

  const [branches] = createResource(() => repo()?.id, async (repoId) => {
    try {
      const all = await invoke<BranchInfo[]>('cmd_list_branches', { repoId });
      const current = repo()?.branch;
      const usable = all.filter(b => b.name !== current && !b.name.endsWith('/HEAD'));
      const local = usable.filter(b => b.is_local);
      const remote = usable.filter(b => !b.is_local);
      // Default source: explicit preset, else the branch at the selected commit (graph or
      // sidebar selection), else the first other local branch.
      const sel = selectedCommitSha();
      const atSelection = sel ? (local.find(b => b.target_sha === sel) ?? remote.find(b => b.target_sha === sel)) : undefined;
      if (!fromBranch()) setFromBranch(preset() ?? atSelection?.name ?? local[0]?.name ?? remote[0]?.name ?? '');
      const head = all.find(b => b.is_local && b.is_head);
      return { local, remote, headSha: head?.target_sha ?? '' };
    } catch (e) {
      toastError(e, 'Could not load branches');
      return { local: [], remote: [], headSha: '' };
    }
  });

  const [history] = createResource(() => repo()?.id, (repoId) =>
    invoke<CommitInfo[]>('cmd_list_commits', { repoId, maxCount: PREVIEW_COMMITS }).catch(() => [] as CommitInfo[]));

  const preview = () => {
    const b = branches();
    const commits = history();
    const from = [...(b?.local ?? []), ...(b?.remote ?? [])].find(x => x.name === fromBranch());
    if (!b?.headSha || !from || !commits?.length) return null;
    return mergePreview(commits, b.headSha, from.target_sha);
  };
  // In-memory merge of the chosen branch: are conflicts expected?
  const [prediction] = createResource(
    () => (repo() && fromBranch() && appSettings().conflict_prediction ? { id: repo()!.id, from: fromBranch() } : undefined),
    ({ id, from }) => invoke<ConflictPrediction>('cmd_predict_conflicts', { repoId: id, target: from }).catch(() => null),
  );
  const predictionText = () => {
    const p = prediction.latest;
    return p && p.target === fromBranch() ? predictionNote(p, 'merge') : null;
  };

  const alreadyMerged = () => preview()?.incoming === 0;

  const previewText = () => {
    const p = preview();
    if (!p) return null;
    if (p.incoming === 0) return `${fromBranch()} is already merged — nothing to do.`;
    const n = `${p.incoming} commit${p.incoming === 1 ? '' : 's'}`;
    return p.fastForward ? `${n} to bring in · fast-forward (no merge commit)` : `${n} to bring in · creates a merge commit`;
  };

  /** Stages the combined changes and prefills an empty commit draft with the prepared message. */
  async function squashMerge(repoId: string, from: string) {
    try {
      const res = await invoke<SquashResult>('cmd_merge_squash', { repoId, fromBranch: from });
      closeModal();
      if (res.up_to_date) {
        showToast(`${from} is already merged`, 'info');
        return;
      }
      const [subject, ...rest] = res.message.trim().split('\n');
      if (!commitDraft().subject.trim()) {
        setCommitDraft(d => ({ ...d, type: '', scope: '', emoji: '', breaking: false, subject, body: rest.join('\n').trim() }));
      }
      if (res.conflicts.length) {
        showToast(`Squash merge of ${from} has ${res.conflicts.length} conflicting file${res.conflicts.length === 1 ? '' : 's'}`, 'warn', 'Resolve them, then commit from the commit panel.');
        openModal('conflicts');
      } else {
        showToast(`Staged ${res.commits} commit${res.commits === 1 ? '' : 's'} of ${from} as one change`, 'success', 'Review the message and commit from the commit panel.');
      }
    } catch (e) {
      toastError(e, 'Squash merge failed');
    }
  }

  async function merge() {
    const r = repo();
    const from = fromBranch();
    if (!r || !from || loading()) return;
    setLoading(true);
    if (squash()) {
      try {
        await exclusive(r.id, 'merge', () => squashMerge(r.id, from));
      } finally {
        setLoading(false);
      }
      return;
    }
    try {
      await exclusive(r.id, 'merge', async () => {
        try {
          const res = await invoke<MergeResult>('cmd_merge', {
            repoId: r.id,
            fromBranch: from,
            commitMessage: message().trim() || null,
          });
          closeModal();
          if (res.success) {
            showToast(`Merged ${from} into ${r.branch}`, 'success', res.message || undefined);
          } else {
            const n = res.conflicts.length;
            showToast(`Merge has ${n} conflicting file${n === 1 ? '' : 's'}`, 'warn', res.message || 'Resolve them, then complete the merge.');
            openModal('conflicts', { fromBranch: from } satisfies ConflictModalProps);
          }
        } catch (e) {
          toastError(e, 'Merge failed');
        }
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <ModalFrame
      title="Merge branch"
      width={460}
      busy={loading()}
      onSubmit={merge}
      footer={
        <>
          <button class="btn-secondary" disabled={loading()} onClick={closeModal}>Cancel</button>
          <Show when={alreadyMerged()}><span class="modal-why">Nothing to merge</span></Show>
          <button class="btn-primary" disabled={!fromBranch() || loading() || alreadyMerged()} onClick={merge}>
            {loading() ? 'Merging…' : squash() ? 'Squash and stage' : 'Merge'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">From branch</label>
        <select
          class="form-input"
          autofocus
          value={fromBranch()}
          disabled={branches.loading}
          onChange={e => setFromBranch(e.currentTarget.value)}
        >
          <Show when={branches()?.local.length}>
            <optgroup label="Local">
              <For each={branches()!.local}>{(b) => <option value={b.name} selected={b.name === fromBranch()}>{b.name}</option>}</For>
            </optgroup>
          </Show>
          <Show when={branches()?.remote.length}>
            <optgroup label="Remote">
              <For each={branches()!.remote}>{(b) => <option value={b.name} selected={b.name === fromBranch()}>{b.name}</option>}</For>
            </optgroup>
          </Show>
        </select>
        <Show when={!branches.loading && !branches()?.local.length && !branches()?.remote.length}>
          <p class="modal-hint">No other branches to merge.</p>
        </Show>
        <div class="merge-into">
          <span class="form-label merge-into-label">Into</span>
          <span class="merge-into-chip">{repo()?.branch || '(detached HEAD)'}</span>
          <span class="merge-into-note">(current branch)</span>
        </div>
        <Show when={previewText()} fallback={<p class="modal-hint">Fast-forwards when possible; otherwise creates a merge commit.</p>}>
          {(t) => <p class="merge-preview form-note info" classList={{ 'is-noop': alreadyMerged() }} role="status">{t()}</p>}
        </Show>
        <label class="form-checkbox" style="margin-top:12px">
          <input type="checkbox" checked={squash()} onChange={e => setSquash(e.currentTarget.checked)} />
          Squash into one change
        </label>
        <p class="modal-hint">Stages all its changes without a merge commit; you commit them yourself.</p>
        <Show when={predictionText()}>
          {(t) => <p class="merge-predict" classList={{ bad: prediction.latest?.status === 'conflicts' }} role="status">{t()}</p>}
        </Show>
        <label class="form-label" style="margin-top:12px">Commit message (optional)</label>
        <input
          class="form-input"
          placeholder={squash() ? `Squash commit of '${fromBranch()}' — prepared in the commit panel` : fromBranch() ? `Merge branch '${fromBranch()}'` : 'Merge branch…'}
          value={message()}
          disabled={preview()?.fastForward || squash()}
          title={squash() ? 'The squash message is prepared in the commit panel' : preview()?.fastForward ? 'A fast-forward creates no merge commit' : undefined}
          onInput={e => setMessage(e.currentTarget.value)}
        />
      </div>
    </ModalFrame>
  );
}
