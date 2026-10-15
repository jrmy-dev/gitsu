import { createResource, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { runRepoAction } from '../gitActions';
import { openModal } from '../stores/appStore';
import { confirm, promptText } from './ConfirmDialog';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import { MenuShell, MenuHeader, MenuItem, MenuSection, MenuSep } from './graph/GraphMenu';
import { REWRITE_LABEL, type RewriteKind } from './graph/rewrite';
import { exportCommits } from '../patches';
import { createWorktreeFrom } from '../repoTools/worktrees';
import { explainCommits, recomposeCommits } from '../actions/aiActions';
import { copyHostingLink, openHostingLink } from '../utils/refActions';
import { linkUnavailableReason, type RemoteInfo } from '../utils/remotes';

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
  const rewriteItem = (kind: RewriteKind, hint?: string) => {
    const can = rewrite?.(kind) ?? 'Not available here';
    return (
      <MenuItem label={REWRITE_LABEL[kind]} hint={hint} disabled={can !== true} title={can === true ? undefined : can}
        danger={kind === 'drop'} onClick={act(() => onRewrite?.(kind))} />
    );
  };
  const sha = () => commit.sha;

  // Close first so prompts/confirm dialogs are not stacked under the menu.
  const act = (fn: () => void | Promise<void>) => () => { props.onClose(); void fn(); };

  const copy = (text: string, what: string) => act(async () => {
    try { await navigator.clipboard.writeText(text); showToast(`${what} copied`, 'success'); }
    catch (e) { toastError(e, 'Copy failed'); }
  });

  const createBranch = act(async () => {
    const name = await promptText({
      title: 'Create branch',
      message: `New branch at ${short(sha())}`,
      label: 'Branch name',
      placeholder: 'feature/my-branch',
      confirmLabel: 'Create branch',
      validate: v => /\s/.test(v) ? 'Branch names cannot contain spaces' : null,
    });
    if (!name) return;
    await runRepoAction(
      repoId,
      () => invoke('cmd_create_branch', { repoId: repoId, name, fromSha: sha() }),
      `Branch "${name}" created`, 'Create branch failed',
    );
  });

  const createTag = act(async () => {
    const name = await promptText({
      title: 'Create tag',
      message: `New tag at ${short(sha())}`,
      label: 'Tag name',
      placeholder: 'v1.0.0',
      confirmLabel: 'Create tag',
      validate: v => /\s/.test(v) ? 'Tag names cannot contain spaces' : null,
    });
    if (!name) return;
    await runRepoAction(
      repoId,
      () => invoke('cmd_create_tag', { repoId: repoId, name, sha: sha(), message: null }),
      `Tag "${name}" created`, 'Create tag failed',
    );
  });

  const cherryPick = act(() => runRepoAction(
    repoId,
    () => invoke('cmd_cherry_pick', { repoId: repoId, commitSha: sha() }),
    `Cherry-picked ${short(sha())}`, 'Cherry-pick failed',
  ).then(() => {}));

  const revert = act(async () => {
    const ok = await confirm({
      title: 'Revert commit',
      message: 'Create a new commit that undoes the changes of this commit?',
      detail: `${short(sha())}  ${commit.message_short}`,
      confirmLabel: 'Revert',
    });
    if (!ok) return;
    await runRepoAction(
      repoId,
      () => invoke('cmd_revert', { repoId: repoId, commitSha: sha() }),
      `Reverted ${short(sha())}`, 'Revert failed',
    );
  });

  const reset = (mode: 'soft' | 'mixed' | 'hard') => act(async () => {
    const what = {
      soft:  'Changes after this commit stay staged.',
      mixed: 'Changes after this commit stay in the working tree (unstaged).',
      hard:  'All uncommitted changes and commits after this one are DISCARDED.',
    }[mode];
    const ok = await confirm({
      title: `${mode[0].toUpperCase()}${mode.slice(1)} reset`,
      message: `Move the current branch to this commit? ${what}`,
      detail: `${short(sha())}  ${commit.message_short}`,
      confirmLabel: `Reset (${mode})`,
      dangerConfirm: mode === 'hard',
    });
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
      <MenuItem label="Copy link to commit" disabled={!!linkReason()} title={linkReason()} onClick={act(() => copyHostingLink(repoId, { kind: 'commit', sha: sha() }))} />
      <MenuItem label="Open commit on the web" disabled={!!linkReason()} title={linkReason()} onClick={act(() => openHostingLink(repoId, { kind: 'commit', sha: sha() }))} />
      <MenuItem label="Export as patch…" onClick={act(() => exportCommits(repoId, [sha()], [commit.message_short], 'file'))} />
      <MenuSep />
      <MenuItem label="Create branch here…" onClick={createBranch} />
      <MenuItem label="Create tag here…" onClick={createTag} />
      <MenuItem label="Create worktree here…" onClick={act(() => createWorktreeFrom(sha()))} />
      <MenuSep />
      <MenuItem label="Cherry-pick commit" onClick={cherryPick} disabled={props.isHead} title={props.isHead ? 'Already on the current branch' : undefined} />
      <MenuItem label="Revert commit…" onClick={revert} />
      <MenuSep />
      <MenuItem label="Explain with AI" onClick={act(() => explainCommits([sha()]))} />
      <MenuItem label="Recompose later commits with AI…" hint="Unpushed only" onClick={act(() => recomposeCommits(sha()))} />
      <Show when={rewrite}>
        <MenuSep />
        <MenuSection label="Rewrite history" />
        {rewriteItem('reword')}
        {rewriteItem('edit')}
        {rewriteItem('move-up', 'Alt+↑')}
        {rewriteItem('move-down', 'Alt+↓')}
        {rewriteItem('fixup')}
      </Show>
      <MenuSep />
      <MenuSection label="Reset current branch here" />
      <MenuItem label="Soft reset…" onClick={reset('soft')} disabled={props.isHead} title={props.isHead ? 'Already at this commit' : undefined} />
      <MenuItem label="Mixed reset…" onClick={reset('mixed')} disabled={props.isHead} title={props.isHead ? 'Already at this commit' : undefined} />
      <MenuSep />
      <Show when={rewrite}>{rewriteItem('drop')}</Show>
      <MenuItem label="Hard reset current branch here…" onClick={reset('hard')} danger />
    </MenuShell>
  );
}
