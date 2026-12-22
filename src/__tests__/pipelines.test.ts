import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
const showToast = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('../components/Toast', () => ({ showToast: (...a: unknown[]) => showToast(...a) }));

import {
  checkWatched, clearWatched, formatDuration, groupByStage, isFinished, isWatched, toggleWatch, watchedCount,
  type PipelineJob, type PipelineRun,
} from '../hosting/pipelines';
import type { RepoTarget } from '../utils/hosting';

const target: RepoTarget = { provider: 'github', host: null, owner: 'o', name: 'r' };
const run = (status: PipelineRun['status']): PipelineRun => ({
  id: 7, number: 42, name: 'CI', title: 'fix', branch: 'main', sha: 'abc', status, event: 'push', actor: 'ann', url: 'u', created_at: 0, updated_at: 0,
});
const job = (name: string, stage: string | null): PipelineJob => ({
  id: name.length, name, stage, status: 'success', started_at: 0, finished_at: 0, url: '', allow_failure: false, steps: [],
});

beforeEach(() => { invoke.mockReset(); showToast.mockReset(); clearWatched(); });
afterEach(() => clearWatched());

describe('pipeline helpers', () => {
  it('formats durations', () => {
    expect(formatDuration(100, 105)).toBe('5s');
    expect(formatDuration(100, 165)).toBe('1m 05s');
    expect(formatDuration(0, 3700)).toBe('');
    expect(formatDuration(1, 3 * 3600 + 120 + 1)).toBe('3h 02m');
  });

  it('groups consecutive jobs by stage', () => {
    const groups = groupByStage([job('build', 'build'), job('lint', 'build'), job('deploy', 'deploy')]);
    expect(groups.map(g => [g.stage, g.jobs.length])).toEqual([['build', 2], ['deploy', 1]]);
    expect(groupByStage([job('a', null), job('bb', null)])).toHaveLength(1);
  });

  it('knows which runs have ended', () => {
    expect(isFinished('success')).toBe(true);
    expect(isFinished('running')).toBe(false);
    expect(isFinished('manual')).toBe(false);
  });
});

describe('watched runs', () => {
  it('toggles a run on and off', () => {
    toggleWatch(target, run('running'));
    expect(isWatched(target, 7)).toBe(true);
    toggleWatch(target, run('running'));
    expect(watchedCount()).toBe(0);
  });

  it('keeps a running run and reports a finished one once', async () => {
    toggleWatch(target, run('running'));
    invoke.mockImplementation(async (cmd: string) => (cmd === 'cmd_pipeline_run' ? run('running') : 'denied'));
    await checkWatched();
    expect(watchedCount()).toBe(1);
    expect(showToast).not.toHaveBeenCalled();

    invoke.mockImplementation(async (cmd: string) => (cmd === 'cmd_pipeline_run' ? run('failure') : 'denied'));
    await checkWatched();
    expect(watchedCount()).toBe(0);
    expect(showToast).toHaveBeenCalledWith('CI #42 on main: failed', 'error', 'o/r');
  });

  it('announces a run once when two rounds overlap', async () => {
    toggleWatch(target, run('running'));
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    invoke.mockImplementation(async (cmd: string) => { if (cmd !== 'cmd_pipeline_run') return 'denied'; await gate; return run('success'); });
    const first = checkWatched();
    const second = checkWatched();
    release();
    await Promise.all([first, second]);
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it('tries again later when the service cannot be reached', async () => {
    toggleWatch(target, run('running'));
    invoke.mockRejectedValue('offline');
    await checkWatched();
    expect(watchedCount()).toBe(1);
  });
});
