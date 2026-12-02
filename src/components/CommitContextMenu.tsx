import { createResource, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { runRepoAction } from '../gitActions';
import { openModal } from '../stores/appStore';
import { confirm, promptText } from './ConfirmDialog';
import { resetPrompt, revertCommitsPrompt } from '../utils/dialogCopy';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import { isDetachedBranch } from '../utils/refNames';
import { getActiveRepo } from '../stores/repoStore';
import { MenuShell, MenuHeader, MenuItem, MenuNote, MenuSection, MenuSep } from './graph/GraphMenu';
import { REWRITE_LABEL, sharedRewriteReason, type RewriteKind } from './graph/rewrite';
import { exportCommits } from '../patches';
import { createWorktreeFrom } from '../repoTools/worktrees';
import { explainCommits, recomposeCommits } from '../actions/aiActions';
import { copyHostingLink, openHostingLink, openMoveTag } from '../utils/refActions';
import { linkUnavailableReason, shortLinkReason, type RemoteInfo } from '../utils/remotes';
import { rebaseCurrentOnto } from '../utils/refActions';
import { loadRebaseOntoState, rebaseOntoCommitReason, replayedHint } from '../utils/rebaseOnto';

export interface CommitMenuTarget {
  sha:           string;
  message_short: string;
  author:        string;
  date:          number;
}

interface CommitContextMenuProps {
  commit:  CommitMenuTarget;
  repoId:  string;
  isHead?: boolean;
  /** Whether each history rewrite applies to this commit (true, or why not). */
  rewrite?: (kind: RewriteKind) => true | string;
  onRewrite?: (kind: RewriteKind) => void;
  x:       number;
  y:       number;
  onClose: () => void;
}

const short = (sha: string) => sha.slice(0, 7);

/** Kept here for existing importers; implemented in gitActions under the repository lock. */
export { runRepoAction };

export function CommitContextMenu(props: CommitContextMenuProps) {
  // Snapshot the target: actions run after onClose() unmounts the menu, when reading
  // props would hit a disposed <Show> ("Stale read") in the parent.
  const commit = { ...props.commit };
  const repoId = props.repoId;
  const { rewrite, onRewrite } = props;
  const [remotes] = createResource(() => repoId, id => invoke<RemoteInfo[] | null>('cmd_get_remotes', { repoId: id }).catch(() => null));
  const linkReason = () => { const r = remotes(); return (r ? linkUnavailableReason(r, null) : null) ?? undefined; };
  // What "Rebase <branch> onto this commit" would do, fetched once when the menu opens.
  const [rebaseState] = createResource(() => repoId, id => loadRebaseOntoState(id, commit.sha, !!props.isHead));
  const rebaseReason = (): true | string => {
    const s = rebaseState();
    if (!s) return rebaseState.loading ? 'Checking the branch…' : 'Cannot tell what a rebase would do here';
    return rebaseOntoCommitReason(s);
  };
  const rebaseLabel = () => {
    const s = rebaseState();
    return s?.current ? `Rebase ${s.current} onto this commit…` : 'Rebase current branch onto this commit…';
  };
  const detached = isDetachedBranch(getActiveRepo()?.branch);
  const GROUP_KINDS: RewriteKind[] = ['reword', 'edit', 'move-up', 'move-down', 'fixup'];
  // When every row of the group is blocked for the same reason, say it once under the heading.
  const sharedReason = (): string | null => (rewrite ? sharedRewriteReason(GROUP_KINDS, rewrite) : null);
  const rewriteItem = (kind: RewriteKind, hint?: string, grouped = false) => {
    const can = rewrite?.(kind) ?? 'Not available here';
    return (
      <MenuItem label={REWRITE_LABEL[kind]} hint={hint} disabled={can !== true} title={can === true ? undefined : can}
        hideReason={grouped && !!sharedReason()} danger={kind === 'drop'} onClick={act(() => onRewrite?.(kind))} />
    );
  };
  const sha = () => commit.sha;

  // Close first so prompts/confirm dialogs are not stacked under the menu.
  const act = (fn: () => void | Promise<void>) => () => { props.onClose(); void fn(); };

  const rebaseOnto = act(async () => {
    const s = rebaseState();
    if (s?.current) await rebaseCurrentOnto(repoId, commit.sha, s.current);
  });

  const copy = (text: string, what: string) => act(async () => {
    try { await navigator.clipboard.writeText(text); showToast(`${what} copied`, 'success'); }
    catch (e) { toastError(e, 'Copy failed'); }
  });

  // The same dialogs as the toolbar, with this commit preselected as the start point.
  const createBranch = act(() => openModal('new-branch', { sha: sha() }));
  const createTag = act(() => openModal('new-tag', { sha: sha() }));

  const cherryPick = act(() => runRepoAction(
    repoId,
    () => invoke('cmd_cherry_pick', { repoId: repoId, commitSha: sha() }),
    `Cherry-picked ${short(sha())}`, 'Cherry-pick failed',
  ).then(() => {}));

  const revert = act(async () => {
    const ok = await confirm(revertCommitsPrompt([sha()], [commit.message_short]));
    if (!ok) return;
    await runRepoAction(
      repoId,
      () => invoke('cmd_revert', { repoId: repoId, commitSha: sha() }),
      `Reverted ${short(sha())}`, 'Revert failed',
    );
  });

  const reset = (mode: 'soft' | 'mixed' | 'hard') => act(async () => {
    const ok = await confirm(resetPrompt(mode, sha(), commit.message_short));
    if (!ok) return;
    await runRepoAction(
      repoId,
      () => invoke('cmd_reset', { repoId: repoId, toSha: sha(), mode }),
      `Reset (${mode}) to ${short(sha())}`, 'Reset failed',
    );
  });

  return (
    <MenuShell x={props.x} y={props.y} onClose={props.onClose}>
      <MenuHeader kind="Commit" title={commit.message_short} sub={`${short(sha())} · ${commit.author}`} />
      <MenuItem label="View details" hint="Enter" onClick={act(() => openModal('commit-details', sha()))} />
      <MenuItem label="Copy SHA" onClick={copy(sha(), 'SHA')} />
      <MenuItem label="Copy message" onClick={copy(commit.message_short, 'Message')} />
      <MenuItem label="Copy link to commit" disabled={!!linkReason()} title={linkReason()} shortReason={shortLinkReason(linkReason())} onClick={act(() => copyHostingLink(repoId, { kind: 'commit', sha: sha() }))} />
      <MenuItem label="Open commit on the web" disabled={!!linkReason()} title={linkReason()} shortReason={shortLinkReason(linkReason())} onClick={act(() => openHostingLink(repoId, { kind: 'commit', sha: sha() }))} />
      <MenuItem label="Export as patch…" onClick={act(() => exportCommits(repoId, [sha()], [commit.message_short], 'file'))} />
      <MenuSep />
      <MenuItem label="Create branch here…" onClick={createBranch} />
      <MenuItem label="Create tag here…" onClick={createTag} />
      <MenuItem label="Move tag here…" onClick={act(() => openMoveTag({ target: sha() }))} />
      <MenuItem label="Create worktree here…" onClick={act(() => createWorktreeFrom(sha()))} />
      <MenuSep />
      <MenuItem label="Cherry-pick commit" onClick={cherryPick} disabled={props.isHead} title={props.isHead ? 'Already on the current branch' : undefined} />
      <MenuItem label="Revert commit…" onClick={revert} />
      <MenuItem label={rebaseLabel()} hint={rebaseState() && rebaseReason() === true ? replayedHint(rebaseState()!.replay) : undefined}
        disabled={rebaseReason() !== true} title={rebaseReason() === true ? undefined : String(rebaseReason())} onClick={rebaseOnto} />
      <MenuSep />
      <MenuItem label="Explain with AI" onClick={act(() => explainCommits([sha()]))} />
      <MenuItem label="Recompose later commits with AI…" hint="Unpushed only" onClick={act(() => recomposeCommits(sha()))} />
      <Show when={rewrite}>
        <MenuSep />
        <MenuSection label="Rewrite history" />
        <Show when={sharedReason()}>{(r) => <MenuNote text={r()} />}</Show>
        {rewriteItem('reword', undefined, true)}
        {rewriteItem('edit', undefined, true)}
        {rewriteItem('move-up', 'Alt+↑', true)}
        {rewriteItem('move-down', 'Alt+↓', true)}
        {rewriteItem('fixup', undefined, true)}
      </Show>
      <MenuSep />
      <MenuSection label={detached ? 'Reset HEAD here' : 'Reset current branch here'} />
      <MenuItem label="Soft reset…" onClick={reset('soft')} disabled={props.isHead} title={props.isHead ? 'Already at this commit' : undefined} />
      <MenuItem label="Mixed reset…" onClick={reset('mixed')} disabled={props.isHead} title={props.isHead ? 'Already at this commit' : undefined} />
      <MenuSep />
      <Show when={rewrite}>{rewriteItem('drop')}</Show>
      <MenuItem label={detached ? 'Hard reset HEAD here…' : 'Hard reset current branch here…'} onClick={reset('hard')} danger />
    </MenuShell>
  );
}
