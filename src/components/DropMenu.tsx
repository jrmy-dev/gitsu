// Menu shown where a commit or a branch is dropped on another one: the actions that make sense
// for the two refs and the repository state (see utils/dropPlan.ts), as a regular context menu.
import { createSignal, For, Index, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { MenuShell, MenuHeader, MenuItem, MenuNote, MenuSep } from './graph/GraphMenu';
import { registerDropTarget, useDraggable } from '../dnd';
import { getActiveRepo } from '../stores/repoStore';
import { openModal, setPrDraft, setPrPanelOpen } from '../stores/appStore';
import { pillRemote } from '../stores/branchPrStore';
import { exclusive, openConflictsIfNeeded } from '../gitActions';
import { confirm } from './ConfirmDialog';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import { fastForwardBranch, mergeIntoCurrent, rebaseCurrentOnto } from '../utils/refActions';
import { REPLAY_LIMIT } from '../utils/rebaseOnto';
import { canDropOn, planDrop, shortSha, type DragSubject, type DropAction, type DropPlan, type DropState } from '../utils/dropPlan';
import type { BranchInfo, CommitInfo } from '../types';

interface OpenMenu { repoId: string; plan: DropPlan; x: number; y: number }

const [menu, setMenu] = createSignal<OpenMenu | null>(null);

const subjectLabel = (s: DragSubject) => (s.kind === 'ref' ? s.name : `${shortSha(s.sha)}  ${s.subject}`);
const subjectId = (s: DragSubject) => (s.kind === 'ref' ? `ref:${s.name}` : `commit:${s.sha}`);

/** Mouse-down handler that starts dragging `subject` (a commit row, a branch pill or row). */
export function dragSubject(subject: () => DragSubject | null) {
  return useDraggable(() => {
    const s = subject();
    return s ? { kind: s.kind, id: subjectId(s), payload: s, label: subjectLabel(s) } : null;
  });
}

/** Makes `el` a drop target for dragged commits and branches; returns the cleanup. */
export function registerSubjectTarget(el: HTMLElement, subject: DragSubject): () => void {
  return registerDropTarget(
    el,
    { kind: subject.kind, id: subjectId(subject), payload: subject },
    ['commit', 'ref'],
    (info) => { void openDropMenu(info.sourcePayload as DragSubject, subject, info.x, info.y); },
    (src) => canDropOn(src.payload as DragSubject, subject),
  );
}

/** Commits reachable from `head` but not from `base` (0 or 1: only whether there are any). */
async function anyBetween(repoId: string, base: string, head: string): Promise<number> {
  const list = await invoke<CommitInfo[]>('cmd_commits_between', { repoId, base, head, limit: 1 });
  return list.length;
}

/** Commits reachable from `head` but not from `base`, up to the replay limit. */
async function countBetween(repoId: string, base: string, head: string): Promise<number> {
  const list = await invoke<CommitInfo[]>('cmd_commits_between', { repoId, base, head, limit: REPLAY_LIMIT });
  return list.length;
}

/** Fills a dragged branch's current / upstream state from the branch list. */
function resolve(s: DragSubject, branches: BranchInfo[]): DragSubject {
  if (s.kind !== 'ref') return s;
  const b = branches.find(x => x.is_local === s.local && x.name === s.name);
  return b ? { ...s, current: b.is_head, sha: b.target_sha, upstream: b.upstream ?? null } : s;
}

export async function openDropMenu(source: DragSubject, target: DragSubject, x: number, y: number): Promise<void> {
  const repo = getActiveRepo();
  if (!repo) return;
  try {
    const branches = await invoke<BranchInfo[]>('cmd_list_branches', { repoId: repo.id });
    const src = resolve(source, branches);
    const dst = resolve(target, branches);
    const current = branches.find(b => b.is_local && b.is_head)?.name ?? null;
    let sourceOnly = 0;
    let targetOnly = 0;
    if (src.kind === 'commit') {
      const base = dst.kind === 'ref' ? dst.sha : 'HEAD';
      sourceOnly = await anyBetween(repo.id, base, src.sha);
    } else if (dst.kind === 'commit') {
      // A branch dropped on a commit: how many of its commits a rebase would replay.
      [sourceOnly, targetOnly] = await Promise.all([countBetween(repo.id, dst.sha, src.sha), anyBetween(repo.id, src.sha, dst.sha)]);
    } else if (dst.kind === 'ref' && src.sha !== dst.sha) {
      // Only a force push shows how many remote commits it replaces; other items just need to know there are some.
      const countsTarget = src.local && !dst.local;
      [sourceOnly, targetOnly] = await Promise.all([
        anyBetween(repo.id, dst.sha, src.sha),
        (countsTarget ? countBetween : anyBetween)(repo.id, src.sha, dst.sha),
      ]);
    }
    const pr = pillRemote();
    const state: DropState = {
      current,
      clean: repo.staged_count + repo.unstaged_count + (repo.conflicted_count ?? 0) === 0,
      prAvailable: !!pr && pr.repoId === repo.id,
      sourceOnly,
      targetOnly,
    };
    const plan = planDrop(src, dst, state);
    if (plan.groups.length) setMenu({ repoId: repo.id, plan, x, y });
  } catch (e) {
    toastError(e, 'Could not prepare the drop');
  }
}

async function cherryPick(repoId: string, sha: string, checkout: string | null): Promise<void> {
  await exclusive(repoId, 'cherry-pick', async () => {
    try {
      if (checkout) await invoke('cmd_checkout', { repoId, refName: checkout });
      await invoke('cmd_cherry_pick', { repoId, commitSha: sha });
      showToast(`Cherry-picked ${shortSha(sha)}${checkout ? ` onto ${checkout}` : ''}`, 'success');
    } catch (e) {
      if (!(await openConflictsIfNeeded(repoId))) toastError(e, 'Cherry-pick failed');
    }
  });
}

const RESET_EFFECT = {
  soft: 'Its changes stay staged.',
  mixed: 'Its changes stay in the working tree, unstaged.',
  hard: 'Uncommitted changes and the commits after it are discarded from the working tree.',
} as const;

async function run(repoId: string, a: DropAction): Promise<void> {
  const repoName = getActiveRepo()?.name;
  switch (a.kind) {
    case 'cherry-pick':
      return cherryPick(repoId, a.sha, a.checkout);
    case 'reset': {
      const ok = await confirm({
        title: `${a.mode[0].toUpperCase()}${a.mode.slice(1)} reset ${a.branch} to ${a.toLabel}?`,
        message: `${a.branch} is moved to ${a.toLabel}. ${RESET_EFFECT[a.mode]} ${a.mode === 'hard' ? 'Undo can move it back, but it cannot restore uncommitted changes.' : 'Undo can move it back.'}`,
        confirmLabel: `${a.mode[0].toUpperCase()}${a.mode.slice(1)} reset`,
        dangerConfirm: a.mode === 'hard',
      });
      if (!ok) return;
      await exclusive(repoId, 'reset', async () => {
        try {
          await invoke('cmd_reset', { repoId, toSha: a.to, mode: a.mode });
          showToast(`Reset ${a.branch} to ${a.toLabel}`, 'success');
        } catch (e) { toastError(e, 'Reset failed'); }
      });
      return;
    }
    case 'push': {
      const dest = `${a.remote}/${a.remoteBranch}`;
      if (a.force && !(await confirm({
        title: `Force push ${a.branch} to ${dest}?`,
        message: `${dest} is overwritten with ${a.branch}. Commits only on ${dest} are removed from it, for everyone. The push is refused if ${dest} has commits you have not fetched. Gitsu cannot undo a push.`,
        confirmLabel: 'Force push', dangerConfirm: true,
      }))) return;
      await exclusive(repoId, 'push', async () => {
        try {
          await invoke('cmd_push_to', {
            repoId, branch: a.branch, remote: a.remote, remoteBranch: a.remoteBranch,
            setUpstream: a.setUpstream, force: a.force, interactive: true,
          });
          showToast(`Pushed ${a.branch} to ${dest}`, 'success');
        } catch (e) { toastError(e, 'Push failed'); }
      });
      return;
    }
    case 'fast-forward':
      await fastForwardBranch(repoId, a.branch, a.to);
      return;
    case 'merge':
      await mergeIntoCurrent(repoId, a.from, a.into, repoName);
      return;
    case 'rebase':
      await rebaseCurrentOnto(repoId, a.onto, a.branch, repoName);
      return;
    case 'interactive-rebase':
      openModal('rebase', { onto: a.onto });
      return;
    case 'compare':
      openModal('compare', { base: a.base, target: a.target });
      return;
    case 'pull-request':
      setPrDraft({ head: a.head, base: a.base });
      setPrPanelOpen(true);
      return;
  }
}

export function DropMenu() {
  return (
    <Show when={menu()} keyed>
      {(m) => {
        const close = () => setMenu(null);
        const items = m.plan.groups.flat();
        // Nothing can run: the reasons alone, not a menu of dead rows ("Cherry-pick d9ed6dd" disabled and nothing else).
        const blocked = items.length > 0 && items.every(item => item.disabled);
        return (
          <MenuShell x={m.x} y={m.y} onClose={close}>
            <MenuHeader title={m.plan.title} sub={m.plan.sub} />
            <Show when={blocked}>
              <For each={[...new Set(items.map(item => item.disabled!))]}>{(reason) => <MenuNote text={reason} />}</For>
            </Show>
            <Index each={blocked ? [] : m.plan.groups}>
              {(group, i) => (
                <>
                  <Show when={i > 0}><MenuSep /></Show>
                  <For each={group()}>
                    {(item) => (
                      <MenuItem
                        label={item.label}
                        hint={item.disabled ? undefined : item.hint}
                        danger={item.danger}
                        disabled={!!item.disabled}
                        title={item.disabled ?? item.label}
                        onClick={() => { close(); void run(m.repoId, item.action); }}
                      />
                    )}
                  </For>
                </>
              )}
            </Index>
          </MenuShell>
        );
      }}
    </Show>
  );
}
