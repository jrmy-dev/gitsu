// CI runs of the active repository's hosted remote (GitHub Actions, GitLab CI), and the runs
// the user asked to be told about when they end.
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { appSettings, openModal, setPrPanelOpen } from '../stores/appStore';
import { activeRepoId } from '../stores/repoStore';
import { showToast } from '../components/Toast';
import { requestNotificationPermission, sendNotification } from '../utils/notifications';
import type { RepoTarget } from '../utils/hosting';
import type { RemoteRepoRef } from '../utils/shellUtils';
import { connectedRemote } from './issues';

export type PipelineStatus = 'queued' | 'running' | 'manual' | 'success' | 'failure' | 'cancelled' | 'skipped';

export interface PipelineRun {
  id: number;
  number: number;
  name: string;
  title: string;
  branch: string | null;
  sha: string;
  status: PipelineStatus;
  event: string;
  actor: string;
  url: string;
  created_at: number;
  updated_at: number;
}

export interface PipelineJob {
  id: number;
  name: string;
  stage: string | null;
  status: PipelineStatus;
  started_at: number;
  finished_at: number;
  url: string;
  allow_failure: boolean;
  steps: { name: string; status: PipelineStatus }[];
}

export interface Workflow { id: number; name: string; path: string }

export interface PipelinesViewProps {
  repoId: string;
  remote: RemoteRepoRef;
  /** Branch the list starts filtered on. */
  branch?: string;
}

export const STATUS_LABEL: Record<PipelineStatus, string> = {
  queued: 'Queued', running: 'Running', manual: 'Waiting', success: 'Passed', failure: 'Failed', cancelled: 'Cancelled', skipped: 'Skipped',
};

/** A run that will not change any more on its own. */
export function isFinished(status: PipelineStatus): boolean {
  return status === 'success' || status === 'failure' || status === 'cancelled' || status === 'skipped';
}

/** Run time in `1m 05s` form, or '' when the service gave no start. */
export function formatDuration(fromSecs: number, toSecs: number): string {
  if (!fromSecs || toSecs < fromSecs) return '';
  const s = toSecs - fromSecs;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m) return `${m}m ${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
}

/** Jobs grouped by stage in run order (GitLab); GitHub jobs form one unnamed group. */
export function groupByStage(jobs: PipelineJob[]): { stage: string | null; jobs: PipelineJob[] }[] {
  const groups: { stage: string | null; jobs: PipelineJob[] }[] = [];
  for (const j of jobs) {
    const last = groups[groups.length - 1];
    if (last && last.stage === j.stage) last.jobs.push(j);
    else groups.push({ stage: j.stage, jobs: [j] });
  }
  return groups;
}

export async function openPipelines(opts: { branch?: string } = {}): Promise<void> {
  const repoId = activeRepoId();
  if (!repoId) return;
  const remote = await connectedRemote(repoId);
  if (!remote) return;
  if (remote.provider === 'bitbucket') {
    showToast('Pipelines are available for GitHub and GitLab', 'info', 'Bitbucket Pipelines are not supported yet.');
    return;
  }
  setPrPanelOpen(false);
  openModal('pipelines', { repoId, remote, ...opts } satisfies PipelinesViewProps);
}

// ── Watched runs ───────────────────────────────────────────────────────────────

interface Watched { key: string; target: RepoTarget; id: number; label: string }

export const WATCH_INTERVAL_MS = 20_000;

const [watched, setWatched] = createSignal<Watched[]>([]);
let timer: ReturnType<typeof setInterval> | null = null;

const watchKey = (target: RepoTarget, id: number) => `${target.provider}|${target.host ?? ''}|${target.owner}/${target.name}#${id}`;

export function isWatched(target: RepoTarget, id: number): boolean {
  const key = watchKey(target, id);
  return watched().some(w => w.key === key);
}

export function watchedCount(): number {
  return watched().length;
}

/** Starts or stops watching `run`; a watched run is checked until it ends, even with the view closed. */
export function toggleWatch(target: RepoTarget, run: PipelineRun): void {
  const key = watchKey(target, run.id);
  if (watched().some(w => w.key === key)) {
    setWatched(list => list.filter(w => w.key !== key));
  } else {
    const label = `${run.name || 'Pipeline'} #${run.number || run.id}${run.branch ? ` on ${run.branch}` : ''}`;
    setWatched(list => [...list, { key, target, id: run.id, label }]);
    // Asked now, while the user is here, rather than when the run ends.
    if (appSettings().notify_background_ops) void requestNotificationPermission();
  }
  syncTimer();
}

function syncTimer(): void {
  if (watched().length && !timer) timer = setInterval(() => void checkWatched(), WATCH_INTERVAL_MS);
  if (!watched().length && timer) { clearInterval(timer); timer = null; }
}

/** One round of checks: finished runs are reported (toast, and an OS notification when allowed) and dropped. */
export async function checkWatched(): Promise<void> {
  // A slow round must not overlap the next one, or a run that ends is announced twice.
  if (checking) return;
  checking = true;
  try { await checkRound(); } finally { checking = false; }
  syncTimer();
}

let checking = false;

async function checkRound(): Promise<void> {
  for (const w of watched()) {
    let run: PipelineRun;
    try {
      run = await invoke<PipelineRun>('cmd_pipeline_run', { target: w.target, id: w.id });
    } catch {
      continue; // Offline or rate-limited: try again next round.
    }
    // Un-watched while the request was out: say nothing.
    if (!isFinished(run.status) || !watched().some(x => x.key === w.key)) continue;
    setWatched(list => list.filter(x => x.key !== w.key));
    const title = `${w.label}: ${STATUS_LABEL[run.status].toLowerCase()}`;
    showToast(title, run.status === 'success' ? 'success' : run.status === 'failure' ? 'error' : 'info', `${w.target.owner}/${w.target.name}`);
    if (appSettings().notify_background_ops && (await requestNotificationPermission()) === 'granted') {
      await sendNotification(title, `${w.target.owner}/${w.target.name}`).catch(() => {});
    }
  }
}

/** Test hook: forget every watched run. */
export function clearWatched(): void {
  setWatched([]);
  syncTimer();
}
