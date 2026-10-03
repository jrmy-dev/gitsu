import { invoke } from '@tauri-apps/api/core';
import { notifyRepoChanged } from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import { confirm, promptText } from './ConfirmDialog';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import { MenuShell, MenuHeader, MenuItem, MenuSep } from './graph/GraphMenu';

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
  x:       number;
  y:       number;
  onClose: () => void;
}

const short = (sha: string) => sha.slice(0, 7);

/** Runs a repo mutation, reports the real backend error and always refreshes views. */
export async function runRepoAction(fn: () => Promise<unknown>, success: string, errorTitle: string): Promise<boolean> {
  try {
    await fn();
    showToast(success, 'success');
    return true;
  } catch (e) {
    toastError(e, errorTitle);
    return false;
  } finally {
    notifyRepoChanged();
  }
}

export function CommitContextMenu(props: CommitContextMenuProps) {
  const sha = () => props.commit.sha;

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
      () => invoke('cmd_create_branch', { repoId: props.repoId, name, fromSha: sha() }),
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
      () => invoke('cmd_create_tag', { repoId: props.repoId, name, sha: sha(), message: null }),
      `Tag "${name}" created`, 'Create tag failed',
    );
  });

  const cherryPick = act(() => runRepoAction(
    () => invoke('cmd_cherry_pick', { repoId: props.repoId, commitSha: sha() }),
    `Cherry-picked ${short(sha())}`, 'Cherry-pick failed',
  ).then(() => {}));

  const revert = act(async () => {
    const ok = await confirm({
      title: 'Revert commit',
      message: 'Create a new commit that undoes the changes of this commit?',
      detail: `${short(sha())}  ${props.commit.message_short}`,
      confirmLabel: 'Revert',
    });
    if (!ok) return;
    await runRepoAction(
      () => invoke('cmd_revert', { repoId: props.repoId, commitSha: sha() }),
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
      detail: `${short(sha())}  ${props.commit.message_short}`,
      confirmLabel: `Reset (${mode})`,
      dangerConfirm: mode === 'hard',
    });
    if (!ok) return;
    await runRepoAction(
      () => invoke('cmd_reset', { repoId: props.repoId, toSha: sha(), mode }),
      `Reset (${mode}) to ${short(sha())}`, 'Reset failed',
    );
  });

  return (
    <MenuShell x={props.x} y={props.y} onClose={props.onClose}>
      <MenuHeader kind={`commit ${short(sha())}`} title={props.commit.message_short} sub={props.commit.author} />
      <MenuItem label="View details" hint="Enter" onClick={act(() => openModal('commit-details', sha()))} />
      <MenuItem label="Copy SHA" onClick={copy(sha(), 'SHA')} />
      <MenuItem label="Copy message" onClick={copy(props.commit.message_short, 'Message')} />
      <MenuSep />
      <MenuItem label="Create branch here…" onClick={createBranch} />
      <MenuItem label="Create tag here…" onClick={createTag} />
      <MenuSep />
      <MenuItem label="Cherry-pick commit" onClick={cherryPick} disabled={props.isHead} />
      <MenuItem label="Revert commit…" onClick={revert} />
      <MenuSep />
      <MenuItem label="Reset current branch here (soft)…" onClick={reset('soft')} disabled={props.isHead} />
      <MenuItem label="Reset current branch here (mixed)…" onClick={reset('mixed')} disabled={props.isHead} />
      <MenuItem label="Reset current branch here (hard)…" onClick={reset('hard')} danger />
    </MenuShell>
  );
}
