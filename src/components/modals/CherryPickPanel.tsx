// Interactive cherry-pick: commits (from a multi-selection or another branch's history) are
// picked or dropped and reordered, then applied in order onto HEAD with `git cherry-pick`. A
// conflict pauses the sequence; the banner continues, skips or aborts it.
import { createResource, createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { activeModal, closeModal, openModal } from '../../stores/appStore';
import { getActiveRepo } from '../../stores/repoStore';
import { exclusive } from '../../gitActions';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { isEditableTarget } from '../../shortcuts';
import { Icon } from '../../icons';
import { formatShortcut } from '../../keys';
import { addItems, branchItems, moveItem, pickedShas, togglePick, type PickItem } from '../cherryPickPlan';
import type { BranchInfo, CommitInfo, RebaseResult } from '../../types';

/** Modal props: the commits to start with, oldest first. */
export interface CherryPickPanelProps { commits?: { sha: string; message_short: string; author: string }[] }

/** Commits added at once from a branch. */
const BRANCH_LIMIT = 200;

export function CherryPickPanel() {
  const repo = getActiveRepo();
  const start = (activeModal()?.props as CherryPickPanelProps | undefined)?.commits ?? [];
  const [items, setItems] = createSignal<PickItem[]>(start.map(c => ({ sha: c.sha, summary: c.message_short, author: c.author, pick: true })));
  const [focused, setFocused] = createSignal(0);
  const [source, setSource] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);

  const [branches] = createResource(() => repo?.id, async (id) => {
    try {
      const all = await invoke<BranchInfo[]>('cmd_list_branches', { repoId: id });
      return all.filter(b => !b.is_head && !b.name.endsWith('/HEAD'));
    } catch { return [] as BranchInfo[]; }
  });

  async function addFromBranch() {
    const id = repo?.id;
    const name = source();
    if (!id || !name) return;
    setError(null);
    setNotice(null);
    try {
      const commits = await invoke<CommitInfo[]>('cmd_commits_between', { repoId: id, base: 'HEAD', head: name, limit: BRANCH_LIMIT + 1, oldestFirst: true });
      const { items: fresh, truncated } = branchItems(commits, BRANCH_LIMIT);
      if (!fresh.length) { setError(`${name} has no commits that are not on the current branch.`); return; }
      setItems(list => addItems(list, fresh));
      if (truncated) setNotice(`${name} has more than ${BRANCH_LIMIT} commits that are not on the current branch: only the ${BRANCH_LIMIT} oldest were added.`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  let listEl: HTMLDivElement | undefined;
  // The row's checkbox is its focus target: Space then toggles it natively and the reader says picked or not.
  // Looked up by position at call time: a toggled or moved row is re-created, so a ref taken at creation goes stale.
  const focusRow = (i: number) => {
    setFocused(i);
    listEl?.querySelectorAll<HTMLInputElement>('.cp-row input[type="checkbox"]')[i]?.focus();
  };

  const move = (i: number, dir: -1 | 1) => {
    const list = items();
    const next = i + dir;
    if (next < 0 || next >= list.length) return;
    const sha7 = list[i].sha.slice(0, 7);
    setItems(moveItem(list, i, dir));
    setFocused(f => Math.max(0, Math.min(items().length - 1, f === i ? next : f)));
    setNotice(`Moved ${sha7} to position ${next + 1} of ${list.length}`);
  };

  function onKey(e: KeyboardEvent) {
    // The row's buttons and the branch select keep their own keys.
    const t = e.target as HTMLElement | null;
    if (isEditableTarget(e.target) || t?.tagName === 'BUTTON' || t?.tagName === 'SELECT' || !items().length) return;
    const i = focused();
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const dir = e.key === 'ArrowUp' ? -1 : 1;
      if (e.altKey) { move(i, dir); focusRow(focused()); }
      else focusRow(Math.max(0, Math.min(items().length - 1, i + dir)));
    }
  }

  async function apply() {
    const id = repo?.id;
    const shas = pickedShas(items());
    if (!id || !shas.length || busy()) return;
    setBusy(true);
    try {
      await exclusive(id, 'cherry-pick', async () => {
        try {
          const res = await invoke<RebaseResult>('cmd_cherry_pick_sequence', { repoId: id, shas });
          if (res.success) {
            showToast(`Cherry-picked ${shas.length} commit${shas.length === 1 ? '' : 's'}`, 'success', res.message || undefined);
            closeModal();
          } else if (res.conflicts.length) {
            showToast('Cherry-pick stopped on conflicts', 'warn', res.message);
            openModal('conflicts');
          } else {
            showToast('Cherry-pick paused', 'info', res.message);
            closeModal();
          }
        } catch (e) {
          toastError(e, 'Cherry-pick failed');
        }
      });
    } finally {
      setBusy(false);
    }
  }

  const count = () => pickedShas(items()).length;

  return (
    <ModalFrame
      title="Interactive cherry-pick"
      subtitle={`Commits are applied top to bottom onto ${repo?.branch || 'HEAD'}`}
      width={640}
      busy={busy()}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={busy() || !count()} aria-busy={busy() ? 'true' : undefined} onClick={apply}>
            {busy() ? 'Applying…' : count() ? `Cherry-pick ${count()} commit${count() === 1 ? '' : 's'}` : 'Cherry-pick'}
          </button>
        </>
      }
    >
      <div class="cp-panel">
        <div class="cp-source">
          <select class="form-input" value={source()} onChange={e => setSource(e.currentTarget.value)} aria-label="Branch to take commits from">
            <option value="">Add commits from a branch…</option>
            <For each={branches() ?? []}>{(b) => <option value={b.name}>{b.name}</option>}</For>
          </select>
          <button class="btn-secondary" disabled={!source()} onClick={addFromBranch}>Add</button>
        </div>
        <Show when={error()}><div class="prompt-error">{error()}</div></Show>
        {/* Mounted from the start: a live region inserted already filled is often not announced. */}
        <div class="cp-notice" role="status">{notice() ?? ''}</div>
        <Show when={items().length} fallback={<div class="cp-empty">
          <strong>Pick a branch to add its missing commits.</strong>
          <span>Or use Interactive cherry‑pick… from commits in the graph.</span>
        </div>}>
          {/* A list, not a listbox: rows hold their own checkbox and buttons. The checkbox name stays fixed; its state says picked or not. */}
          <div class="cp-list" role="list" aria-label="Commits to cherry-pick" ref={listEl} onKeyDown={onKey}>
            <For each={items()}>{(it, i) => (
              <div class="cp-row" onFocusIn={() => setFocused(i())} classList={{ focused: focused() === i(), dropped: !it.pick }} role="listitem" aria-current={focused() === i() ? 'true' : undefined} onClick={() => setFocused(i())}>
                <label class="file-row-check-hit">
                  <input type="checkbox" aria-label={`Pick ${it.sha.slice(0, 7)} ${it.summary}`} checked={it.pick} title={it.pick ? 'Pick (Space to drop)' : 'Dropped (Space to pick)'} onChange={() => { const k = i(); setItems(list => togglePick(list, k)); focusRow(k); }} />
                </label>
                <span class="cp-sha mono">{it.sha.slice(0, 7)}</span>
                <span class="cp-summary" title={it.summary}>{it.summary}</span>
                <span class="cp-author">{it.author}</span>
                <button class="icon-btn-sm row-move" title={`Move up (${formatShortcut('Alt+ArrowUp')})`} aria-label={`Move ${it.sha.slice(0, 7)} up`} disabled={i() === 0} onClick={(e) => { e.stopPropagation(); move(i(), -1); }}>{Icon.arrowUp(12)}</button>
                <button class="icon-btn-sm row-move" title={`Move down (${formatShortcut('Alt+ArrowDown')})`} aria-label={`Move ${it.sha.slice(0, 7)} down`} disabled={i() === items().length - 1} onClick={(e) => { e.stopPropagation(); move(i(), 1); }}>{Icon.arrowDown(12)}</button>
              </div>
            )}</For>
          </div>
          <p class="modal-hint">Arrows move between commits. Space picks or drops. Alt+↑/↓ moves the commit.</p>
        </Show>
      </div>
    </ModalFrame>
  );
}
