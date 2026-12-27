import { createResource, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { activeRepoId, getActiveRepo, repoVersion } from '../stores/repoStore';
import { activeModal, openModal } from '../stores/appStore';
import { confirm, withShas } from './ConfirmDialog';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import { abortCopy } from '../utils/dialogCopy';
import { exclusive } from '../gitActions';
import { togglePanel } from '../stores/layoutStore';
import { requestComposerFocus } from '../utils/composerState';
import { Icon } from '../icons';
import type { ConflictDetails, ConflictFile, RebaseProgress, RebaseResult } from '../types';

export type RepoOpState = 'merge' | 'cherry-pick' | 'revert' | 'rebase' | 'am' | 'none';

const OP_LABEL: Record<Exclude<RepoOpState, 'none'>, string> = {
  'merge': 'Merge',
  'cherry-pick': 'Cherry-pick',
  'revert': 'Revert',
  'rebase': 'Rebase',
  'am': 'Patch application',
};

export const opLabel = (kind: RepoOpState) => (kind === 'none' ? 'Operation' : OP_LABEL[kind]);

/** The banner's glyph for a paused operation (conflicts show the warning triangle instead). */
const opIcon = (kind: RepoOpState) =>
  kind === 'merge' ? Icon.merge(14) : kind === 'cherry-pick' ? Icon.cherry(14) : kind === 'revert' ? Icon.revert(14) : kind === 'none' ? Icon.warning(14) : Icon.rebase(14);

/** Maps cmd_get_operation_state to the states this UI handles (bisect has its own banner). */
export function toOpState(raw: string): RepoOpState {
  switch (raw) {
    case 'merge': case 'cherry-pick': case 'revert': case 'rebase': case 'am': return raw;
    default: return 'none';
  }
}

export interface RepoStateInfo {
  kind: RepoOpState;
  conflicts: number;
}

export async function detectRepoState(repoId: string): Promise<RepoStateInfo> {
  const [raw, conflicts] = await Promise.all([
    invoke<string>('cmd_get_operation_state', { repoId }).catch(() => 'clean'),
    invoke<ConflictFile[]>('cmd_get_conflicts', { repoId }).catch(() => [] as ConflictFile[]),
  ]);
  return { kind: toOpState(raw), conflicts: conflicts.length };
}

/** cmd_abort_merge resets merge / cherry-pick / revert (like `reset --merge`); rebase and `git am` have their own abort. */
export const abortCommand = (kind: RepoOpState) => (continuesWithSequencer(kind) ? 'cmd_abort_rebase' : 'cmd_abort_merge');

/** Operations replaying commits one by one, where the current commit can be skipped. */
export const canSkipStep = (kind: RepoOpState) => kind === 'rebase' || kind === 'am' || kind === 'cherry-pick' || kind === 'revert';

/** Rebase and `git am` go on with cmd_continue_rebase (no commit of their own to write). */
export const continuesWithSequencer = (kind: RepoOpState) => kind === 'rebase' || kind === 'am';

/**
 * Banner text for a paused rebase / `git am`: why it stopped and where. `nothingStaged`: the
 * index has no change, so a stopped `git am` cannot continue (its patch did not apply and
 * left no conflict to resolve, e.g. `--3way` without the blobs it needs).
 */
export function progressLabel(kind: RepoOpState, conflicts: number, p: RebaseProgress | null, nothingStaged = false): string {
  // One order for every operation: the state, the commit, the step. A truncation then eats the subject, never the state.
  const line = (state: string) => [state, p?.commit, p?.step && p.total ? `step ${p.step}/${p.total}` : ''].filter(Boolean).join(' · ');
  if (conflicts) return line(`${conflicts} conflicted file${conflicts === 1 ? '' : 's'}`);
  if (p?.kind === 'edit') return line('stopped to edit');
  if (kind === 'am' && nothingStaged) return line('patch could not be applied');
  if (continuesWithSequencer(kind)) return line('ready to continue');
  return 'ready to commit';
}

/** What to do before Continue, kept out of the one-line banner text and in the button's tooltip. */
export function continueHint(kind: RepoOpState, p: RebaseProgress | null, nothingStaged = false): string | undefined {
  if (p?.kind === 'edit') return 'Amend or split the commit, then continue';
  if (kind === 'am' && nothingStaged) return 'The patch did not apply: skip it or abort';
  return undefined;
}

/** "abc1234 subject" out of the backend's "Cherry-picked commit abc1234 subject" / "Revert of abc1234 subject". */
export function operationCommit(kind: RepoOpState, label: string | null | undefined): string | null {
  if (!label || (kind !== 'cherry-pick' && kind !== 'revert')) return null;
  const text = label.replace(/^(Cherry-picked commit|Revert of)\s*/i, '').trim();
  return text || null;
}

/** Banner detail: which commit a cherry-pick / revert is applying, then where it stands. */
export function operationMeta(kind: RepoOpState, commit: string | null, progress: string): string {
  if (!commit) return progress;
  return `${kind === 'revert' ? 'Reverting' : 'Cherry-picking'} ${commit} · ${progress}`;
}

/**
 * Continues a paused rebase or `git am`. When it stops again on conflicts the resolver
 * opens. Resolves true when the operation finished.
 */
export async function continueSequencer(repoId: string, kind: RepoOpState): Promise<boolean> {
  let done = false;
  await exclusive(repoId, 'continue', async () => {
    try {
      const res = await invoke<RebaseResult>('cmd_continue_rebase', { repoId });
      done = res.success;
      if (res.success) showToast(`${opLabel(kind)} completed`, 'success', res.message || undefined);
      else if (res.conflicts.length) { showToast(`${opLabel(kind)} stopped on conflicts`, 'warn', res.message); openModal('conflicts'); }
      else showToast(`${opLabel(kind)} paused`, 'info', res.message);
    } catch (e) {
      toastError(e, `Could not continue the ${opLabel(kind).toLowerCase()}`);
    }
  });
  return done;
}

/**
 * Drops the commit the paused rebase / cherry-pick / revert is applying and goes on.
 * Resolves true when the operation then finished.
 */
export async function skipCurrentStep(repoId: string, kind: RepoOpState): Promise<boolean> {
  const ok = await confirm({
    title: 'Skip this commit?',
    message: `The commit being applied is dropped (its changes are discarded) and the ${opLabel(kind).toLowerCase()} continues with the next one.`,
    confirmLabel: 'Skip commit',
    dangerConfirm: true,
  });
  if (!ok) return false;
  let done = false;
  await exclusive(repoId, 'skip', async () => {
    try {
      const res = await invoke<RebaseResult>('cmd_skip_rebase_step', { repoId });
      done = res.success;
      if (res.success) showToast(`${opLabel(kind)} completed`, 'success', res.message || undefined);
      else showToast('Commit skipped', 'info', res.message || `${res.conflicts.length} conflicted file${res.conflicts.length === 1 ? '' : 's'} in the next commit.`);
    } catch (e) {
      toastError(e, 'Skip failed');
    }
  });
  return done;
}

async function opCommitLabel(repoId: string, kind: RepoOpState): Promise<string | null> {
  try {
    const first = (await invoke<ConflictFile[]>('cmd_get_conflicts', { repoId }))[0];
    if (!first) return null;
    const d = await invoke<ConflictDetails>('cmd_get_conflict_details', { repoId, path: first.path });
    return operationCommit(kind, d.theirs_label);
  } catch {
    return null;
  }
}

/** Persistent strip shown while a merge/rebase is in progress or conflicts are left in the index. */
export function RepoStateBanner() {
  const [state, { refetch }] = createResource(
    () => {
      const id = activeRepoId();
      // Re-check after every repo mutation and when the conflict modal closes.
      return id ? { id, v: repoVersion(), modal: activeModal()?.name } : null;
    },
    async ({ id }) => {
      const st = await detectRepoState(id).catch(() => ({ kind: 'none', conflicts: 0 }) as RepoStateInfo);
      const progress = continuesWithSequencer(st.kind)
        ? await invoke<RebaseProgress | null>('cmd_get_rebase_progress', { repoId: id }).catch(() => null)
        : null;
      const commit = (st.kind === 'cherry-pick' || st.kind === 'revert') && st.conflicts > 0
        ? await opCommitLabel(id, st.kind)
        : null;
      return { repoId: id, ...st, progress, commit };
    },
  );

  // `latest` survives a repo switch: never show the previous repository's operation.
  const visible = () => {
    const s = state.latest;
    return !!s && s.repoId === activeRepoId() && (s.kind !== 'none' || s.conflicts > 0);
  };

  const label = () => {
    const s = state.latest!;
    const what = s.kind === 'none' ? 'Unresolved conflicts' : `${opLabel(s.kind)} in progress`;
    // A conflicted cherry-pick or revert names its commit after the count, like a rebase does.
    const progress: RebaseProgress | null = s.commit && s.conflicts ? { kind: 'conflicts', commit: s.commit, step: null, total: null } : s.progress;
    const meta = operationMeta(s.kind, s.conflicts ? null : s.commit, progressLabel(s.kind, s.conflicts, progress, (getActiveRepo()?.staged_count ?? 0) === 0));
    // The detail opens its own line in the banner: "Ready to commit", "Stopped to edit at …".
    return { what, meta: meta.charAt(0).toUpperCase() + meta.slice(1) };
  };

  async function abort() {
    const id = activeRepoId();
    const kind = state.latest?.kind;
    if (!id || !kind || kind === 'none') return;
    const ok = await confirm(abortCopy(opLabel(kind).toLowerCase(), getActiveRepo()?.branch));
    if (!ok) return;
    try {
      await exclusive(id, 'abort', async () => {
        try {
          await invoke(abortCommand(kind), { repoId: id });
          showToast(`${opLabel(kind)} aborted`, 'info');
        } catch (e) {
          toastError(e, 'Abort failed');
        }
      });
    } finally {
      refetch();
    }
  }

  /**
   * Without conflicts a rebase / `git am` continues right away (e.g. after an edit stop); a merge, cherry-pick or revert
   * is concluded by the composer, which keeps the only primary button: this one hands it the focus.
   */
  async function primary() {
    const s = state.latest;
    const id = activeRepoId();
    if (!s || !id) return;
    if (s.conflicts) { openModal('conflicts'); return; }
    if (!continuesWithSequencer(s.kind)) {
      // No composer on screen (right panel hidden): show the panel; the composer takes the focus once its input is mounted.
      const subject = document.querySelector<HTMLInputElement>('.composer-subject-input');
      if (subject) subject.focus();
      else { togglePanel('right', false); requestComposerFocus(); }
      return;
    }
    await continueSequencer(id, s.kind);
    refetch();
  }

  async function skip() {
    const id = activeRepoId();
    const kind = state.latest?.kind;
    if (!id || !kind || !canSkipStep(kind)) return;
    await skipCurrentStep(id, kind);
    refetch();
  }

  return (
    <Show when={visible()}>
      <div class="repo-state-banner" classList={{ 'is-conflicted': state.latest!.conflicts > 0 }} role="status">
        {/* One glyph slot, so the title never shifts: the warning triangle when files conflict, else the operation's icon
            (a paused operation waiting for the user is not a warning). */}
        <span class="repo-state-icon" aria-hidden="true">{state.latest!.conflicts > 0 ? Icon.warning(14) : opIcon(state.latest!.kind)}</span>
        <span class="repo-state-title">{label().what}</span>
        <span class="repo-state-meta" title={label().meta}>{withShas(label().meta)}</span>
        <div style="flex:1" />
        {/* Only Continue is primary: Resolve conflicts… repeats the staging Conflicts section, and the commit's primary is the composer's. */}
        <button class={!state.latest!.conflicts && continuesWithSequencer(state.latest!.kind) ? 'btn-primary' : 'btn-secondary'} onClick={primary}
          title={state.latest!.conflicts ? undefined : continueHint(state.latest!.kind, state.latest!.progress, (getActiveRepo()?.staged_count ?? 0) === 0)}>
          {state.latest!.conflicts ? 'Resolve conflicts…' : continuesWithSequencer(state.latest!.kind) ? 'Continue' : `Commit ${opLabel(state.latest!.kind).toLowerCase()}`}
        </button>
        <Show when={canSkipStep(state.latest!.kind)}>
          <button class="btn-secondary repo-state-abort" title="Drop the commit being applied and continue" onClick={skip}>Skip commit</button>
        </Show>
        <Show when={state.latest!.kind !== 'none'}>
          {/* Neutral at rest like Skip commit: its confirm carries the danger. */}
          <button class="btn-secondary repo-state-abort" onClick={abort}>Abort {opLabel(state.latest!.kind).toLowerCase()}</button>
        </Show>
      </div>
    </Show>
  );
}
