// Automated bisect: runs a command on each commit and marks it from the exit code.
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { exclusive } from '../gitActions';
import { showToast } from '../components/Toast';
import { toastError } from '../utils/errorHandler';
import { applyBisectStatus, type BisectStatusDTO } from '../components/BisectBanner';
import { describeRunStep, type BisectRunStepDTO } from '../utils/repoTools';

export interface BisectRunState {
  repoId: string;
  command: string;
  running: boolean;
  /** "abc1234 good (exit 0)" per tested commit, oldest first. */
  log: string[];
  lastOutput: string;
}

const [bisectRun, setBisectRun] = createSignal<BisectRunState | null>(null);
export { bisectRun };

interface RunResult { status: BisectStatusDTO; steps: number; stopped: string | null; last_output: string }

let listening: Promise<unknown> | null = null;

function listenSteps() {
  listening ??= listen<{ repo_id: string; step: BisectRunStepDTO & { status: BisectStatusDTO } }>('bisect-run-step', (e) => {
    const run = bisectRun();
    if (!run || run.repoId !== e.payload.repo_id) return;
    setBisectRun({ ...run, log: [...run.log, describeRunStep(e.payload.step)], lastOutput: e.payload.step.output });
    applyBisectStatus(e.payload.step.status);
  }).catch(() => null);
  return listening;
}

/** "" → null (no limit); a positive whole number of seconds; anything else → undefined (invalid). */
export function parseTimeoutSecs(input: string): number | null | undefined {
  const v = input.trim();
  if (!v) return null;
  if (!/^\d+$/.test(v)) return undefined;
  const n = Number(v);
  return n > 0 && n <= 86400 ? n : undefined;
}

/** Runs `command` on the bisect in progress of `repoId` until it finds the first bad commit. */
export async function runBisectCommand(repoId: string, command: string, timeoutSecs: number | null = null): Promise<void> {
  await listenSteps();
  // Marked running only once the repository lock is ours: a refused run must not leave
  // "Cancel run" pointing at another operation.
  await exclusive(repoId, 'bisect run', async () => {
    setBisectRun({ repoId, command, running: true, log: [], lastOutput: '' });
    try {
      const r = await invoke<RunResult>('cmd_bisect_run', { repoId, command, timeoutSecs });
      setBisectRun(s => (s ? { ...s, running: false, lastOutput: r.last_output } : s));
      if (r.stopped) {
        showToast(r.stopped === 'Cancelled' ? 'Bisect run cancelled' : 'Bisect run stopped', 'warn',
          r.stopped === 'Cancelled' ? 'The bisect is still in progress: mark commits by hand or run again.' : r.stopped);
      } else if (!r.status.is_complete) {
        applyBisectStatus(r.status);
      }
    } catch (e) {
      setBisectRun(s => (s ? { ...s, running: false } : s));
      toastError(e, 'Bisect run failed');
    }
  });
}

export async function cancelBisectRun(): Promise<void> {
  const run = bisectRun();
  if (!run?.running) return;
  try {
    await invoke('cmd_cancel_operation', { repoId: run.repoId });
  } catch (e) {
    toastError(e, 'Could not cancel');
  }
}

export function dismissBisectRun(): void {
  setBisectRun(null);
}
