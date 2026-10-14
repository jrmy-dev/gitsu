import { createEffect, createSignal, on, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { bisect, setBisect, getActiveRepo, activeRepoId, setSelectedCommitSha } from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import { RepoStateBanner } from './RepoStateBanner';
import { exclusive } from '../gitActions';
import { bisectRun, cancelBisectRun } from '../repoTools/bisectRun';

export interface BisectStatusDTO {
  current_sha: string;
  remaining_count: number;
  remaining_steps?: number;
  tested_count?: number;
  is_complete: boolean;
  result_sha?: string | null;
  /** "<short sha> <summary>" of the first bad commit, once found. */
  result_summary?: string | null;
  message?: string;
}

const [stepsLeft, setStepsLeft] = createSignal(0);
const [culpritSummary, setCulpritSummary] = createSignal<string | null>(null);

/** Folds a backend bisect status into the store. `fresh` resets the progress baseline. */
export function applyBisectStatus(s: BisectStatusDTO, fresh = false) {
  if (s.is_complete && !s.result_sha) {
    // Skipped commits can leave several candidates: the backend reports no single culprit.
    setCulpritSummary(null);
    setBisect(b => ({ ...b, active: false, remaining: 0, result: null }));
    showToast('Bisect finished without a single culprit', 'warn', s.message || 'Skipped commits left several candidates for the first bad commit.');
    return;
  }
  if (s.is_complete) {
    const culprit = s.result_sha ?? s.current_sha;
    setCulpritSummary(s.result_summary ?? null);
    setBisect(b => ({ ...b, active: false, current: culprit, remaining: 0, result: culprit }));
    // The backend restores the original branch once the culprit is found.
    showToast('First bad commit found', 'success', s.result_summary ?? culprit.slice(0, 7));
    return;
  }
  setStepsLeft(s.remaining_steps ?? Math.ceil(Math.log2(Math.max(s.remaining_count, 1))));
  setBisect(b => ({
    ...b,
    active: true,
    current: s.current_sha,
    remaining: s.remaining_count,
    // Progress is measured against the range size when the bisect started.
    total: fresh || !b.total ? s.remaining_count + (s.tested_count ?? 0) : b.total,
  }));
}

export function BisectBanner() {
  const [busy, setBusy] = createSignal(false);

  // Restore an in-progress bisect after a reload or when switching repos. The bisect state
  // is global: reset it first so the previous repo's session never shows (or sticks when
  // the status call fails).
  createEffect(on(activeRepoId, async (repoId) => {
    setBisect({ active: false, good: '', bad: '', current: '', total: 0, remaining: 0, result: null });
    setCulpritSummary(null);
    if (!repoId) return;
    try {
      const s = await invoke<BisectStatusDTO | null>('cmd_get_bisect_status', { repoId });
      if (activeRepoId() !== repoId) return;
      if (s && !s.is_complete) applyBisectStatus(s, true);
    } catch { /* no bisect info: stay inactive */ }
  }));

  async function mark(cmd: 'cmd_bisect_good' | 'cmd_bisect_bad' | 'cmd_bisect_skip') {
    const repoId = getActiveRepo()?.id;
    if (!repoId || busy()) return;
    setBusy(true);
    try {
      await exclusive(repoId, 'bisect', async () => {
        try {
          applyBisectStatus(await invoke<BisectStatusDTO>(cmd, { repoId }));
        } catch (e) {
          toastError(e, 'Bisect step failed');
        }
      });
    } finally {
      setBusy(false);
    }
  }

  async function abort() {
    const repoId = getActiveRepo()?.id;
    if (!repoId) return;
    setBusy(true);
    try {
      await exclusive(repoId, 'bisect', async () => {
        try {
          await invoke('cmd_abort_bisect', { repoId });
          setBisect(b => ({ ...b, active: false, result: null }));
          showToast('Bisect aborted', 'info', 'Returned to the original branch');
        } catch (e) {
          toastError(e, 'Could not abort bisect');
        }
      });
    } finally {
      setBusy(false);
    }
  }

  function showCommit(sha: string) {
    setSelectedCommitSha(sha);
    openModal('commit-details', sha);
  }

  const runningHere = () => {
    const run = bisectRun();
    return run?.running && run.repoId === activeRepoId() ? run : null;
  };

  const progress = () => {
    const b = bisect();
    return b.total ? Math.min(100, Math.max(0, (1 - b.remaining / b.total) * 100)) : 0;
  };

  return (
    <>
      <RepoStateBanner />
      <Show when={bisect().active}>
        <div class="bisect-banner" style="animation:gitsu-fadein .25s both">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="var(--accent-2)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M2 3.5h12M4 7.5h8M6.5 11.5h3"/>
          </svg>
          <span class="bisect-title">Bisecting</span>
          <span class="bisect-meta">
            ≈ {stepsLeft()} step{stepsLeft() === 1 ? '' : 's'} left · {bisect().remaining} candidate{bisect().remaining === 1 ? '' : 's'} · testing{' '}
            <button class="bisect-sha-link" title="Show this commit" onClick={() => showCommit(bisect().current)}>
              {bisect().current.slice(0, 7)}
            </button>
          </span>
          <div class="bisect-progress">
            <div class="bisect-progress-fill" style={`width:${progress()}%`} />
          </div>
          <Show
            when={runningHere()}
            fallback={
              <>
                <button class="btn-feat" disabled={busy()} onClick={() => mark('cmd_bisect_good')}>Good</button>
                <button class="btn-bad" disabled={busy()} onClick={() => mark('cmd_bisect_bad')}>Bad</button>
                <button class="btn-secondary bisect-small-btn" disabled={busy()} title="This commit can't be tested" onClick={() => mark('cmd_bisect_skip')}>Skip</button>
                <button class="btn-secondary bisect-small-btn" disabled={busy()} title="Run a test command on each commit automatically" onClick={() => openModal('bisect-run')}>Run…</button>
                <button class="btn-secondary bisect-small-btn bisect-abort" disabled={busy()} onClick={abort}>Abort</button>
              </>
            }
          >
            {(run) => (
              <>
                <span class="bisect-meta" title={[...run().log, run().lastOutput].filter(Boolean).join('\n')}>
                  Running <code>{run().command}</code> · {run().log.length} tested
                </span>
                <button class="btn-secondary bisect-small-btn bisect-abort" onClick={() => void cancelBisectRun()}>Cancel run</button>
              </>
            )}
          </Show>
        </div>
      </Show>
      <Show when={!bisect().active && bisect().result}>
        {(culprit) => (
          <div class="bisect-banner bisect-done" style="animation:gitsu-fadein .25s both">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="var(--removed)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="8" cy="8" r="6"/><path d="M8 5v3.5M8 11v.1"/>
            </svg>
            <span class="bisect-title">First bad commit</span>
            <span class="bisect-meta bisect-culprit">{culpritSummary() ?? culprit().slice(0, 7)}</span>
            <div style="flex:1" />
            <button class="btn-feat" onClick={() => showCommit(culprit())}>Show commit</button>
            <button class="btn-secondary bisect-small-btn" onClick={() => setBisect(b => ({ ...b, result: null }))}>Dismiss</button>
          </div>
        )}
      </Show>
    </>
  );
}
