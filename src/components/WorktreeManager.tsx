import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../gitActions';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import { ModalFrame } from './modals/ModalFrame';
import { showToast } from './Toast';
import { confirm } from './ConfirmDialog';
import { errorMessage, toastError } from '../utils/errorHandler';
import { getActiveRepo, repoVersion } from '../stores/repoStore';
import { validateRefName } from '../utils/refNames';
import type { BranchInfo, WorktreeInfo } from '../types';

interface WorktreeManagerProps {
  repoId: string;
  onClose: () => void;
}

const shortBranch = (b: string) => b.replace(/^refs\/heads\//, '');

export function WorktreeManager(props: WorktreeManagerProps) {
  const [showCreate, setShowCreate] = createSignal(false);
  const [newPath, setNewPath] = createSignal('');
  const [newBranch, setNewBranch] = createSignal('');
  const [mode, setMode] = createSignal<'existing' | 'new'>('new');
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

  const branchError = () => (mode() === 'new' ? validateRefName(newBranch(), 'branch') : newBranch() ? null : 'Pick a branch');
  const canCreate = () => !busy() && !!newPath().trim() && !branchError();

  async function pickFolder() {
    try {
      const dir = await dialogOpen({ directory: true, multiple: false, title: 'Choose a folder for the new worktree' });
      if (typeof dir === 'string') {
        // git creates the final directory itself; suggest a sibling named after the branch.
        const leaf = (newBranch() || 'worktree').replace(/[\\/]+/g, '-');
        setNewPath(`${dir.replace(/[\\/]+$/, '')}/${leaf}`);
      }
    } catch (e) {
      toastError(e, 'Could not open folder picker');
    }
  }

  async function handleCreate() {
    if (!canCreate()) return;
    setBusy(true);
    try {
      await exclusive(props.repoId, 'add worktree', async () => {
        try {
          await invoke('cmd_add_worktree', {
            repoId: props.repoId,
            path: newPath().trim(),
            branch: newBranch().trim(),
            newBranch: mode() === 'new',
          });
          showToast('Worktree created', 'success', `${newBranch().trim()} → ${newPath().trim()}`);
          setNewPath('');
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
  }

  async function handleRemove(wt: WorktreeInfo) {
    const ok = await confirm({
      title: 'Remove worktree?',
      message: 'The worktree directory and its checkout will be deleted. The branch itself is kept.',
      detail: wt.path,
      confirmLabel: 'Remove',
      dangerConfirm: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await exclusive(props.repoId, 'remove worktree', async () => {
        try {
          try {
            await invoke('cmd_remove_worktree', { repoId: props.repoId, path: wt.path, force: false });
          } catch (e) {
            // git refuses to remove a worktree with local modifications unless forced.
            if (!/modified|untracked|dirty|--force|locked/i.test(errorMessage(e))) throw e;
            const force = await confirm({
              title: 'Worktree has changes',
              message: 'This worktree has uncommitted or untracked files. Remove it anyway and lose them?',
              detail: errorMessage(e),
              confirmLabel: 'Force remove',
              dangerConfirm: true,
            });
            if (!force) return;
            await invoke('cmd_remove_worktree', { repoId: props.repoId, path: wt.path, force: true });
          }
          showToast('Worktree removed', 'success', wt.path);
        } catch (e) {
          toastError(e, 'Could not remove worktree');
        }
      });
    } finally {
      setBusy(false);
      refetch();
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

  return (
    <ModalFrame
      title="Worktrees"
      subtitle={getActiveRepo()?.name}
      width={600}
      busy={busy()}
      onClose={props.onClose}
      onSubmit={showCreate() ? handleCreate : undefined}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={handlePrune} title="Remove administrative data for worktrees whose folder no longer exists">Prune</button>
          <div style="flex:1" />
          <button class="btn-secondary" disabled={busy()} onClick={props.onClose}>Close</button>
          <button class="btn-primary" disabled={busy()} onClick={() => setShowCreate(v => !v)}>
            {showCreate() ? 'Hide form' : 'New worktree'}
          </button>
        </>
      }
    >
      <div class="wt-manager">
        <Show when={showCreate()}>
          <div class="wt-create modal-form">
            <div class="wt-mode">
              <button class="conflict-chip" classList={{ active: mode() === 'new' }} onClick={() => { setMode('new'); setNewBranch(''); }}>New branch</button>
              <button class="conflict-chip" classList={{ active: mode() === 'existing' }} onClick={() => { setMode('existing'); setNewBranch(freeBranches()[0] ?? ''); }}>Existing branch</button>
            </div>
            <label class="form-label">Branch</label>
            <Show
              when={mode() === 'existing'}
              fallback={
                <input class="form-input mono" autofocus placeholder="feat/my-feature" value={newBranch()} onInput={e => setNewBranch(e.currentTarget.value)} />
              }
            >
              <select class="form-input" value={newBranch()} onChange={e => setNewBranch(e.currentTarget.value)}>
                <For each={freeBranches()}>{(b) => <option value={b} selected={b === newBranch()}>{b}</option>}</For>
              </select>
            </Show>
            <Show when={newBranch() && branchError()}>
              <span class="form-error">{branchError()}</span>
            </Show>
            <label class="form-label" style="margin-top:8px">Folder</label>
            <div class="wt-path-row">
              <input class="form-input mono" style="flex:1" placeholder="C:/path/to/new-worktree" value={newPath()} onInput={e => setNewPath(e.currentTarget.value)} />
              <button class="btn-secondary" onClick={pickFolder}>Browse…</button>
            </div>
            <div style="display:flex;justify-content:flex-end;margin-top:8px">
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
                  <span class="wt-path" title={wt.path}>{wt.path}</span>
                  <Show when={wt.is_main}><span class="wt-badge">main</span></Show>
                  <Show when={wt.is_locked}><span class="wt-badge wt-badge-warn">locked</span></Show>
                  <Show when={wt.is_prunable}><span class="wt-badge wt-badge-bad">prunable</span></Show>
                </div>
                <div class="wt-row-meta">
                  {wt.is_detached ? 'detached' : shortBranch(wt.branch)} · {wt.head_sha.slice(0, 7)}
                </div>
              </div>
              <Show when={!wt.is_main}>
                <button class="btn-danger" disabled={busy()} onClick={() => handleRemove(wt)}>Remove</button>
              </Show>
            </div>
          )}
        </For>
      </div>
    </ModalFrame>
  );
}
