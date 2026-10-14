import { createSignal, createEffect, For, Index, Show, onMount, onCleanup } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../gitActions';
import { activeModal, openModal } from '../stores/appStore';
import { ModalFrame } from './modals/ModalFrame';
import { showToast } from './Toast';
import { errorMessage } from '../utils/errorHandler';
import { withBackgroundNotice } from '../utils/notifications';
import { selectedCommitSha } from '../stores/repoStore';
import { asCommitSha } from './graph/graphStore';
import { isEditableTarget } from '../shortcuts';
import type { BranchInfo, RebaseAction, RebaseCommitPlan, RebasePlan, RebasePreview, RebaseResult, RebaseRunOptions, StatusInfo } from '../types';

type Step = 'select-onto' | 'plan' | 'preview' | 'applying';

const UI_ACTIONS: RebaseAction[] = ['pick', 'reword', 'edit', 'squash', 'fixup', 'drop'];
const ACTION_KEYS: Record<string, RebaseAction> = { p: 'pick', r: 'reword', e: 'edit', s: 'squash', f: 'fixup', d: 'drop' };

const ACTION_LABEL: Record<RebaseAction, string> = {
  pick:   'Pick',
  reword: 'Reword',
  edit:   'Edit',
  squash: 'Squash',
  fixup:  'Fixup',
  drop:   'Drop',
};

const ACTION_COLOR: Record<RebaseAction, string> = {
  pick:   'var(--fg-3)',
  reword: 'var(--lane-2)',
  edit:   'var(--lane-3)',
  squash: 'var(--lane-4)',
  fixup:  'var(--lane-1)',
  drop:   'var(--removed)',
};

export function InteractiveRebaseModal(props: { repoId: string; onClose: () => void }) {
  const [step, setStep] = createSignal<Step>('select-onto');
  const [branches, setBranches] = createSignal<BranchInfo[]>([]);
  const [ontoRef, setOntoRef] = createSignal('');
  const [plan, setPlan] = createSignal<RebasePlan | null>(null);
  const [preview, setPreview] = createSignal<RebasePreview | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [draggingIdx, setDraggingIdx] = createSignal<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = createSignal<number | null>(null);
  const [focusedIdx, setFocusedIdx] = createSignal<number>(0);
  const [rewordingIdx, setRewordingIdx] = createSignal<number | null>(null);

  const [dirty, setDirty] = createSignal(false);
  // Like `rebase.autoStash`: local changes are stashed and restored when the rebase ends.
  const [autostash, setAutostash] = createSignal(true);
  const [keepMerges, setKeepMerges] = createSignal(false);
  const blockedByChanges = () => dirty() && !autostash();
  const selectedSha = asCommitSha(selectedCommitSha());
  /** Base preselected by the caller (a branch dropped on another one). */
  const presetOnto = (activeModal()?.props as { onto?: string } | undefined)?.onto;

  // Without autostash apply_rebase refuses a dirty tree; checking up front gives a clear message.
  const checkDirty = async (): Promise<boolean> => {
    try {
      const st = await invoke<StatusInfo>('cmd_get_status', { repoId: props.repoId });
      const isDirty = st.staged.length + st.unstaged.length + (st.conflicted?.length ?? 0) > 0;
      setDirty(isDirty);
      return isDirty;
    } catch {
      return false;
    }
  };

  createEffect(async () => {
    void checkDirty();
    try {
      const bs = await invoke<BranchInfo[]>('cmd_list_branches', { repoId: props.repoId });
      // The list's own HEAD flag: the open tab's branch name lags behind a checkout made outside Gitsu.
      const usable = bs.filter(b => !(b.is_local && b.is_head) && !b.name.endsWith('/HEAD'));
      setBranches(usable);
      const defaultOnto = presetOnto ?? selectedSha ?? usable.find(b => b.is_local)?.name ?? usable[0]?.name ?? '';
      setOntoRef(defaultOnto);
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  const handlePrepare = async () => {
    setLoading(true);
    setError(null);
    try {
      if (await checkDirty() && !autostash()) return;
      const p = await invoke<RebasePlan>('cmd_prepare_rebase', {
        repoId: props.repoId,
        ontoRef: ontoRef(),
      });
      if (p.commits.length === 0) {
        setError('No commits to rebase — the branches may already be in sync.');
        return;
      }
      setPlan(p);
      setFocusedIdx(0);
      setStep('plan');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  const updatePlan = (fn: (commits: RebaseCommitPlan[]) => RebaseCommitPlan[]) => {
    const p = plan();
    if (!p) return;
    setPlan({ ...p, commits: fn([...p.commits]) });
  };

  const handleSetAction = (idx: number, action: RebaseAction) => {
    updatePlan(commits => {
      commits[idx] = { ...commits[idx], action };
      return commits;
    });
    if (action === 'reword') setRewordingIdx(idx);
    else if (rewordingIdx() === idx) setRewordingIdx(null);
  };

  const handleRewordMessage = (idx: number, msg: string) => {
    updatePlan(commits => {
      commits[idx] = { ...commits[idx], message: msg };
      return commits;
    });
  };

  const handleReorder = (from: number, to: number) => {
    if (from === to) return;
    updatePlan(commits => {
      const [moved] = commits.splice(from, 1);
      commits.splice(to, 0, moved);
      // Nothing to squash into at the top of the list.
      if (commits[0] && (commits[0].action === 'squash' || commits[0].action === 'fixup')) {
        commits[0] = { ...commits[0], action: 'pick' };
      }
      return commits.map((c, i) => (c.order === i ? c : { ...c, order: i }));
    });
  };

  const handleMoveUp   = (idx: number) => { if (idx > 0) handleReorder(idx, idx - 1); };
  const handleMoveDown = (idx: number) => {
    const p = plan();
    if (p && idx < p.commits.length - 1) handleReorder(idx, idx + 1);
  };

  const handlePreview = async () => {
    const p = plan();
    if (!p) return;
    setLoading(true);
    setError(null);
    try {
      const prev = await invoke<RebasePreview>('cmd_generate_rebase_preview', { plan: p });
      setPreview(prev);
      setStep('preview');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  const handleApply = async () => {
    const p = plan();
    if (!p) return;
    if (p.commits.some(c => c.action === 'reword' && !c.message.trim())) {
      setError('A reworded commit needs a message.');
      return;
    }
    setLoading(true);
    setError(null);
    if (await checkDirty() && !autostash()) { setLoading(false); return; }
    setStep('applying');
    const options: RebaseRunOptions = { autostash: autostash(), rebase_merges: keepMerges() };
    try {
      await exclusive(props.repoId, 'rebase', async () => {
        try {
          const res = await withBackgroundNotice('Interactive rebase', undefined, () => invoke<RebaseResult>('cmd_apply_rebase', { repoId: props.repoId, plan: p, options }));
          props.onClose();
          if (!res.success) {
            // Paused on an edit step or a conflict: the banner continues, skips or aborts it.
            showToast(res.conflicts.length ? 'Rebase stopped on conflicts' : 'Rebase paused', res.conflicts.length ? 'warn' : 'info', res.message);
            if (res.conflicts.length) openModal('conflicts');
            return;
          }
          const n = preview()?.estimated_result_commits ?? p.commits.length;
          const onto = /^[0-9a-f]{40}$/i.test(p.onto_branch) ? p.onto_branch.slice(0, 7) : p.onto_branch;
          showToast('Rebase complete', 'success', `${n} commit${n === 1 ? '' : 's'} onto ${onto}${res.message ? `. ${res.message}` : ''}`);
        } catch (e) {
          setError(errorMessage(e));
          setStep('preview');
        }
      });
    } finally {
      setLoading(false);
    }
  };

  // Pointer-based reordering: HTML5 drag events never fire in WebView2 while
  // Tauri's native file-drop handler is enabled (App relies on it for repo drops).
  const rowEls: HTMLElement[] = [];
  const startRowDrag = (e: PointerEvent, idx: number) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setFocusedIdx(idx);
    setDraggingIdx(idx);
    setDragOverIdx(idx);
  };
  const moveRowDrag = (e: PointerEvent) => {
    if (draggingIdx() === null) return;
    const n = plan()?.commits.length ?? 0;
    for (let i = 0; i < n; i++) {
      const r = rowEls[i]?.getBoundingClientRect();
      if (r && e.clientY >= r.top && e.clientY < r.bottom) { setDragOverIdx(i); return; }
    }
  };
  const endRowDrag = () => {
    const from = draggingIdx();
    const to = dragOverIdx();
    setDraggingIdx(null);
    setDragOverIdx(null);
    if (from !== null && to !== null && from !== to) {
      handleReorder(from, to);
      setFocusedIdx(to);
    }
  };

  const onKey = (e: KeyboardEvent) => {
    const p = plan();
    if (step() !== 'plan' || !p || isEditableTarget(e.target) || e.ctrlKey || e.metaKey) return;
    const idx = focusedIdx();
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const delta = e.key === 'ArrowUp' ? -1 : 1;
      const next = Math.max(0, Math.min(p.commits.length - 1, idx + delta));
      if (e.altKey) handleReorder(idx, next);
      setFocusedIdx(next);
      return;
    }
    const action = !e.altKey && !e.shiftKey ? ACTION_KEYS[e.key.toLowerCase()] : undefined;
    if (!action) return;
    if ((action === 'squash' || action === 'fixup') && idx === 0) return;
    e.preventDefault();
    handleSetAction(idx, action);
  };
  onMount(() => window.addEventListener('keydown', onKey));
  onCleanup(() => window.removeEventListener('keydown', onKey));

  const subtitle = () => {
    if (step() === 'select-onto') return 'Select the base branch';
    if (step() === 'plan') return `${plan()?.commits.length ?? 0} commit${plan()?.commits.length === 1 ? '' : 's'}, oldest first · drag or Alt+↑/↓ to reorder · P R E S F D to set action`;
    if (step() === 'preview') return 'Review changes before applying';
    return 'Applying rebase…';
  };

  return (
    <ModalFrame
      title="Interactive rebase"
      subtitle={subtitle()}
      width={700}
      busy={step() === 'applying'}
      onClose={props.onClose}
    >
      <div class="rebase-body">

        <Show when={blockedByChanges() && step() !== 'applying'}>
          <div class="rebase-dirty-banner">
            You have uncommitted changes. Commit or stash them, or turn on "Autostash", before rebasing — the rebase rewrites the working tree.
            <button class="btn-secondary rebase-recheck" onClick={() => void checkDirty()}>Re-check</button>
          </div>
        </Show>

        {/* Error banner */}
        <Show when={error()}>
          <div style={{
            padding: '8px 16px', background: 'oklch(0.3 0.08 25 / 0.4)',
            'border-radius': '6px',
            'font-size': '12px', color: 'oklch(0.85 0.08 25)',
          }}>
            {error()}
          </div>
        </Show>

        {/* Step 1 — Select onto */}
        <Show when={step() === 'select-onto'}>
          <div style={{ display: 'flex', 'flex-direction': 'column', gap: '16px' }}>
            <p style={{ 'font-size': '12.5px', color: 'var(--fg-3)', margin: 0 }}>
              Commits between the selected branch and HEAD will be included in the rebase.
            </p>
            <div style={{ display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
              <label class="form-label">Rebase onto</label>
              <select
                class="form-input"
                value={ontoRef()}
                onChange={e => setOntoRef(e.currentTarget.value)}
              >
                <Show when={selectedSha}>
                  <option value={selectedSha!} selected={ontoRef() === selectedSha}>Selected commit {selectedSha!.slice(0, 7)}</option>
                </Show>
                <optgroup label="Local">
                  <For each={branches().filter(b => b.is_local)}>{(b) => (
                    <option value={b.name} selected={ontoRef() === b.name}>{b.name}</option>
                  )}</For>
                </optgroup>
                <optgroup label="Remote">
                  <For each={branches().filter(b => !b.is_local)}>{(b) => (
                    <option value={b.name} selected={ontoRef() === b.name}>{b.name}</option>
                  )}</For>
                </optgroup>
              </select>
            </div>
          </div>
        </Show>

        {/* Step 2 — Plan editor */}
        <Show when={step() === 'plan' && plan()}>
          {(p) => (
            <div style={{ display: 'flex', 'flex-direction': 'column', flex: 1, 'min-height': 0 }}>
              <div style={{ flex: 1, 'overflow-y': 'auto', display: 'flex', 'flex-direction': 'column', gap: '2px' }}>
                <Index each={p().commits}>{(commitAcc, i) => {
                  const idx = () => i;
                  return (
                  <div
                    style={{
                      display: 'grid',
                      'grid-template-columns': '20px 60px 1fr 90px 120px 48px',
                      'align-items': 'center',
                      gap: '4px',
                      padding: '4px 6px',
                      'border-radius': '4px',
                      background: focusedIdx() === idx()
                        ? 'var(--bg-2)'
                        : dragOverIdx() === idx() ? 'var(--accent-soft)' : 'transparent',
                      opacity: draggingIdx() === idx() ? 0.4 : 1,
                      cursor: 'default',
                      'border-left': `2px solid ${ACTION_COLOR[commitAcc().action]}`,
                      transition: 'opacity 0.1s',
                    }}
                    ref={(el) => { rowEls[i] = el; }}
                    onClick={() => setFocusedIdx(idx())}
                  >
                    {/* Drag handle */}
                    <div
                      style={{ color: 'var(--fg-4)', cursor: draggingIdx() === null ? 'grab' : 'grabbing', display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'touch-action': 'none' }}
                      onPointerDown={(e) => startRowDrag(e, idx())}
                      onPointerMove={moveRowDrag}
                      onPointerUp={endRowDrag}
                      onPointerCancel={() => { setDraggingIdx(null); setDragOverIdx(null); }}
                    >
                      <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
                        <circle cx="3" cy="3" r="1.2"/><circle cx="7" cy="3" r="1.2"/>
                        <circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/>
                        <circle cx="3" cy="11" r="1.2"/><circle cx="7" cy="11" r="1.2"/>
                      </svg>
                    </div>
                    {/* SHA */}
                    <div style={{ 'font-family': 'var(--font-mono)', 'font-size': '10px', color: 'var(--fg-4)' }}>
                      {commitAcc().sha.slice(0, 7)}
                    </div>
                    {/* Message + reword input */}
                    <div style={{ 'min-width': 0 }}>
                      <Show
                        when={rewordingIdx() === idx()}
                        fallback={
                          <div style={{ overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap', 'font-size': '12px', color: commitAcc().action === 'drop' ? 'var(--fg-4)' : 'var(--fg)', 'text-decoration': commitAcc().action === 'drop' ? 'line-through' : 'none' }}>
                            {commitAcc().message}
                          </div>
                        }
                      >
                        <input
                          class="form-input"
                          style={{ padding: '2px 6px', 'font-size': '11.5px', width: '100%', height: '26px' }}
                          value={commitAcc().message}
                          onInput={e => handleRewordMessage(idx(), e.currentTarget.value)}
                          onClick={e => e.stopPropagation()}
                          autofocus
                        />
                      </Show>
                    </div>
                    {/* Author */}
                    <div style={{ overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap', 'font-size': '10.5px', color: 'var(--fg-4)' }}>
                      {commitAcc().author}
                    </div>
                    {/* Action select */}
                    <select
                      class="form-input"
                      style={{ padding: '2px 4px', 'font-size': '11px', color: ACTION_COLOR[commitAcc().action], height: '26px' }}
                      value={commitAcc().action}
                      onChange={e => handleSetAction(idx(), e.currentTarget.value as RebaseAction)}
                      onClick={e => e.stopPropagation()}
                    >
                      <For each={UI_ACTIONS}>{(a) => (
                        <option value={a} disabled={(a === 'squash' || a === 'fixup') && idx() === 0}>{ACTION_LABEL[a]}</option>
                      )}</For>
                    </select>
                    {/* Move up/down */}
                    <div style={{ display: 'flex', gap: '2px' }}>
                      <button
                        class="icon-btn-sm"
                        title="Move up"
                        disabled={idx() === 0}
                        onClick={(e) => { e.stopPropagation(); handleMoveUp(idx()); }}
                      >
                        <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M2 7l3-4 3 4"/>
                        </svg>
                      </button>
                      <button
                        class="icon-btn-sm"
                        title="Move down"
                        disabled={idx() === p().commits.length - 1}
                        onClick={(e) => { e.stopPropagation(); handleMoveDown(idx()); }}
                      >
                        <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M2 3l3 4 3-4"/>
                        </svg>
                      </button>
                    </div>
                  </div>
                  );
                }}</Index>
              </div>
              {/* Action legend */}
              <div style={{ 'border-top': '1px solid var(--border)', 'padding-top': '6px', 'margin-top': '4px', display: 'flex', gap: '12px', 'flex-wrap': 'wrap' }}>
                <For each={UI_ACTIONS.map(a => [a, ACTION_COLOR[a]] as [RebaseAction, string])}>{([action, color]) => (
                  <span style={{ 'font-size': '10px', color, display: 'flex', 'align-items': 'center', gap: '3px' }}>
                    <span style={{ 'font-weight': 700 }}>{action[0].toUpperCase()}</span>
                    <span style={{ color: 'var(--fg-4)' }}>{ACTION_LABEL[action]}</span>
                  </span>
                )}</For>
              </div>
            </div>
          )}
        </Show>

        {/* Step 3 — Preview */}
        <Show when={step() === 'preview' && preview()}>
          {(prev) => (
            <div style={{ display: 'flex', 'flex-direction': 'column', gap: '12px', 'overflow-y': 'auto', flex: 1 }}>
              <div style={{ padding: '12px', background: 'var(--bg-3)', 'border-radius': '6px', display: 'flex', gap: '24px' }}>
                <div>
                  <div style={{ 'font-size': '10px', color: 'var(--fg-4)', 'text-transform': 'uppercase', 'letter-spacing': '0.06em', 'margin-bottom': '2px' }}>Result commits</div>
                  <div style={{ 'font-size': '20px', 'font-weight': 700, color: 'var(--fg)', 'font-family': 'var(--font-mono)' }}>{prev().estimated_result_commits}</div>
                </div>
                <div>
                  <div style={{ 'font-size': '10px', color: 'var(--fg-4)', 'text-transform': 'uppercase', 'letter-spacing': '0.06em', 'margin-bottom': '2px' }}>Dropped</div>
                  <div style={{ 'font-size': '20px', 'font-weight': 700, color: prev().removed_commits.length > 0 ? 'var(--removed)' : 'var(--fg-3)', 'font-family': 'var(--font-mono)' }}>{prev().removed_commits.length}</div>
                </div>
                <div>
                  <div style={{ 'font-size': '10px', color: 'var(--fg-4)', 'text-transform': 'uppercase', 'letter-spacing': '0.06em', 'margin-bottom': '2px' }}>Squashed</div>
                  <div style={{ 'font-size': '20px', 'font-weight': 700, color: 'var(--lane-4)', 'font-family': 'var(--font-mono)' }}>{Object.values(prev().squashed_into).reduce((n, arr) => n + arr.length, 0)}</div>
                </div>
              </div>
              <Show when={prev().removed_commits.length > 0}>
                <div style={{ padding: '10px 12px', background: 'oklch(0.25 0.05 25 / 0.3)', 'border-radius': '6px', 'border-left': '3px solid var(--removed)' }}>
                  <div style={{ 'font-size': '10px', 'font-weight': 700, color: 'var(--removed)', 'text-transform': 'uppercase', 'letter-spacing': '0.06em', 'margin-bottom': '6px' }}>
                    Will be dropped
                  </div>
                  <For each={prev().removed_commits}>{(sha) => {
                    const commit = prev().plan.commits.find(c => c.sha === sha);
                    return (
                      <div style={{ 'font-size': '11.5px', color: 'var(--fg-3)', display: 'flex', gap: '8px' }}>
                        <span style={{ 'font-family': 'var(--font-mono)', color: 'var(--fg-4)' }}>{sha.slice(0, 7)}</span>
                        <span>{commit?.message ?? ''}</span>
                      </div>
                    );
                  }}</For>
                </div>
              </Show>
              <Show when={Object.keys(prev().squashed_into).length > 0}>
                <div style={{ padding: '10px 12px', background: 'oklch(0.25 0.05 270 / 0.2)', 'border-radius': '6px', 'border-left': '3px solid var(--lane-4)' }}>
                  <div style={{ 'font-size': '10px', 'font-weight': 700, color: 'var(--lane-4)', 'text-transform': 'uppercase', 'letter-spacing': '0.06em', 'margin-bottom': '6px' }}>
                    Squash groups
                  </div>
                  <For each={Object.entries(prev().squashed_into)}>{([into, shas]) => {
                    const target = prev().plan.commits.find(c => c.sha === into);
                    return (
                      <div style={{ 'font-size': '11.5px', color: 'var(--fg-3)' }}>
                        <div style={{ color: 'var(--fg)', 'font-weight': 500 }}>
                          <span style={{ 'font-family': 'var(--font-mono)', color: 'var(--fg-4)' }}>{into.slice(0, 7)}</span> {target?.message}
                        </div>
                        <div style={{ 'padding-left': '12px', color: 'var(--fg-4)' }}>
                          ↳ absorbs {shas.length} commit{shas.length !== 1 ? 's' : ''}
                        </div>
                      </div>
                    );
                  }}</For>
                </div>
              </Show>
              <div class="rebase-options">
                <label title="Stash local changes before the rebase and restore them when it ends (rebase.autoStash)">
                  <input type="checkbox" checked={autostash()} onChange={e => setAutostash(e.currentTarget.checked)} /> Autostash local changes
                </label>
                <label title="Recreate merge commits (--rebase-merges) instead of flattening them. Commits keep Git's order: reordering is ignored.">
                  <input type="checkbox" checked={keepMerges()} onChange={e => setKeepMerges(e.currentTarget.checked)} /> Keep merges
                </label>
              </div>
              <Show when={prev().plan.commits.some(c => c.action === 'edit')}>
                <div class="rebase-note">The rebase stops after each "Edit" commit: amend or split it, then press Continue in the banner.</div>
              </Show>
              <div style={{ padding: '8px 12px', background: 'oklch(0.28 0.04 50 / 0.3)', 'border-radius': '6px', 'font-size': '11.5px', color: 'oklch(0.75 0.06 50)' }}>
                ⚠ Rebase rewrites history. Do not rebase commits that have already been pushed to a shared branch.
              </div>
            </div>
          )}
        </Show>

        {/* Step 4 — Applying */}
        <Show when={step() === 'applying'}>
          <div style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'center', flex: 1, 'flex-direction': 'column', gap: '12px', 'min-height': '120px' }}>
            <div class="spinner" style={{ width: '32px', height: '32px' }}/>
            <span style={{ 'font-size': '12.5px', color: 'var(--fg-3)' }}>Applying rebase…</span>
          </div>
        </Show>

        {/* Footer buttons */}
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:4px">
          <Show when={step() !== 'select-onto' && step() !== 'applying'}>
            <button
              class="btn-secondary"
              onClick={() => setStep(step() === 'preview' ? 'plan' : 'select-onto')}
              disabled={loading()}
            >Back</button>
          </Show>
          <button class="btn-secondary" onClick={props.onClose} disabled={loading()}>Cancel</button>
          <Show when={step() === 'select-onto'}>
            <button class="btn-primary" disabled={loading() || !ontoRef() || blockedByChanges()} onClick={handlePrepare}>
              {loading() ? '…' : 'Next'}
            </button>
          </Show>
          <Show when={step() === 'plan'}>
            <button class="btn-primary" disabled={loading() || !plan()} onClick={handlePreview}>
              {loading() ? '…' : 'Preview →'}
            </button>
          </Show>
          <Show when={step() === 'preview'}>
            <button class="btn-primary" disabled={loading() || blockedByChanges()} onClick={handleApply}>
              {loading() ? '…' : 'Apply rebase'}
            </button>
          </Show>
        </div>
      </div>
    </ModalFrame>
  );
}
