import { createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { runRepoAction } from '../gitActions';
import { openModal } from '../stores/appStore';
import { confirm, promptText } from './ConfirmDialog';
import { conventionalSubject, resetPrompt, revertCommitsPrompt } from '../utils/dialogCopy';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import { isDetachedBranch } from '../utils/refNames';
import { getActiveRepo } from '../stores/repoStore';
import { actionNote, MenuShell, MenuHeader, MenuItem, MenuNote, MenuSection, MenuSep, SubmenuItem } from './graph/GraphMenu';
import { REWRITE_LABEL, sharedRewriteReason, type RewriteKind } from './graph/rewrite';
import { exportCommits } from '../patches';
import { createWorktreeFrom } from '../repoTools/worktrees';
import { explainCommits, recomposeCommits } from '../actions/aiActions';
import { copyHostingLink, openHostingLink, openMoveTag } from '../utils/refActions';
import { linkUnavailableReason, type RemoteInfo } from '../utils/remotes';
import { rebaseCurrentOnto } from '../utils/refActions';
import { loadRebaseOntoState, rebaseOntoCommitReason, replayedHint } from '../utils/rebaseOnto';
import { formatShortcut } from '../keys';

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
  // A lasting refusal (current commit, already contained, nothing to replay) hides the row; only a pending check keeps it, disabled.
  const rebaseShown = () => !rebaseState() || rebaseReason() === true;
  const rebaseLabel = () => {
    const s = rebaseState();
    return s?.current ? `Rebase ${s.current} onto this commit…` : 'Rebase onto this commit…';
  };
  const detached = isDetachedBranch(getActiveRepo()?.branch);
  const GROUP_KINDS: RewriteKind[] = ['reword', 'edit', 'move-up', 'move-down', 'fixup'];
  // When every row of the group is blocked for the same reason, say it once under the heading.
  const sharedReason = (): string | null => (rewrite ? sharedRewriteReason(GROUP_KINDS, rewrite) : null);
  // A partly blocked group lists only the rows that work, then one note per reason naming the rows left out.
  const enabledKinds = () => GROUP_KINDS.filter(k => rewrite?.(k) === true);
  const blockedNotes = (): string[] => {
    const byReason = new Map<string, string[]>();
    for (const k of GROUP_KINDS) {
      const r = rewrite?.(k) ?? true;
      if (r !== true) byReason.set(r, [...(byReason.get(r) ?? []), KIND_ACTION[k]]);
    }
    return [...byReason].map(([reason, actions]) => actionNote(actions, reason));
  };
  // Drop shares the group's lasting refusal (merge commit, other branch): the group's note covers it, no dead row.
  const dropShown = () => !rewrite || !sharedReason() || rewrite('drop') !== sharedReason();
  const KIND_HINT: Partial<Record<RewriteKind, string>> = { 'move-up': formatShortcut('Alt+ArrowUp'), 'move-down': formatShortcut('Alt+ArrowDown') };
  const KIND_ACTION: Record<RewriteKind, string> = { reword: 'Reword', edit: 'Edit', 'move-up': 'Move up', 'move-down': 'Move down', fixup: 'Fixup', squash: 'Squash', drop: 'Drop' };
  const subject = conventionalSubject(commit.message_short);
  // Drop sits apart from the group, after a separator: it says its own reason unless the group's note covers it.
  const rewriteItem = (kind: RewriteKind, hint?: string) => {
    const can = rewrite?.(kind) ?? 'Not available here';
    return (
      <MenuItem label={REWRITE_LABEL[kind]} hint={hint} disabled={can !== true} title={can === true ? undefined : can}
        onClick={act(() => onRewrite?.(kind))} />
    );
  };
  const sha = () => commit.sha;
  // HEAD has no later commit, and only the current branch's commits can be recomposed.
  const recomposeReason = () => (props.isHead ? 'No later commits'
    : rebaseState()?.contained === false && rebaseState()?.current ? `${rebaseState()!.current} does not contain this commit` : undefined);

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
      {/* The conventional prefix is the muted kind, so the subject itself leads the header. */}
      <MenuHeader kind={subject.prefix || undefined} title={subject.text} sub={`${short(sha())} · ${commit.author}`} />
      <MenuItem label="View details" hint={formatShortcut('Enter')} onClick={act(() => openModal('commit-details', sha()))} />
      <MenuItem label="Copy SHA" onClick={copy(sha(), 'SHA')} />
      <MenuItem label="Copy message" onClick={copy(commit.message_short, 'Message')} />
      <MenuItem label="Export as patch…" onClick={act(() => exportCommits(repoId, [sha()], [commit.message_short], 'file'))} />
      <MenuSep />
      {/* Without a hosting remote both links fail for one reason: one dead row says it instead of a note and two. */}
      <Show when={linkReason()} fallback={<>
        <MenuItem label="Copy link to commit" onClick={act(() => copyHostingLink(repoId, { kind: 'commit', sha: sha() }))} />
        <MenuItem label="Open commit on the web" onClick={act(() => openHostingLink(repoId, { kind: 'commit', sha: sha() }))} />
      </>}>
        {(r) => <MenuItem label="Copy link or open on the web" disabled title={r()} onClick={() => {}} />}
      </Show>
      <MenuSep />
      <MenuItem label="Create branch here…" onClick={createBranch} />
      <MenuItem label="Create tag here…" onClick={createTag} />
      <MenuItem label="Move tag here…" onClick={act(() => openMoveTag({ target: sha() }))} />
      <MenuItem label="Create worktree here…" onClick={act(() => createWorktreeFrom(sha()))} />
      <MenuSep />
      {/* Picking the current commit, or one the branch already contains, can never apply: no row. */}
      <Show when={!props.isHead && !rebaseState()?.contained}>
        <MenuItem label="Cherry-pick commit" onClick={cherryPick} />
      </Show>
      <MenuItem label="Revert commit…" onClick={revert} />
      <Show when={rebaseShown()}>
        <MenuItem label={rebaseLabel()}
          disabled={rebaseReason() !== true} title={rebaseReason() === true ? (rebaseState() ? replayedHint(rebaseState()!.replay) : undefined) : String(rebaseReason())} onClick={rebaseOnto} />
      </Show>
      <SubmenuItem label="AI">
        <MenuItem label="Explain with AI" onClick={act(() => explainCommits([sha()]))} />
        <MenuItem label="Recompose later commits with AI…" disabled={!!recomposeReason()} title={recomposeReason() ?? 'Unpushed commits only'} onClick={act(() => recomposeCommits(sha()))} />
      </SubmenuItem>
      <Show when={rewrite}>
        <MenuSep />
        <MenuSection label="Rewrite history" />
        {/* A group blocked as a whole keeps its heading and one note: five dead rows would only repeat it. */}
        <Show when={sharedReason()} fallback={<>
          <For each={enabledKinds()}>{(k) => rewriteItem(k, KIND_HINT[k])}</For>
          <For each={blockedNotes()}>{(n) => <MenuNote text={n} />}</For>
        </>}>
          {(r) => <MenuNote text={r()} />}
        </Show>
      </Show>
      <MenuSep />
      {/* Soft and mixed would move nothing on the current commit: a heading over a lone note would name nothing, so the note names the action. */}
      <Show when={props.isHead} fallback={<>
        <MenuSection label={detached ? 'Reset HEAD here' : 'Reset current branch here'} />
        <MenuItem label="Soft reset…" onClick={reset('soft')} />
        <MenuItem label="Mixed reset…" onClick={reset('mixed')} />
      </>}>
        <MenuNote text="Reset: this is the current commit" />
      </Show>
      {/* Pinned to the bottom of a scrolled menu (1024x640), so the last group stays reachable without scrolling. */}
      <div class="gmenu-tail" role="none">
        <MenuSep />
        <Show when={rewrite && dropShown()}>{rewriteItem('drop')}</Show>
        <MenuItem label={detached ? 'Hard reset HEAD here…' : 'Hard reset current branch here…'} onClick={reset('hard')} danger />
      </div>
    </MenuShell>
  );
}
