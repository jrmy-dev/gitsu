// Several selected commits: compare two of them (or one with the working copy), cherry-pick
// them oldest first, revert them newest first — one operation under the repository lock,
// stopping at the first conflict (the resolver opens) or error.
import { createResource, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive, openConflictsIfNeeded } from '../../gitActions';
import { openModal } from '../../stores/appStore';
import { confirm } from '../ConfirmDialog';
import { revertCommitsPrompt } from '../../utils/dialogCopy';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { actionNote, MenuHeader, MenuItem, MenuNote, MenuSep, MenuShell } from './GraphMenu';
import { WIP_SHA } from './graphModel';
import { selectionTitle, type CompareTarget } from './selection';
import type { RewriteKind } from './rewrite';
import { exportCommits } from '../../patches';
import { explainCommits } from '../../actions/aiActions';
import { rebaseCurrentOnto } from '../../utils/refActions';
import { loadRebaseOntoState, rebaseOntoCommitReason, replayedHint } from '../../utils/rebaseOnto';

const shortSha = (sha: string) => (sha === WIP_SHA ? 'working copy' : sha.slice(0, 7));
const short = shortSha;

/** How a commit is named in messages: the short SHA by default, "abc1234 subject" when the caller knows it. */
export type Namer = (sha: string) => string;

export function openCompare(c: NonNullable<CompareTarget>): void {
  openModal('compare', { base: c.base, target: c.target });
}

/** The commit's changes are already on the branch: nothing was applied, nothing is in progress. */
export const isAlreadyApplied = (e: unknown) => /^Nothing to cherry-pick/i.test(errorMessage(e));

/**
 * Applies `shas` one by one with `cmd`; stops at the first failure. A commit whose changes
 * are already on the branch is skipped and reported.
 */
async function applyEach(repoId: string, shas: string[], cmd: 'cmd_cherry_pick' | 'cmd_revert', verb: string, short: Namer = shortSha): Promise<void> {
  await exclusive(repoId, verb.toLowerCase(), async () => {
    let done = 0;
    const skipped: string[] = [];
    for (const sha of shas) {
      try {
        await invoke(cmd, { repoId, commitSha: sha });
        done++;
      } catch (e) {
        if (cmd === 'cmd_cherry_pick' && isAlreadyApplied(e)) { skipped.push(sha); continue; }
        const rest = shas.length - done - skipped.length - 1;
        const detail = `${done} of ${shas.length} applied before ${short(sha)}${rest ? `; ${rest} not applied` : ''}.`;
        if (await openConflictsIfNeeded(repoId)) showToast(`${verb} stopped on conflicts`, 'warn', detail);
        else toastError(e, `${verb} failed at ${short(sha)} (${detail})`);
        return;
      }
    }
    const note = skipped.length
      ? `${skipped.map(short).join(' ')} skipped: ${skipped.length === 1 ? 'its changes are' : 'their changes are'} already on the branch.`
      : undefined;
    showToast(`${verb === 'Cherry-pick' ? 'Cherry-picked' : 'Reverted'} ${done} commit${done === 1 ? '' : 's'}`, done ? 'success' : 'info', note);
  });
}

export async function cherryPickMany(repoId: string, oldestFirst: string[], name: Namer = shortSha): Promise<void> {
  if (!oldestFirst.length) return;
  await applyEach(repoId, oldestFirst, 'cmd_cherry_pick', 'Cherry-pick', name);
}

export async function revertMany(repoId: string, newestFirst: string[], name: Namer = shortSha): Promise<void> {
  if (!newestFirst.length) return;
  const ok = await confirm({ ...revertCommitsPrompt(newestFirst), detail: newestFirst.map(name).join('\n') });
  if (ok) await applyEach(repoId, newestFirst, 'cmd_revert', 'Revert', name);
}

interface MultiCommitMenuProps {
  repoId:      string;
  count:       number;
  compare:     CompareTarget;
  oldestFirst: string[];
  newestFirst: string[];
  /** Squash / drop of the selection: true, or why not. */
  rewrite?:    (kind: RewriteKind) => true | string;
  onRewrite?:  (kind: RewriteKind) => void;
  /** Label of a commit in confirmations (short SHA and subject). */
  commitName?: Namer;
  /** Opens the interactive cherry-pick panel with the selection. */
  onPickInteractive?: () => void;
  /** Selected commits the current branch does not contain yet, oldest first (default: all of them). */
  picks?:      string[];
  /** Name of the current branch, for the reason when it already contains every selected commit. */
  current?:    string | null;
  x:           number;
  y:           number;
  onClear:     () => void;
  onClose:     () => void;
}

export function MultiCommitMenu(props: MultiCommitMenuProps): JSX.Element {
  // Snapshot: actions run after onClose() unmounts the menu.
  const { repoId, compare, oldestFirst, newestFirst, rewrite, onRewrite, onPickInteractive, commitName } = props;
  const picks = props.picks ?? oldestFirst;
  const can = (kind: RewriteKind) => rewrite?.(kind) ?? 'Not available here';
  const plural = (n: number) => `${n} commit${n === 1 ? '' : 's'}`;
  const none = (list: string[]) => (list.length ? undefined : 'Select at least one commit');
  const pickReason = () => none(oldestFirst) ?? (picks.length ? undefined : `${props.current ?? 'The current branch'} already contains these commits`);
  // Squash and drop are refused for the same reason in most cases (merge commit, other branch): say it once.
  const sharedRewriteReason = () => { const s = can('squash'); return s !== true && s === can('drop') ? s : undefined; };
  const act = (fn: () => unknown) => () => { props.onClose(); void fn(); };
  // Rebase the current branch onto the newest selected commit (the tip of the selection).
  const newest = newestFirst[0];
  const [rebaseState] = createResource(() => (newest ? repoId : null), id => loadRebaseOntoState(id, newest, false));
  const rebaseReason = (): true | string => {
    const s = rebaseState();
    if (!s) return rebaseState.loading ? 'Checking the branch…' : 'Cannot tell what a rebase would do here';
    return rebaseOntoCommitReason(s);
  };
  const rebaseOnto = act(async () => {
    const s = rebaseState();
    if (s?.current && newest) await rebaseCurrentOnto(repoId, newest, s.current);
  });
  const copy = act(async () => {
    try { await navigator.clipboard.writeText(newestFirst.join('\n')); showToast('SHAs copied', 'success'); }
    catch (e) { toastError(e, 'Copy failed'); }
  });
  return (
    <MenuShell x={props.x} y={props.y} onClose={props.onClose}>
      <MenuHeader title={selectionTitle(props.count, oldestFirst.length)} />
      <Show when={compare}>
        {(c) => <MenuItem label={`Compare ${short(c().base)} … ${short(c().target)}`} onClick={act(() => openCompare(c()))} />}
      </Show>
      {/* Both cherry-pick rows would be refused for the same lasting reason: the note says it and the rows are left out. */}
      <Show when={pickReason()} fallback={<>
        <MenuItem label={`Cherry-pick ${plural(picks.length)}`}
          title={picks.length < oldestFirst.length ? `${oldestFirst.length - picks.length} already in ${props.current ?? 'the current branch'}` : 'Applied oldest first'}
          onClick={act(() => cherryPickMany(repoId, picks))} />
        <MenuItem label="Interactive cherry-pick…" disabled={!onPickInteractive}
          title={onPickInteractive ? 'Reorder or drop commits before applying them' : 'Interactive cherry-pick is not available here'} onClick={act(() => onPickInteractive?.())} />
      </>}>
        {(r) => <MenuNote text={actionNote(['Cherry-pick'], r())} />}
      </Show>
      {/* A lasting refusal hides the row; only a pending check keeps it, disabled. */}
      <Show when={newest && (!rebaseState() || rebaseReason() === true)}>
        <MenuItem label={`Rebase ${rebaseState()?.current ?? 'current branch'} onto ${short(newest)}…`}
          disabled={rebaseReason() !== true}
          title={rebaseReason() === true ? (rebaseState() ? replayedHint(rebaseState()!.replay) : undefined) : String(rebaseReason())} onClick={rebaseOnto} />
      </Show>
      <MenuItem label={`Revert ${plural(newestFirst.length)}…`} disabled={!newestFirst.length} title={none(newestFirst) ?? 'Reverted newest first'} onClick={act(() => revertMany(repoId, newestFirst, commitName))} />
      {/* Squash and drop refused for one reason: the note says it and both rows are left out. */}
      <Show when={sharedRewriteReason()} fallback={
        <MenuItem label={`Squash ${plural(oldestFirst.length)}…`} disabled={can('squash') !== true} title={can('squash') === true ? undefined : String(can('squash'))} onClick={act(() => onRewrite?.('squash'))} />
      }>
        {(r) => <MenuNote text={actionNote(['Squash', 'Drop'], r())} />}
      </Show>
      <MenuItem label={`Explain ${plural(oldestFirst.length)} with AI`} disabled={!oldestFirst.length} title={none(oldestFirst)} onClick={act(() => explainCommits(oldestFirst))} />
      <MenuSep />
      <Show when={!sharedRewriteReason()}>
        {/* Undo brings dropped commits back: not red. */}
        <MenuItem label={`Drop ${plural(oldestFirst.length)}…`} disabled={can('drop') !== true} title={can('drop') === true ? undefined : String(can('drop'))} onClick={act(() => onRewrite?.('drop'))} />
        <MenuSep />
      </Show>
      <MenuItem label="Export as patch series…" disabled={!oldestFirst.length} title={none(oldestFirst) ?? 'One .patch file per commit, in a folder'} onClick={act(() => exportCommits(repoId, oldestFirst, [], 'folder'))} />
      <MenuItem label="Export as one patch file…" disabled={!oldestFirst.length} title={none(oldestFirst) ?? 'All commits in one mbox file'} onClick={act(() => exportCommits(repoId, oldestFirst, [], 'file'))} />
      <MenuItem label="Copy SHAs" disabled={!newestFirst.length} title={none(newestFirst)} onClick={copy} />
      <MenuItem label="Clear selection" hint="Esc" onClick={act(props.onClear)} />
    </MenuShell>
  );
}
