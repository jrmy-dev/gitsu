import { createEffect, createSignal, on, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { bisect, setBisect, getActiveRepo, activeRepoId, setSelectedCommitSha } from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import { RepoStateBanner } from './RepoStateBanner';
import { withShas } from './ConfirmDialog';
import { Icon } from '../icons';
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

  // Announced as it changes: one region that stays mounted (a region inserted already filled is often not read),
  // mirroring the banner text without its SHA button.
  const status = () => {
    const b = bisect();
    if (b.active) return `About ${stepsLeft()} step${stepsLeft() === 1 ? '' : 's'} left · ${b.remaining} candidate${b.remaining === 1 ? '' : 's'} · testing ${b.current.slice(0, 7)}`;
    if (b.result) return `First bad commit: ${culpritSummary() ?? b.result.slice(0, 7)}`;
    return '';
  };

  return (
    <>
      <RepoStateBanner />
      <span class="sr-only" role="status">{status()}</span>
      <Show when={bisect().active}>
        <div class="bisect-banner" style="animation:gitsu-fadein .25s both">
          <span class="bisect-icon" aria-hidden="true">{Icon.bisect(14)}</span>
          <span class="bisect-title">Bisecting</span>
          <span class="bisect-meta">
            About {stepsLeft()} step{stepsLeft() === 1 ? '' : 's'} left · {bisect().remaining} candidate{bisect().remaining === 1 ? '' : 's'} · testing{' '}
            <button class="bisect-sha-link" title="Show this commit" onClick={() => showCommit(bisect().current)}>
              {bisect().current.slice(0, 7)}
            </button>
          </span>
          {/* Empty until the first mark: a bare track read as a stray rule (the steps left are in the text). */}
          <div class="bisect-progress" classList={{ 'is-empty': progress() === 0 }}>
            <div class="bisect-progress-fill" style={`width:${progress()}%`} />
          </div>
          <Show
            when={runningHere()}
            fallback={
              <>
                {/* Two equal verdicts, neither the primary: a dot carries the meaning, the label stays in ink. */}
                <button class="btn-secondary" disabled={busy()} onClick={() => mark('cmd_bisect_good')}><span class="bisect-dot good" aria-hidden="true" />Good</button>
                <button class="btn-secondary" disabled={busy()} onClick={() => mark('cmd_bisect_bad')}><span class="bisect-dot bad" aria-hidden="true" />Bad</button>
                <button class="btn-secondary bisect-small-btn" disabled={busy()} data-tip="This commit cannot be tested (Skip)" onClick={() => mark('cmd_bisect_skip')}>Skip</button>
                <button class="btn-secondary bisect-small-btn" disabled={busy()} title="Run a test command on each commit automatically" onClick={() => openModal('bisect-run')}>Run…</button>
                <button class="btn-secondary bisect-small-btn bisect-abort" disabled={busy()} onClick={abort}>Abort</button>
              </>
            }
          >
            {(run) => (
              <>
                <span class="bisect-meta">
                  Running <code>{run().command}</code> · {run().log.length} tested
                </span>
                {/* A disclosure, not a tooltip: keyboard and screen reader users reach the log too. */}
                <Show when={run().log.length > 0 || run().lastOutput}>
                  <details class="bisect-log">
                    <summary>Run log</summary>
                    <pre>{[...run().log, run().lastOutput].filter(Boolean).join('\n')}</pre>
                  </details>
                </Show>
                <button class="btn-secondary bisect-small-btn bisect-abort" onClick={() => void cancelBisectRun()}>Cancel run</button>
              </>
            )}
          </Show>
        </div>
      </Show>
      <Show when={!bisect().active && bisect().result}>
        {(culprit) => (
          <div class="bisect-banner bisect-done" style="animation:gitsu-fadein .25s both">
            <span class="bisect-icon" aria-hidden="true">{Icon.bisect(14)}</span>
            <span class="bisect-title">First bad commit</span>
            {/* The SHA in mono, the subject in the UI font, as elsewhere in the app. */}
            <span class="bisect-meta bisect-culprit">{culpritSummary() ? withShas(culpritSummary()!) : <span class="prose-sha">{culprit().slice(0, 7)}</span>}</span>
            <div style="flex:1" />
            <button class="btn-primary" onClick={() => showCommit(culprit())}>Show commit</button>
            <button class="btn-secondary bisect-small-btn" onClick={() => setBisect(b => ({ ...b, result: null }))}>Dismiss</button>
          </div>
        )}
      </Show>
    </>
  );
}
