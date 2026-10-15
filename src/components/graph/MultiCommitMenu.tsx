// Several selected commits: compare two of them (or one with the working copy), cherry-pick
// them oldest first, revert them newest first — one operation under the repository lock,
// stopping at the first conflict (the resolver opens) or error.
import { Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive, openConflictsIfNeeded } from '../../gitActions';
import { openModal } from '../../stores/appStore';
import { confirm } from '../ConfirmDialog';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { MenuHeader, MenuItem, MenuSep, MenuShell } from './GraphMenu';
import { WIP_SHA } from './graphModel';
import type { CompareTarget } from './selection';
import type { RewriteKind } from './rewrite';
import { exportCommits } from '../../patches';
import { explainCommits } from '../../actions/aiActions';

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
  const ok = await confirm({
    title: `Revert ${newestFirst.length} commits`,
    message: 'Create one revert commit per selected commit, newest first?',
    detail: newestFirst.map(name).join('\n'),
    confirmLabel: 'Revert',
  });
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
  /** Opens the interactive cherry-pick panel with the selection. */
  onPickInteractive?: () => void;
  x:           number;
  y:           number;
  onClear:     () => void;
  onClose:     () => void;
}

export function MultiCommitMenu(props: MultiCommitMenuProps): JSX.Element {
  // Snapshot: actions run after onClose() unmounts the menu.
  const { repoId, compare, oldestFirst, newestFirst, rewrite, onRewrite, onPickInteractive } = props;
  const can = (kind: RewriteKind) => rewrite?.(kind) ?? 'Not available here';
  const act = (fn: () => unknown) => () => { props.onClose(); void fn(); };
  const copy = act(async () => {
    try { await navigator.clipboard.writeText(newestFirst.join('\n')); showToast('SHAs copied', 'success'); }
    catch (e) { toastError(e, 'Copy failed'); }
  });
  return (
    <MenuShell x={props.x} y={props.y} onClose={props.onClose}>
      <MenuHeader kind="Selection" title={`${props.count} rows selected`} sub={`${oldestFirst.length} commit${oldestFirst.length === 1 ? '' : 's'}`} />
      <Show when={compare}>
        {(c) => <MenuItem label={`Compare ${short(c().base)} … ${short(c().target)}`} onClick={act(() => openCompare(c()))} />}
      </Show>
      <MenuItem label={`Cherry-pick ${oldestFirst.length} commits`} hint="oldest first" disabled={!oldestFirst.length} onClick={act(() => cherryPickMany(repoId, oldestFirst))} />
      <MenuItem label="Cherry-pick interactively…" hint="reorder, drop" disabled={!oldestFirst.length || !onPickInteractive} onClick={act(() => onPickInteractive?.())} />
      <MenuItem label={`Revert ${newestFirst.length} commits…`} hint="newest first" disabled={!newestFirst.length} onClick={act(() => revertMany(repoId, newestFirst))} />
      <MenuItem label={`Squash ${oldestFirst.length} commits…`} disabled={can('squash') !== true} title={can('squash') === true ? undefined : String(can('squash'))} onClick={act(() => onRewrite?.('squash'))} />
      <MenuItem label={`Explain ${oldestFirst.length} commits with AI`} disabled={!oldestFirst.length} onClick={act(() => explainCommits(oldestFirst))} />
      <MenuSep />
      <MenuItem label={`Drop ${oldestFirst.length} commits…`} danger disabled={can('drop') !== true} title={can('drop') === true ? undefined : String(can('drop'))} onClick={act(() => onRewrite?.('drop'))} />
      <MenuSep />
      <MenuItem label="Export as patch series…" hint="folder" disabled={!oldestFirst.length} onClick={act(() => exportCommits(repoId, oldestFirst, [], 'folder'))} />
      <MenuItem label="Export as one patch file…" hint="mbox" disabled={!oldestFirst.length} onClick={act(() => exportCommits(repoId, oldestFirst, [], 'file'))} />
      <MenuItem label="Copy SHAs" disabled={!newestFirst.length} onClick={copy} />
      <MenuItem label="Clear selection" hint="Esc" onClick={act(props.onClear)} />
    </MenuShell>
  );
}
