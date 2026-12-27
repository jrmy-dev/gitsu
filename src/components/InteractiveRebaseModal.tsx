import { createSignal, createEffect, For, Index, Show } from 'solid-js';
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
import { Icon } from '../icons';
import { formatShortcut } from '../keys';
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

/** One sentence from the real plan, e.g. "Rewrites 4 commits into 3: 1 dropped, 2 reworded"; zero counts are left out. */
export function rebaseSummary(p: RebasePreview): string {
  const n = p.plan.commits.length;
  const squashed = Object.values(p.squashed_into).reduce((sum, shas) => sum + shas.length, 0);
  const reworded = p.plan.commits.filter(c => c.action === 'reword').length;
  const edited = p.plan.commits.filter(c => c.action === 'edit').length;
  const parts = [
    p.removed_commits.length ? `${p.removed_commits.length} dropped` : '',
    squashed ? `${squashed} squashed` : '',
    reworded ? `${reworded} reworded` : '',
    edited ? `${edited} to edit` : '',
  ].filter(Boolean);
  const head = `Rewrites ${n} commit${n === 1 ? '' : 's'} into ${p.estimated_result_commits}`;
  return parts.length ? `${head}: ${parts.join(', ')}` : `${head}.`;
}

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
        setError('No commits to rebase: the branches may already be in sync.');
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

  // Plan changes are visual only (a select, a moved row): one live region says what happened.
  const [planStatus, setPlanStatus] = createSignal('');
  const announce = (text: string) => {
    // Cleared first, so the same sentence twice in a row is announced again.
    setPlanStatus('');
    queueMicrotask(() => setPlanStatus(text));
  };

  const handleSetAction = (idx: number, action: RebaseAction) => {
    const sha7 = plan()?.commits[idx]?.sha.slice(0, 7);
    updatePlan(commits => {
      commits[idx] = { ...commits[idx], action };
      return commits;
    });
    if (action === 'reword') setRewordingIdx(idx);
    else if (rewordingIdx() === idx) setRewordingIdx(null);
    if (sha7) announce(`${sha7} set to ${ACTION_LABEL[action]}`);
  };

  const handleRewordMessage = (idx: number, msg: string) => {
    updatePlan(commits => {
      commits[idx] = { ...commits[idx], message: msg };
      return commits;
    });
  };

  const handleReorder = (from: number, to: number) => {
    if (from === to) return;
    const p = plan();
    const sha7 = p?.commits[from]?.sha.slice(0, 7);
    if (p && sha7) announce(`${sha7} moved to position ${to + 1} of ${p.commits.length}`);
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

  // On the list, not the window: the letters and arrows belong to the rows, never to the footer or another control.
  const onKey = (e: KeyboardEvent) => {
    const p = plan();
    if (step() !== 'plan' || !p || isEditableTarget(e.target) || e.ctrlKey || e.metaKey) return;
    if (e.target instanceof HTMLElement && e.target.closest('select, button, input')) return;
    const idx = focusedIdx();
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const delta = e.key === 'ArrowUp' ? -1 : 1;
      const next = Math.max(0, Math.min(p.commits.length - 1, idx + delta));
      if (e.altKey) handleReorder(idx, next);
      setFocusedIdx(next);
      rowEls[next]?.focus();
      return;
    }
    const action = !e.altKey && !e.shiftKey ? ACTION_KEYS[e.key.toLowerCase()] : undefined;
    if (!action) return;
    if ((action === 'squash' || action === 'fixup') && idx === 0) return;
    e.preventDefault();
    handleSetAction(idx, action);
  };

  const subtitle = () => {
    if (step() === 'select-onto') return 'Select the base branch';
    if (step() === 'plan') return `${plan()?.commits.length ?? 0} commit${plan()?.commits.length === 1 ? '' : 's'}, oldest first`;
    if (step() === 'preview') return 'Review changes before applying';
    return 'Applying rebase…';
  };

  const footerButtons = () => (
        <>
          <Show when={step() !== 'select-onto' && step() !== 'applying'}>
            {/* Back steps out of the flow: it stands apart on the left, Cancel and the primary on the right. */}
            <button
              class="btn-secondary rebase-back"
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
              {loading() ? '…' : 'Preview'}
            </button>
          </Show>
          <Show when={step() === 'preview'}>
            <button class="btn-primary" disabled={loading() || blockedByChanges()} onClick={handleApply}>
              {loading() ? '…' : 'Apply rebase'}
            </button>
          </Show>
        </>
  );

  return (
    <ModalFrame
      title="Interactive rebase"
      subtitle={subtitle()}
      width={700}
      busy={step() === 'applying'}
      onClose={props.onClose}
      footer={footerButtons()}
    >
      <div class="rebase-body">
        <div class="sr-only" role="status">{planStatus()}</div>

        <Show when={blockedByChanges() && step() !== 'applying'}>
          <div class="rebase-dirty-banner">
            You have uncommitted changes. Commit or stash them, or turn on “Autostash”, before rebasing: the rebase rewrites the working tree.
            <button class="btn-secondary rebase-recheck" onClick={() => void checkDirty()}>Re-check</button>
          </div>
        </Show>

        {/* Error banner */}
        <Show when={error()}>
          <div class="rebase-error" role="alert">
            {error()}
          </div>
        </Show>

        {/* Step 1 — Select onto */}
        <Show when={step() === 'select-onto'}>
          <div style={{ display: 'flex', 'flex-direction': 'column', gap: '16px' }}>
            <p style={{ 'font-size': '12.5px', color: 'var(--fg-3)', margin: 0 }}>
              Commits between the selected branch and HEAD are included in the rebase.
            </p>
            <div style={{ display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
              <label class="form-label" for="rebase-onto-select">Rebase onto</label>
              <select
                id="rebase-onto-select"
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
              <div style={{ flex: 1, 'overflow-y': 'auto', display: 'flex', 'flex-direction': 'column', gap: '2px' }} onKeyDown={onKey}>
                <Index each={p().commits}>{(commitAcc, i) => {
                  const idx = () => i;
                  return (
                  <div
                    class="rebase-row"
                    classList={{ dropped: commitAcc().action === 'drop', focused: focusedIdx() === idx() }}
                    // Roving focus: Tab enters the list once, on the current row; the arrows move between rows.
                    tabIndex={focusedIdx() === idx() ? 0 : -1}
                    role="group"
                    aria-label={`${commitAcc().sha.slice(0, 7)} ${commitAcc().message}, ${ACTION_LABEL[commitAcc().action]}`}
                    onFocus={() => setFocusedIdx(idx())}
                    style={{
                      display: 'grid',
                      'grid-template-columns': '20px 60px 1fr 90px 120px 48px',
                      'align-items': 'center',
                      gap: '4px',
                      padding: '4px 6px',
                      'border-radius': '4px',
                      // The current row's cue is a class (mergetool.css); only the drop target is tinted here.
                      background: focusedIdx() !== idx() && dragOverIdx() === idx() ? 'var(--accent-soft)' : 'transparent',
                      // Every action reads in ink; a dropped commit strikes its subject only (mergetool.css), so its
                      // controls keep full contrast. Fading is for the row being dragged.
                      opacity: draggingIdx() === idx() ? 0.4 : 1,
                      cursor: 'default',
                      transition: 'opacity 0.1s',
                    }}
                    ref={(el) => { rowEls[i] = el; }}
                    onClick={() => setFocusedIdx(idx())}
                  >
                    {/* Drag handle */}
                    <div
                      style={{ color: 'var(--fg-4)', cursor: draggingIdx() === null ? 'grab' : 'grabbing', display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'touch-action': 'none' }}
                      title="Drag to reorder"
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
                          <div class="rebase-subject" style={{ overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap', 'font-size': 'var(--fs-sm)' }}>
                            {commitAcc().message}
                          </div>
                        }
                      >
                        <input
                          class="form-input"
                          aria-label={`New message for ${commitAcc().sha.slice(0, 7)}`}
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
                      class="form-input rebase-action-select"
                      aria-label={`Action for ${commitAcc().sha.slice(0, 7)} ${commitAcc().message}`}
                      style={{ padding: '2px 4px', 'font-size': 'var(--fs-xs)', height: '26px' }}
                      value={commitAcc().action}
                      onChange={e => handleSetAction(idx(), e.currentTarget.value as RebaseAction)}
                      onClick={e => e.stopPropagation()}
                    >
                      <For each={UI_ACTIONS}>{(a) => (
                        <option value={a} disabled={(a === 'squash' || a === 'fixup') && idx() === 0}>{ACTION_LABEL[a]}</option>
                      )}</For>
                    </select>
                    {/* Move up/down */}
                    <div class="rebase-move row-move" style={{ display: 'flex', gap: '2px' }}>
                      <button
                        class="icon-btn-sm"
                        title={`Move up (${formatShortcut('Alt+ArrowUp')})`}
                        aria-label={`Move ${commitAcc().sha.slice(0, 7)} up`}
                        disabled={idx() === 0}
                        onClick={(e) => { e.stopPropagation(); handleMoveUp(idx()); }}
                      >
                        {Icon.arrowUp(12)}
                      </button>
                      <button
                        class="icon-btn-sm"
                        title={`Move down (${formatShortcut('Alt+ArrowDown')})`}
                        aria-label={`Move ${commitAcc().sha.slice(0, 7)} down`}
                        disabled={idx() === p().commits.length - 1}
                        onClick={(e) => { e.stopPropagation(); handleMoveDown(idx()); }}
                      >
                        {Icon.arrowDown(12)}
                      </button>
                    </div>
                  </div>
                  );
                }}</Index>
              </div>
              <div class="rebase-legend">
                <span class="rebase-legend-title">Keys, in the list:</span>
                <For each={UI_ACTIONS}>{(action) => (
                  <span class="rebase-legend-item" style={{ color: 'var(--fg-2)' }}>
                    <kbd>{action[0].toUpperCase()}</kbd>{ACTION_LABEL[action]}
                  </span>
                )}</For>
                <span class="rebase-legend-item"><kbd>{formatShortcut('Alt+ArrowUp')}/{formatShortcut('ArrowDown')}</kbd>Move</span>
              </div>
            </div>
          )}
        </Show>

        {/* Step 3 — Preview */}
        <Show when={step() === 'preview' && preview()}>
          {(prev) => (
            <div class="rebase-preview">
              <p class="rebase-summary">{rebaseSummary(prev())}</p>
              <Show when={prev().removed_commits.length > 0}>
                <div class="rebase-group">
                  <div class="rebase-group-title">Dropped</div>
                  <For each={prev().removed_commits}>{(sha) => {
                    const commit = prev().plan.commits.find(c => c.sha === sha);
                    return (
                      <div class="rebase-group-row">
                        <span class="rebase-group-sha">{sha.slice(0, 7)}</span>
                        <span class="rebase-group-msg">{commit?.message ?? ''}</span>
                      </div>
                    );
                  }}</For>
                </div>
              </Show>
              <Show when={Object.keys(prev().squashed_into).length > 0}>
                <div class="rebase-group">
                  <div class="rebase-group-title">Squash groups</div>
                  <For each={Object.entries(prev().squashed_into)}>{([into, shas]) => {
                    const target = prev().plan.commits.find(c => c.sha === into);
                    return (
                      <div class="rebase-group-row">
                        <span class="rebase-group-sha">{into.slice(0, 7)}</span>
                        <span class="rebase-group-msg">{target?.message}</span>
                        <span class="rebase-group-note">absorbs {shas.length} commit{shas.length !== 1 ? 's' : ''}</span>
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
                <div class="rebase-note">The rebase stops after each “Edit” commit: amend or split it, then press Continue in the banner.</div>
              </Show>
              {/* A quiet note, not a warning: the preview does not know whether these commits were pushed. */}
              <div class="rebase-note" role="note">Rebase rewrites history: do not rebase commits that are already pushed to a shared branch.</div>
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
      </div>
    </ModalFrame>
  );
}
