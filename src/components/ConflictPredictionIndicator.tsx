// Status bar warning when the current branch would conflict with its upstream or a target
// branch (in-memory merge in the backend, cached by commit pair), with a popover listing the
// files and Merge / Rebase / Ignore actions.
import { createEffect, createResource, createSignal, For, on, onCleanup, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { appSettings, openModal } from '../stores/appStore';
import { getActiveRepo, repoVersion } from '../stores/repoStore';
import { effectiveSettings } from '../stores/repoSettings';
import { exclusive, openConflictsIfNeeded } from '../gitActions';
import { confirm } from './ConfirmDialog';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import {
  conflictDetail, indicatorLabel, loadIgnored, pairKey, saveIgnored, shouldRetry, summarize, withIgnored,
  type ConflictPrediction,
} from '../utils/conflictPrediction';
import type { RebaseResult } from '../types';

/** A result still computing in the background is asked for again after this delay. */
const RETRY_MS = 4000;

export function ConflictPredictionIndicator(): JSX.Element {
  const [ignored, setIgnored] = createSignal(loadIgnored());
  const [open, setOpen] = createSignal(false);
  const [retry, setRetry] = createSignal(0);
  let anchor: HTMLButtonElement | undefined;

  const [predictions] = createResource(
    () => {
      const r = getActiveRepo();
      const s = appSettings();
      if (!r || !s.conflict_prediction || !r.branch || (r.conflicted_count ?? 0) > 0) return undefined;
      return { id: r.id, branch: r.branch, v: repoVersion(), targets: effectiveSettings(r.id).conflict_targets, retry: retry() };
    },
    ({ id, targets }) => invoke<ConflictPrediction[]>('cmd_predict_branch_conflicts', { repoId: id, targets })
      .catch(() => [] as ConflictPrediction[]),
  );

  const summary = () => summarize(predictions.latest ?? [], ignored());

  // A new repository state starts a new series of (bounded) retries.
  createEffect(on(() => [getActiveRepo()?.id, repoVersion()], () => { if (retry() !== 0) setRetry(0); }, { defer: true }));
  createEffect(() => {
    if (!shouldRetry(summary(), retry())) return;
    const t = setTimeout(() => setRetry(n => n + 1), RETRY_MS);
    onCleanup(() => clearTimeout(t));
  });

  createEffect(() => {
    if (!open()) return;
    const close = (e: Event) => {
      const target = e.target as Node | null;
      if (target && (anchor?.contains(target) || document.querySelector('.cp-popover')?.contains(target))) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); anchor?.focus(); } };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey, true);
    });
  });
  createEffect(() => { if (!summary().conflicting.length) setOpen(false); });

  function ignore(p: ConflictPrediction) {
    const next = withIgnored(ignored(), pairKey(p));
    setIgnored(next);
    saveIgnored(next);
  }

  function merge(p: ConflictPrediction) {
    setOpen(false);
    openModal('merge', { fromBranch: p.target });
  }

  async function rebase(p: ConflictPrediction) {
    const r = getActiveRepo();
    if (!r) return;
    setOpen(false);
    const n = p.conflicts.length;
    const ok = await confirm({
      title: 'Rebase branch',
      message: `Rebase ${r.branch} onto ${p.target}? Commits of ${r.branch} will be rewritten. Conflicts are expected in ${n} file${n === 1 ? '' : 's'}.`,
      confirmLabel: 'Rebase',
    });
    if (!ok) return;
    await exclusive(r.id, 'rebase', async () => {
      try {
        const res = await invoke<RebaseResult>('cmd_rebase', { repoId: r.id, ontoBranch: p.target });
        if (res.success) showToast(`Rebased ${r.branch} onto ${p.target}`, 'success');
        else {
          showToast('Rebase stopped on conflicts', 'warn', `${res.conflicts.length} conflicted file${res.conflicts.length === 1 ? '' : 's'} — resolve them to continue.`);
          openModal('conflicts');
        }
      } catch (e) {
        if (!(await openConflictsIfNeeded(r.id))) toastError(e, 'Rebase failed');
      }
    });
  }

  const popoverStyle = () => {
    const rect = anchor?.getBoundingClientRect();
    const left = Math.max(8, Math.min((rect?.left ?? 8), window.innerWidth - 440));
    return `left:${left}px;bottom:${window.innerHeight - (rect?.top ?? window.innerHeight - 30) + 6}px`;
  };

  return (
    <Show when={summary().conflicting.length > 0}>
      <span class="sb-sep">·</span>
      <button
        ref={anchor}
        class="sb-mono sb-predict"
        aria-haspopup="dialog"
        aria-expanded={open()}
        title="Merging would conflict: see the files"
        onClick={() => setOpen(v => !v)}
      >
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">
          <path d="M8 2 15 14H1z" /><path d="M8 6.5v3.5M8 12v.01" stroke-linecap="round" />
        </svg>
        {indicatorLabel(summary())}
      </button>
      <Show when={open()}>
        <div class="cp-popover" role="dialog" aria-label="Predicted conflicts" style={popoverStyle()}>
          <For each={summary().conflicting}>
            {(p) => (
              <section class="cp-target">
                <header class="cp-target-head">
                  <span>
                    {p.role === 'upstream' ? 'Upstream ' : ''}<strong>{p.target}</strong>
                    {` · ${p.conflicts.length} file${p.conflicts.length === 1 ? '' : 's'}`}
                  </span>
                </header>
                <ul class="cp-files">
                  <For each={p.conflicts.slice(0, 50)}>
                    {(c) => (
                      <li title={c.path}>
                        <span class="cp-path">{c.path}</span>
                        <Show when={conflictDetail(c)}><span class="cp-detail">{conflictDetail(c)}</span></Show>
                      </li>
                    )}
                  </For>
                  <Show when={p.conflicts.length > 50}><li class="cp-detail">and {p.conflicts.length - 50} more</li></Show>
                </ul>
                <div class="cp-actions">
                  <button class="btn-secondary cp-btn" onClick={() => merge(p)} title={`Merge ${p.target} into ${getActiveRepo()?.branch ?? 'the current branch'} now and resolve`}>Merge…</button>
                  <button class="btn-secondary cp-btn" onClick={() => void rebase(p)} title={`Rebase ${getActiveRepo()?.branch ?? 'the current branch'} onto ${p.target}`}>Rebase…</button>
                  <button class="btn-secondary cp-btn" onClick={() => ignore(p)} title="Hide this warning until either branch gets a new commit">Ignore</button>
                </div>
              </section>
            )}
          </For>
          <p class="cp-note">Computed locally by merging in memory; nothing was changed. Rebase conflicts are estimated from the branch tips.</p>
        </div>
      </Show>
    </Show>
  );
}
