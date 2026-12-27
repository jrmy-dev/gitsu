import { createEffect, createSignal, createResource, createUniqueId, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../gitActions';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import { ModalFrame } from './modals/ModalFrame';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import { activeModal } from '../stores/appStore';
import { getActiveRepo, openRepos, repoVersion } from '../stores/repoStore';
import { inheritWorktreeView } from '../utils/worktreeView';
import { displayPath } from '../actions/pickers';
import { validateRefName } from '../utils/refNames';
import { looksLikeSha, suggestWorktreePath, worktreeLeaf } from '../utils/repoTools';
import {
  lockWorktree, openWorktreeTab, repairWorktrees, requestRemoveWorktree, unlockWorktree, type WorktreeCreateProps,
} from '../repoTools/worktrees';
import type { BranchInfo, WorktreeInfo } from '../types';

interface WorktreeManagerProps {
  repoId: string;
  onClose: () => void;
}

type Mode = 'new' | 'existing' | 'detached';

const shortBranch = (b: string) => b.replace(/^refs\/heads\//, '');

export function WorktreeManager(props: WorktreeManagerProps) {
  const preset = (activeModal()?.props as WorktreeCreateProps | undefined)?.startPoint;
  const [showCreate, setShowCreate] = createSignal(!!preset);
  const [newPath, setNewPath] = createSignal('');
  const [pathEdited, setPathEdited] = createSignal(false);
  const [newBranch, setNewBranch] = createSignal('');
  // A commit picked in the graph shows short, as everywhere else; git still receives the full id.
  const presetShort = preset && looksLikeSha(preset) ? preset.slice(0, 7) : null;
  const [startPoint, setStartPoint] = createSignal(presetShort ?? preset ?? 'HEAD');
  const startRef = () => (presetShort && startPoint().trim() === presetShort ? preset! : startPoint().trim());
  const [mode, setMode] = createSignal<Mode>('new');
  const [openAfter, setOpenAfter] = createSignal(true);
  const [busy, setBusy] = createSignal(false);

  const [worktrees, { refetch }] = createResource(
    () => (props.repoId ? { id: props.repoId, v: repoVersion() } : null),
    async ({ id }) => {
      try { return await invoke<WorktreeInfo[]>('cmd_list_worktrees', { repoId: id }); }
      catch (e) { toastError(e, 'Could not list worktrees'); return [] as WorktreeInfo[]; }
    },
  );

  // Branches already checked out in a worktree can't be checked out again.
  const [branches] = createResource(() => props.repoId || null, async (id) => {
    try { return (await invoke<BranchInfo[]>('cmd_list_branches', { repoId: id })).filter(b => b.is_local).map(b => b.name); }
    catch { return [] as string[]; }
  });
  const freeBranches = () => {
    const used = new Set((worktrees() ?? []).map(w => shortBranch(w.branch)));
    return (branches() ?? []).filter(b => !used.has(b));
  };

  // A free local branch given as start point is checked out as is; anything else (a commit,
  // a branch in use) starts a new branch from it.
  let presetApplied = false;
  createEffect(() => {
    if (presetApplied || !preset || branches.loading || worktrees.loading || !branches()) return;
    presetApplied = true;
    if (!looksLikeSha(preset) && freeBranches().includes(preset)) { setMode('existing'); setNewBranch(preset); }
  });

  const refForPath = () => (mode() === 'detached' ? startPoint() : newBranch()) || 'worktree';
  const suggestedPath = () => {
    const repo = getActiveRepo();
    return repo ? displayPath(suggestWorktreePath(repo.path, refForPath())) : '';
  };
  const path = () => (pathEdited() ? newPath() : suggestedPath());

  const branchError = () => {
    if (mode() === 'new') return validateRefName(newBranch(), 'branch');
    if (mode() === 'existing') return newBranch() ? null : 'Pick a branch';
    return startPoint().trim() ? null : 'Enter a commit, tag or branch';
  };
  const createBlocker = () => {
    if (mode() === 'new' && !newBranch().trim()) return 'Enter a branch name';
    if (branchError()) return branchError();
    if (!path().trim()) return 'Choose a folder';
    return null;
  };
  const canCreate = () => !busy() && !createBlocker();

  async function pickFolder() {
    try {
      const dir = await dialogOpen({ directory: true, multiple: false, title: 'Choose a folder for the new worktree' });
      if (typeof dir === 'string') {
        // git creates the final directory itself; suggest a sibling named after the branch.
        setNewPath(displayPath(`${dir.replace(/[\\/]+$/, '')}/${worktreeLeaf(refForPath())}`));
        setPathEdited(true);
      }
    } catch (e) {
      toastError(e, 'Could not open folder picker');
    }
  }

  async function handleCreate() {
    if (!canCreate()) return;
    const target = path().trim();
    setBusy(true);
    let created = false;
    try {
      await exclusive(props.repoId, 'add worktree', async () => {
        try {
          if (mode() === 'existing') {
            await invoke('cmd_add_worktree', { repoId: props.repoId, path: target, branch: newBranch().trim(), newBranch: false });
          } else {
            await invoke('cmd_add_worktree_at', {
              repoId: props.repoId,
              path: target,
              newBranch: mode() === 'new' ? newBranch().trim() : null,
              startPoint: startRef() || 'HEAD',
            });
          }
          created = true;
          inheritWorktreeView(openRepos().find(r => r.id === props.repoId)?.path, target);
          showToast('Worktree created', 'success', `${refForPath()} → ${target}`);
          setNewPath('');
          setPathEdited(false);
          setNewBranch('');
          setShowCreate(false);
        } catch (e) {
          toastError(e, 'Could not create worktree');
        }
      });
    } finally {
      setBusy(false);
      refetch();
    }
    if (created && openAfter()) {
      props.onClose();
      await openWorktreeTab(target);
    }
  }

  async function handlePrune() {
    setBusy(true);
    try {
      await exclusive(props.repoId, 'prune worktrees', async () => {
        try {
          await invoke('cmd_prune_worktrees', { repoId: props.repoId });
          showToast('Stale worktrees pruned', 'success');
        } catch (e) {
          toastError(e, 'Prune failed');
        }
      });
    } finally {
      setBusy(false);
      refetch();
    }
  }

  const id = createUniqueId();
  const withBusy = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); refetch(); }
  };

  return (
    <ModalFrame
      title="Worktrees"
      subtitle={getActiveRepo()?.name}
      width={640}
      busy={busy()}
      onClose={props.onClose}
      onSubmit={showCreate() ? handleCreate : undefined}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={handlePrune} title="Remove administrative data for worktrees whose folder no longer exists">Prune</button>
          <button class="btn-secondary" disabled={busy()} onClick={() => withBusy(() => repairWorktrees(props.repoId))} title="Fix the links between the repository and worktrees moved by hand">Repair</button>
          <div style="flex:1" />
          <button class="btn-secondary" disabled={busy()} onClick={props.onClose}>Close</button>
          <Show when={!showCreate()}>
            {/* First focus on the dialog's purpose, never on a maintenance action such as Prune. */}
            <button class="btn-secondary" autofocus disabled={busy()} onClick={() => setShowCreate(true)}>New worktree…</button>
          </Show>
        </>
      }
    >
      <div class="wt-manager">
        <Show when={showCreate()}>
          <div class="wt-create modal-form">
            <div class="wt-mode" role="group" aria-label="Worktree source">
              <button class="conflict-chip" classList={{ active: mode() === 'new' }} aria-pressed={mode() === 'new'} onClick={() => { setMode('new'); setNewBranch(''); }}>New branch</button>
              <button class="conflict-chip" classList={{ active: mode() === 'existing' }} aria-pressed={mode() === 'existing'} onClick={() => { setMode('existing'); setNewBranch(freeBranches()[0] ?? ''); }}>Existing branch</button>
              <button class="conflict-chip" classList={{ active: mode() === 'detached' }} aria-pressed={mode() === 'detached'} onClick={() => setMode('detached')}>Detached commit</button>
            </div>
            <Show when={mode() !== 'detached'}>
              <label class="form-label" for={`${id}-branch`}>Branch</label>
              <Show
                when={mode() === 'existing'}
                fallback={
                  <input id={`${id}-branch`} class="form-input mono" autofocus placeholder="feat/my-feature" value={newBranch()} onInput={e => setNewBranch(e.currentTarget.value)} />
                }
              >
                <select id={`${id}-branch`} class="form-input" value={newBranch()} onChange={e => setNewBranch(e.currentTarget.value)}>
                  <For each={freeBranches()}>{(b) => <option value={b} selected={b === newBranch()}>{b}</option>}</For>
                </select>
              </Show>
            </Show>
            <Show when={mode() !== 'existing'}>
              <label class="form-label" style="margin-top:8px" for={`${id}-start`}>{mode() === 'new' ? 'Starting from' : 'Commit, tag or branch'}</label>
              <input id={`${id}-start`} class="form-input mono" placeholder="HEAD" value={startPoint()} onInput={e => setStartPoint(e.currentTarget.value)} />
            </Show>
            <Show when={(newBranch() || mode() === 'detached') && branchError()}>
              <span class="form-error">{branchError()}</span>
            </Show>
            <label class="form-label" style="margin-top:8px" for={`${id}-folder`}>Folder</label>
            <div class="wt-path-row">
              <input id={`${id}-folder`} class="form-input mono" style="flex:1" placeholder="C:/path/to/new-worktree" value={path()} onInput={e => { setNewPath(e.currentTarget.value); setPathEdited(true); }} />
              <button class="btn-secondary" onClick={pickFolder}>Browse…</button>
            </div>
            <label class="form-checkbox" style="margin-top:8px">
              <input type="checkbox" checked={openAfter()} onChange={e => setOpenAfter(e.currentTarget.checked)} />
              Open it in a new tab
            </label>
            <div style="display:flex;justify-content:flex-end;align-items:center;gap:8px;margin-top:8px">
              <Show when={!busy() && createBlocker()}><span class="modal-hint" style="margin:0 auto 0 0">{createBlocker()}</span></Show>
              <button class="btn-secondary" disabled={busy()} onClick={() => setShowCreate(false)}>Cancel</button>
              <button class="btn-primary" disabled={!canCreate()} onClick={handleCreate}>{busy() ? 'Creating…' : 'Create worktree'}</button>
            </div>
          </div>
        </Show>

        <Show when={worktrees.loading && !worktrees()}>
          <div class="wt-empty"><span class="spinner" /> Loading…</div>
        </Show>
        <Show when={worktrees() && worktrees()!.length === 0}>
          <div class="wt-empty">No worktrees</div>
        </Show>
        <For each={worktrees() ?? []}>
          {(wt) => (
            <div class="wt-row">
              <div class="wt-row-main">
                <div class="wt-row-title">
                  <span class="wt-path" title={displayPath(wt.path)}>{displayPath(wt.path)}</span>
                  <Show when={wt.is_main}><span class="wt-badge">main</span></Show>
                  <Show when={wt.is_locked}><span class="wt-badge wt-badge-warn" title={wt.lock_reason || 'Locked'}>locked</span></Show>
                  <Show when={wt.is_prunable}><span class="wt-badge wt-badge-bad">prunable</span></Show>
                </div>
                <div class="wt-row-meta">
                  {wt.is_detached ? 'detached' : shortBranch(wt.branch)} · {wt.head_sha.slice(0, 7)}
                  <Show when={wt.lock_reason}> · {wt.lock_reason}</Show>
                </div>
              </div>
              <button class="btn-secondary" disabled={busy() || wt.is_prunable} onClick={() => { props.onClose(); void openWorktreeTab(wt.path); }}>Open</button>
              <Show when={!wt.is_main}>
                <button class="btn-secondary" disabled={busy()} onClick={() => withBusy(() => (wt.is_locked ? unlockWorktree : lockWorktree)(props.repoId, wt))}>
                  {wt.is_locked ? 'Unlock' : 'Lock'}
                </button>
                {/* Not red at rest: the removal confirm carries the danger. */}
                {/* Locked: aria-disabled, not disabled, so keyboard and screen reader users still reach the reason. */}
                <button class="btn-secondary" disabled={busy()} aria-disabled={wt.is_locked ? 'true' : undefined} title={wt.is_locked ? 'Unlock it first' : undefined}
                  onClick={() => { if (!wt.is_locked) requestRemoveWorktree(props.repoId, wt); }}>Remove…</button>
              </Show>
            </div>
          )}
        </For>
      </div>
    </ModalFrame>
  );
}
