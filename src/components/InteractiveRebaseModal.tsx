import { createSignal, createEffect, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { Icon } from '../icons';
import { showToast } from './Toast';
import type { BranchInfo, RebaseAction, RebaseCommitPlan, RebasePlan, RebasePreview } from '../types';

type Step = 'select-onto' | 'plan' | 'preview' | 'applying';

const ACTION_LABEL: Record<RebaseAction, string> = {
  pick:   'Pick',
  reword: 'Reword',
  edit:   'Edit',
  squash: 'Squash',
  fixup:  'Fixup',
  drop:   'Drop',
};

const ACTION_COLOR: Record<RebaseAction, string> = {
  pick:   'var(--fg-2)',
  reword: 'var(--br-2)',
  edit:   'var(--br-3)',
  squash: 'var(--br-4)',
  fixup:  'var(--br-1)',
  drop:   'var(--rem)',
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

  createEffect(async () => {
    try {
      const bs = await invoke<BranchInfo[]>('cmd_list_branches', { repoId: props.repoId });
      setBranches(bs);
      const head = bs.find(b => b.is_head);
      // Default onto: first local branch that isn't HEAD
      const defaultOnto = bs.find(b => b.is_local && !b.is_head)?.name ?? bs[0]?.name ?? 'main';
      setOntoRef(defaultOnto);
    } catch (e) {
      setError(String(e));
    }
  });

  const handlePrepare = async () => {
    setLoading(true);
    setError(null);
    try {
      const p = await invoke<RebasePlan>('cmd_prepare_rebase', {
        repoId: props.repoId,
        ontoRef: ontoRef(),
      });
      if (p.commits.length === 0) {
        setError('No commits to rebase — the branches may already be in sync.');
        return;
      }
      setPlan(p);
      setStep('plan');
    } catch (e) {
      setError(String(e));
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
      commits.forEach((c, i) => { c.order = i; });
      return commits;
    });
  };

  const handleMoveUp = (idx: number) => { if (idx > 0) handleReorder(idx, idx - 1); };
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
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  const handleApply = async () => {
    const p = plan();
    if (!p) return;
    setLoading(true);
    setError(null);
    setStep('applying');
    try {
      await invoke('cmd_apply_rebase', { repoId: props.repoId, plan: p });
      showToast('Rebase complete', 'success');
      props.onClose();
    } catch (e) {
      setError(String(e));
      setStep('preview');
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (step() !== 'plan') return;
    const p = plan();
    if (!p) return;
    const idx = focusedIdx();
    const actions: RebaseAction[] = ['pick', 'reword', 'squash', 'fixup', 'drop', 'edit'];
    const actionKeys: Record<string, RebaseAction> = {
      p: 'pick', r: 'reword', s: 'squash', f: 'fixup', d: 'drop', e: 'edit'
    };
    if (e.key === 'ArrowDown') { e.preventDefault(); setFocusedIdx(Math.min(idx + 1, p.commits.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setFocusedIdx(Math.max(idx - 1, 0)); }
    else if (actionKeys[e.key] && !e.ctrlKey && !e.metaKey) { e.preventDefault(); handleSetAction(idx, actionKeys[e.key]); }
    else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handlePreview(); }
  };

  return (
    <div class="scrim" onClick={props.onClose} onKeyDown={handleKeyDown} tabIndex={-1}>
      <div
        class="modal"
        style={{ width: '700px', "max-height": '88vh', display: 'flex', "flex-direction": 'column' }}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div class="head">
          <div>
            <h2>Interactive Rebase</h2>
            <div class="sub">
              {step() === 'select-onto' && 'Select the base branch'}
              {step() === 'plan' && `${plan()?.commits.length ?? 0} commits · P pick  R reword  S squash  F fixup  D drop`}
              {step() === 'preview' && 'Review changes before applying'}
              {step() === 'applying' && 'Applying rebase…'}
            </div>
          </div>
          <button class="x" onClick={props.onClose}>{Icon.cross(13)}</button>
        </div>

        {/* Error banner */}
        <Show when={error()}>
          <div style={{
            padding: '8px 16px', background: 'oklch(0.3 0.08 25 / 0.4)',
            "border-bottom": '1px solid oklch(0.5 0.12 25 / 0.6)',
            "font-size": '12px', color: 'oklch(0.85 0.08 25)',
            "flex-shrink": 0,
          }}>
            {error()}
          </div>
        </Show>

        {/* Body */}
        <div class="body" style={{ "flex-direction": 'column', flex: 1, "min-height": 0, overflow: 'hidden' }}>

          {/* Step 1 — Select onto */}
          <Show when={step() === 'select-onto'}>
            <div style={{ display: 'flex', "flex-direction": 'column', gap: '16px' }}>
              <p style={{ "font-size": '12.5px', color: 'var(--fg-2)', margin: 0 }}>
                Commits between the selected branch and HEAD will be included in the rebase.
              </p>
              <div style={{ display: 'flex', "flex-direction": 'column', gap: '6px' }}>
                <label style={{ "font-size": '10px', "font-weight": 600, "letter-spacing": '0.08em', "text-transform": 'uppercase', color: 'var(--fg-3)' }}>
                  Rebase onto
                </label>
                <select
                  class="select"
                  value={ontoRef()}
                  onChange={e => setOntoRef(e.currentTarget.value)}
                  style={{ padding: '6px 10px', "font-size": '12.5px' }}
                >
                  <For each={branches().filter(b => b.is_local && !b.is_head)}>{(b) => (
                    <option value={b.name}>{b.name}</option>
                  )}</For>
                  <For each={branches().filter(b => !b.is_local)}>{(b) => (
                    <option value={b.name}>{b.name}</option>
                  )}</For>
                </select>
              </div>
            </div>
          </Show>

          {/* Step 2 — Plan editor */}
          <Show when={step() === 'plan' && plan()}>
            {(p) => (
              <div style={{ display: 'flex', "flex-direction": 'column', flex: 1, "min-height": 0 }}>
                <div style={{ flex: 1, "overflow-y": 'auto', display: 'flex', "flex-direction": 'column', gap: '2px' }}>
                  <For each={p().commits}>{(commit, idx) => (
                    <div
                      style={{
                        display: 'grid',
                        "grid-template-columns": '20px 60px 1fr 90px 120px 48px',
                        "align-items": 'center',
                        gap: '4px',
                        padding: '4px 6px',
                        "border-radius": '4px',
                        background: focusedIdx() === idx()
                          ? 'var(--bg-2)'
                          : dragOverIdx() === idx() ? 'var(--accent-soft)' : 'transparent',
                        opacity: draggingIdx() === idx() ? 0.4 : 1,
                        cursor: 'default',
                        "border-left": `2px solid ${ACTION_COLOR[commit.action]}`,
                        transition: 'opacity 0.1s',
                      }}
                      onClick={() => setFocusedIdx(idx())}
                      draggable={true}
                      onDragStart={() => setDraggingIdx(idx())}
                      onDragEnd={() => { setDraggingIdx(null); setDragOverIdx(null); }}
                      onDragOver={(e) => { e.preventDefault(); setDragOverIdx(idx()); }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const from = draggingIdx();
                        if (from !== null) handleReorder(from, idx());
                        setDraggingIdx(null);
                        setDragOverIdx(null);
                      }}
                    >
                      {/* Drag handle */}
                      <div style={{ color: 'var(--fg-3)', cursor: 'grab', display: 'flex', "align-items": 'center', "justify-content": 'center' }}>
                        <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
                          <circle cx="3" cy="3" r="1.2"/><circle cx="7" cy="3" r="1.2"/>
                          <circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/>
                          <circle cx="3" cy="11" r="1.2"/><circle cx="7" cy="11" r="1.2"/>
                        </svg>
                      </div>

                      {/* SHA */}
                      <div style={{ "font-family": 'var(--font-mono)', "font-size": '10px', color: 'var(--fg-3)' }}>
                        {commit.sha.slice(0, 7)}
                      </div>

                      {/* Message + reword input */}
                      <div style={{ "min-width": 0 }}>
                        <Show
                          when={rewordingIdx() === idx()}
                          fallback={
                            <div style={{ overflow: 'hidden', "text-overflow": 'ellipsis', "white-space": 'nowrap', "font-size": '12px', color: commit.action === 'drop' ? 'var(--fg-3)' : 'var(--fg-0)', "text-decoration": commit.action === 'drop' ? 'line-through' : 'none' }}>
                              {commit.message}
                            </div>
                          }
                        >
                          <input
                            class="input"
                            style={{ padding: '2px 6px', "font-size": '11.5px', width: '100%' }}
                            value={commit.message}
                            onInput={e => handleRewordMessage(idx(), e.currentTarget.value)}
                            onClick={e => e.stopPropagation()}
                            autofocus
                          />
                        </Show>
                      </div>

                      {/* Author */}
                      <div style={{ overflow: 'hidden', "text-overflow": 'ellipsis', "white-space": 'nowrap', "font-size": '10.5px', color: 'var(--fg-3)' }}>
                        {commit.author}
                      </div>

                      {/* Action select */}
                      <select
                        class="select"
                        style={{ padding: '2px 4px', "font-size": '11px', color: ACTION_COLOR[commit.action] }}
                        value={commit.action}
                        onChange={e => handleSetAction(idx(), e.currentTarget.value as RebaseAction)}
                        onClick={e => e.stopPropagation()}
                      >
                        <option value="pick">Pick</option>
                        <option value="reword">Reword</option>
                        <option value="edit">Edit</option>
                        <option value="squash" disabled={idx() === 0}>Squash</option>
                        <option value="fixup" disabled={idx() === 0}>Fixup</option>
                        <option value="drop">Drop</option>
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
                  )}</For>
                </div>

                {/* Action legend */}
                <div style={{ "border-top": '1px solid var(--line)', "padding-top": '6px', "margin-top": '4px', display: 'flex', gap: '12px', "flex-wrap": 'wrap' }}>
                  <For each={Object.entries(ACTION_COLOR) as [RebaseAction, string][]}>{([action, color]) => (
                    <span style={{ "font-size": '10px', color, display: 'flex', "align-items": 'center', gap: '3px' }}>
                      <span style={{ "font-weight": 700 }}>{action[0].toUpperCase()}</span>
                      <span style={{ color: 'var(--fg-3)' }}>{ACTION_LABEL[action]}</span>
                    </span>
                  )}</For>
                </div>
              </div>
            )}
          </Show>

          {/* Step 3 — Preview */}
          <Show when={step() === 'preview' && preview()}>
            {(prev) => (
              <div style={{ display: 'flex', "flex-direction": 'column', gap: '12px', "overflow-y": 'auto', flex: 1 }}>
                {/* Summary */}
                <div style={{ padding: '12px', background: 'var(--bg-2)', "border-radius": '6px', display: 'flex', gap: '24px' }}>
                  <div>
                    <div style={{ "font-size": '10px', color: 'var(--fg-3)', "text-transform": 'uppercase', "letter-spacing": '0.06em', "margin-bottom": '2px' }}>Result commits</div>
                    <div style={{ "font-size": '20px', "font-weight": 700, color: 'var(--fg-0)', "font-family": 'var(--font-mono)' }}>{prev().estimated_result_commits}</div>
                  </div>
                  <div>
                    <div style={{ "font-size": '10px', color: 'var(--fg-3)', "text-transform": 'uppercase', "letter-spacing": '0.06em', "margin-bottom": '2px' }}>Dropped</div>
                    <div style={{ "font-size": '20px', "font-weight": 700, color: prev().removed_commits.length > 0 ? 'var(--rem)' : 'var(--fg-2)', "font-family": 'var(--font-mono)' }}>{prev().removed_commits.length}</div>
                  </div>
                  <div>
                    <div style={{ "font-size": '10px', color: 'var(--fg-3)', "text-transform": 'uppercase', "letter-spacing": '0.06em', "margin-bottom": '2px' }}>Squashed</div>
                    <div style={{ "font-size": '20px', "font-weight": 700, color: 'var(--br-4)', "font-family": 'var(--font-mono)' }}>{Object.values(prev().squashed_into).reduce((n, arr) => n + arr.length, 0)}</div>
                  </div>
                </div>

                {/* Dropped commits */}
                <Show when={prev().removed_commits.length > 0}>
                  <div style={{ padding: '10px 12px', background: 'oklch(0.25 0.05 25 / 0.3)', "border-radius": '6px', "border-left": '3px solid var(--rem)' }}>
                    <div style={{ "font-size": '10px', "font-weight": 700, color: 'var(--rem)', "text-transform": 'uppercase', "letter-spacing": '0.06em', "margin-bottom": '6px' }}>
                      Will be dropped
                    </div>
                    <div style={{ display: 'flex', "flex-direction": 'column', gap: '2px' }}>
                      <For each={prev().removed_commits}>{(sha) => {
                        const commit = prev().plan.commits.find(c => c.sha === sha);
                        return (
                          <div style={{ "font-size": '11.5px', color: 'var(--fg-2)', display: 'flex', gap: '8px' }}>
                            <span style={{ "font-family": 'var(--font-mono)', color: 'var(--fg-3)' }}>{sha.slice(0, 7)}</span>
                            <span>{commit?.message ?? ''}</span>
                          </div>
                        );
                      }}</For>
                    </div>
                  </div>
                </Show>

                {/* Squash groups */}
                <Show when={Object.keys(prev().squashed_into).length > 0}>
                  <div style={{ padding: '10px 12px', background: 'oklch(0.25 0.05 270 / 0.2)', "border-radius": '6px', "border-left": '3px solid var(--br-4)' }}>
                    <div style={{ "font-size": '10px', "font-weight": 700, color: 'var(--br-4)', "text-transform": 'uppercase', "letter-spacing": '0.06em', "margin-bottom": '6px' }}>
                      Squash groups
                    </div>
                    <div style={{ display: 'flex', "flex-direction": 'column', gap: '6px' }}>
                      <For each={Object.entries(prev().squashed_into)}>{([into, shas]) => {
                        const target = prev().plan.commits.find(c => c.sha === into);
                        return (
                          <div style={{ "font-size": '11.5px', color: 'var(--fg-2)' }}>
                            <div style={{ color: 'var(--fg-0)', "font-weight": 500 }}>
                              <span style={{ "font-family": 'var(--font-mono)', color: 'var(--fg-3)' }}>{into.slice(0, 7)}</span> {target?.message}
                            </div>
                            <div style={{ "padding-left": '12px', color: 'var(--fg-3)' }}>
                              ↳ absorbs {shas.length} commit{shas.length !== 1 ? 's' : ''}
                            </div>
                          </div>
                        );
                      }}</For>
                    </div>
                  </div>
                </Show>

                {/* Warning */}
                <div style={{ padding: '8px 12px', background: 'oklch(0.28 0.04 50 / 0.3)', "border-radius": '6px', "font-size": '11.5px', color: 'oklch(0.75 0.06 50)' }}>
                  ⚠ Rebase rewrites history. Do not rebase commits that have already been pushed to a shared branch.
                </div>
              </div>
            )}
          </Show>

          {/* Step 4 — Applying */}
          <Show when={step() === 'applying'}>
            <div style={{ display: 'flex', "align-items": 'center', "justify-content": 'center', flex: 1, "flex-direction": 'column', gap: '12px' }}>
              <div style={{ width: '32px', height: '32px', border: '2px solid var(--accent)', "border-top-color": 'transparent', "border-radius": '50%', animation: 'spin 0.8s linear infinite' }}/>
              <span style={{ "font-size": '12.5px', color: 'var(--fg-2)' }}>Applying rebase…</span>
            </div>
          </Show>
        </div>

        {/* Footer */}
        <div class="foot">
          <Show when={step() !== 'select-onto' && step() !== 'applying'}>
            <button
              class="btn ghost"
              onClick={() => setStep(step() === 'preview' ? 'plan' : 'select-onto')}
              disabled={loading()}
            >
              Back
            </button>
          </Show>
          <div class="spacer"/>
          <button class="btn ghost" onClick={props.onClose} disabled={loading()}>
            Cancel
          </button>
          <Show when={step() === 'select-onto'}>
            <button
              class="btn primary"
              disabled={loading() || !ontoRef()}
              onClick={handlePrepare}
            >
              {loading() ? '…' : 'Next'}
            </button>
          </Show>
          <Show when={step() === 'plan'}>
            <button class="btn primary" disabled={loading() || !plan()} onClick={handlePreview}>
              {loading() ? '…' : 'Preview →'}
            </button>
          </Show>
          <Show when={step() === 'preview'}>
            <button
              class="btn"
              style={{ background: 'var(--br-3)', color: 'white', border: 'none' }}
              disabled={loading()}
              onClick={handleApply}
            >
              {loading() ? '…' : 'Apply Rebase'}
            </button>
          </Show>
        </div>
      </div>
    </div>
  );
}
