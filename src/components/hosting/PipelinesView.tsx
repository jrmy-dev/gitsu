// CI runs of a hosted repository (GitHub Actions workflow runs, GitLab pipelines): filtered
// list, run with its jobs and steps, job log, cancel / re-run / retry, new run, and a bell
// that reports the end of a run even after the view is closed.
import { createEffect, createResource, createSignal, createUniqueId, For, on, onCleanup, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from '../modals/ModalFrame';
import { closeModal, openModal } from '../../stores/appStore';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { openExternal } from '../../utils/external';
import { PROVIDER_LABEL, repoTarget } from '../../utils/hosting';
import { exactDate, formatDate } from '../../utils/dateFormat';
import { Icon } from '../../icons';
import {
  STATUS_LABEL, formatDuration, groupByStage, isFinished, isWatched, toggleWatch,
  type PipelineJob, type PipelineRun, type PipelineStatus, type PipelinesViewProps, type Workflow,
} from '../../hosting/pipelines';
import type { BranchInfo } from '../../types';
import { ErrorNotice, StateNotice } from './shared';

/** Refresh period of a run that is still going (its row, jobs and open log). */
const LIVE_MS = 10_000;

const STATUSES: (PipelineStatus | '')[] = ['', 'running', 'queued', 'failure', 'success', 'cancelled', 'manual'];

function StatusDot(props: { status: PipelineStatus }) {
  return <span class={`pl-dot pl-${props.status}`} role="img" title={STATUS_LABEL[props.status]} aria-label={STATUS_LABEL[props.status]} />;
}

const nowSecs = () => Math.floor(Date.now() / 1000);

/** New run form: a branch or tag, and the workflow on GitHub. */
function TriggerForm(props: { target: ReturnType<typeof repoTarget>; repoId: string; onDone: (started: boolean) => void }) {
  const github = () => props.target.provider === 'github';
  const [branches] = createResource(() => props.repoId, (repoId) => invoke<BranchInfo[]>('cmd_list_branches', { repoId }).catch(() => [] as BranchInfo[]));
  const [workflows] = createResource(() => (github() ? props.target : undefined), (target) => invoke<Workflow[]>('cmd_pipeline_workflows', { target }).catch(() => [] as Workflow[]));
  const [gitRef, setGitRef] = createSignal('');
  const [workflow, setWorkflow] = createSignal<number | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  // Branch names as the remote knows them: local ones, and remote ones without their remote.
  const refs = () => [...new Set((branches() ?? []).filter(b => !b.name.endsWith('/HEAD')).map(b => (b.is_local ? b.name : b.name.replace(/^[^/]+\//, ''))))];
  createEffect(on(branches, (list) => { if (list && !gitRef()) setGitRef(list.find(b => b.is_head)?.name ?? ''); }));
  createEffect(on(workflows, (list) => { if (list?.length && workflow() === null) setWorkflow(list[0].id); }));
  const why = () => (!gitRef().trim() ? 'Pick a branch' : github() && workflow() === null ? 'Pick a workflow' : null);

  async function start() {
    if (why() || busy()) return;
    setBusy(true);
    setError(null);
    try {
      await invoke('cmd_trigger_pipeline', { target: props.target, gitRef: gitRef().trim(), workflow: github() ? workflow() : null });
      showToast(`Started a run on ${gitRef().trim()}`, 'success', github() ? 'It shows up in the list within a few seconds.' : undefined);
      props.onDone(true);
    } catch (e) {
      setError(errorMessage(e, 'Could not start the run'));
    } finally {
      setBusy(false);
    }
  }

  const id = createUniqueId();
  return (
    <div class="hx-box">
      <h4 class="hx-h">Run a pipeline</h4>
      <Show when={github()}>
        <label class="form-label" for={`${id}-workflow`}>Workflow</label>
        <select id={`${id}-workflow`} class="form-input" value={workflow() ?? ''} onChange={e => setWorkflow(Number(e.currentTarget.value) || null)}>
          <For each={workflows() ?? []} fallback={<option value="">{workflows.loading ? 'Loading…' : 'No active workflow'}</option>}>
            {(w) => <option value={w.id}>{w.name} ({w.path})</option>}
          </For>
        </select>
        <p class="hx-hint">The workflow needs a <code>workflow_dispatch</code> trigger. Inputs are not supported: their defaults apply.</p>
      </Show>
      <label class="form-label" for={`${id}-ref`}>Branch or tag</label>
      <input id={`${id}-ref`} class="form-input mono" list="pl-refs" value={gitRef()} onInput={e => setGitRef(e.currentTarget.value)}
        aria-describedby={!busy() && why() ? `${id}-why` : undefined} />
      <datalist id="pl-refs"><For each={refs()}>{(r) => <option value={r} />}</For></datalist>
      <Show when={error()}><div class="repo-picker-error" role="alert"><span>{error()}</span></div></Show>
      <div class="pr-create-actions">
        <Show when={!busy() && why()}><span class="modal-why" id={`${id}-why`}>{why()}</span></Show>
        <button class="btn-secondary" disabled={busy()} onClick={() => props.onDone(false)}>Cancel</button>
        <button class="btn-primary" disabled={busy() || !!why()} aria-describedby={!busy() && why() ? `${id}-why` : undefined} onClick={start}>{busy() ? 'Starting…' : 'Run'}</button>
      </div>
    </div>
  );
}

const LOG_WAIT = 'GitHub makes the log available when the job ends; its steps are listed above.';

function JobLog(props: { target: ReturnType<typeof repoTarget>; job: PipelineJob; onRetried: () => void }) {
  // GitHub serves a job's log only once the job has ended.
  const waitsForEnd = () => props.target.provider === 'github' && !isFinished(props.job.status);
  // Keyed on the id alone: a refreshed job object for the same job keeps the log.
  const [log, { refetch }] = createResource(
    () => (waitsForEnd() ? undefined : props.job.id),
    async (job): Promise<{ text: string; error: string | null }> => {
      try { return { text: await invoke<string>('cmd_pipeline_job_log', { target: props.target, job }), error: null }; }
      catch (e) { return { text: '', error: errorMessage(e, 'Could not load the log') }; }
    },
  );
  let pre: HTMLPreElement | undefined;
  // A running job's log grows at the end: follow it.
  createEffect(on(log, () => { if (pre && !isFinished(props.job.status)) pre.scrollTop = pre.scrollHeight; }));
  const timer = setInterval(() => { if (!isFinished(props.job.status) && !waitsForEnd()) void refetch(); }, LIVE_MS);
  onCleanup(() => clearInterval(timer));

  async function retry() {
    try {
      await invoke('cmd_pipeline_retry_job', { target: props.target, job: props.job.id });
      showToast(`Retrying ${props.job.name}`, 'success');
      props.onRetried();
    } catch (e) {
      toastError(e, 'Could not retry the job');
    }
  }

  return (
    <div class="pl-log-box">
      <div class="hx-row pl-log-head">
        <b class="pl-log-title">{props.job.name}</b>
        <button class="btn-secondary" onClick={() => void refetch()} disabled={log.loading || waitsForEnd()}>Refresh</button>
        <button class="btn-secondary" disabled={!log()?.text} onClick={() => void navigator.clipboard.writeText(log()?.text ?? '').then(() => showToast('Log copied', 'success'))}>Copy</button>
        <Show when={isFinished(props.job.status) && props.job.status !== 'success'}>
          <button class="btn-secondary" onClick={retry}>Retry job</button>
        </Show>
        <button class="btn-secondary" onClick={() => openExternal(props.job.url)}>Open on the web</button>
      </div>
      {/* The wait is announced by the view's persistent status (LOG_WAIT); a failure is an alert. */}
      <Show when={!waitsForEnd()} fallback={<p class="hx-hint">{LOG_WAIT}</p>}>
      <Show when={!log()?.error} fallback={<p class="hx-hint hx-warn" role="alert">{log()?.error}</p>}>
        <pre class="pl-log" ref={pre} tabIndex={0} aria-label={`Log of ${props.job.name}`}>{log.loading && !log() ? 'Loading…' : log()?.text || 'The log is empty.'}</pre>
      </Show>
      </Show>
    </div>
  );
}

export function PipelinesView(props: PipelinesViewProps) {
  const target = () => repoTarget(props.remote);
  const [branch, setBranch] = createSignal(props.branch ?? '');
  const [branchFilter, setBranchFilter] = createSignal(props.branch ?? '');
  const [status, setStatus] = createSignal<PipelineStatus | ''>('');
  let debounce: ReturnType<typeof setTimeout> | undefined;
  createEffect(on(branch, (b) => { clearTimeout(debounce); debounce = setTimeout(() => setBranchFilter(b.trim()), 350); }, { defer: true }));

  const [selected, setSelected] = createSignal<number | null>(null);
  const [jobId, setJobId] = createSignal<number | null>(null);
  const [triggering, setTriggering] = createSignal(false);

  const [list, { refetch: refetchList }] = createResource(
    () => ({ target: target(), filter: { branch: branchFilter() || null, status: status() || null } }),
    async (args): Promise<{ runs: PipelineRun[]; error: string | null }> => {
      try { return { runs: await invoke<PipelineRun[]>('cmd_list_pipelines', args), error: null }; }
      catch (e) { return { runs: [], error: errorMessage(e, 'Could not load the pipelines') }; }
    },
  );
  createEffect(on(list, (l) => { if (selected() === null && l?.runs.length) setSelected(l.runs[0].id); }));

  const [run, { refetch: refetchRun }] = createResource(
    () => (selected() !== null ? { target: target(), id: selected()! } : undefined),
    async (args): Promise<{ run: PipelineRun | null; error: string | null }> => {
      try { return { run: await invoke<PipelineRun>('cmd_pipeline_run', args), error: null }; }
      catch (e) { return { run: null, error: errorMessage(e, 'Could not load the run') }; }
    },
  );
  const [jobs, { refetch: refetchJobs }] = createResource(
    () => (selected() !== null ? { target: target(), id: selected()! } : undefined),
    async (args): Promise<{ jobs: PipelineJob[]; error: string | null }> => {
      try { return { jobs: await invoke<PipelineJob[]>('cmd_pipeline_jobs', args), error: null }; }
      catch (e) { return { jobs: [], error: errorMessage(e, 'Could not load the jobs') }; }
    },
  );
  const current = () => run()?.run ?? null;
  const job = () => jobs()?.jobs.find(j => j.id === jobId()) ?? null;

  // Live refresh while something is still running; nothing is polled once every run has ended.
  const timer = setInterval(() => {
    const r = current();
    if (r && !isFinished(r.status)) { void refetchRun(); void refetchJobs(); }
    if (list()?.runs.some(x => !isFinished(x.status))) void refetchList();
  }, LIVE_MS);
  onCleanup(() => { clearInterval(timer); clearTimeout(debounce); });

  function refreshAll() {
    void refetchList();
    if (selected() !== null) { void refetchRun(); void refetchJobs(); }
  }

  async function act(action: 'cancel' | 'rerun' | 'rerun_failed') {
    const r = current();
    if (!r) return;
    try {
      // GitLab's retry only re-runs failed or cancelled jobs: a passed pipeline runs again as a new one.
      if (action === 'rerun' && props.remote.provider === 'gitlab' && r.status !== 'failure' && r.status !== 'cancelled') {
        await invoke('cmd_trigger_pipeline', { target: target(), gitRef: r.branch, workflow: null });
      } else {
        await invoke('cmd_pipeline_action', { target: target(), id: r.id, action });
      }
      showToast(action === 'cancel' ? 'Cancelling the run' : 'Re-running', 'success', action === 'rerun_failed' ? 'Failed jobs only' : undefined);
      setTimeout(refreshAll, 1500);
    } catch (e) {
      toastError(e, action === 'cancel' ? 'Could not cancel' : 'Could not re-run');
    }
  }

  const runLabel = (r: PipelineRun) => `${r.name || 'Pipeline'} #${r.number || r.id}`;

  return (
    <ModalFrame title="Pipelines" subtitle={`${props.remote.owner}/${props.remote.name} · ${PROVIDER_LABEL[props.remote.provider]}`} width="1180px" onClose={closeModal}
      footer={<button class="btn-secondary" onClick={closeModal}>Close</button>}>
      {/* One persistent live region: a role="status" inserted together with its text is often not announced. */}
      <span class="sr-only" role="status">{list.loading || (selected() !== null && !triggering() && !current() && !run()?.error) ? 'Loading…'
        : job() && target().provider === 'github' && !isFinished(job()!.status) ? LOG_WAIT : ''}</span>
      <div class="hx-issues pl-view">
        <div class="hx-issue-list">
          <div class="hx-filters hx-filters-stacked">
            <input class="form-input mono" placeholder="Branch (all when empty)" value={branch()} onInput={e => setBranch(e.currentTarget.value)} aria-label="Branch" />
            <div class="hx-row">
              <label class="hx-select-label">
                <span>Status</span>
                <select class="form-input" value={status()} onChange={e => setStatus(e.currentTarget.value as PipelineStatus | '')} aria-label="Status">
                  <For each={STATUSES}>{(s) => <option value={s}>{s ? STATUS_LABEL[s] : 'Any'}</option>}</For>
                </select>
              </label>
              <button class="pr-icon-btn" title="Refresh" aria-label="Refresh" onClick={refreshAll} disabled={list.loading}>{Icon.refresh(14)}</button>
            </div>
          </div>
          <button class="btn-primary hx-new-issue-btn" onClick={() => setTriggering(true)}>Run pipeline…</button>
          <Show when={!list.loading || list()} fallback={<div class="hx-loading"><span class="spinner" aria-hidden="true" /> Loading…</div>}>
            <Show when={!list()?.error} fallback={<ErrorNotice message={list()?.error ?? ''} onRetry={() => refetchList()} onReconnect={() => openModal('settings', 'accounts')} />}>
              <For each={list()?.runs ?? []} fallback={<StateNotice title="No runs" text={branchFilter() || status() ? 'No run matches these filters.' : 'This repository has no CI runs yet.'} />}>
                {(r) => (
                  <button class="hx-issue-row" classList={{ active: selected() === r.id && !triggering() }} onClick={() => { setSelected(r.id); setJobId(null); setTriggering(false); }}>
                    <StatusDot status={r.status} />
                    <span class="hx-issue-title">{r.title || runLabel(r)}</span>
                    <span class="hx-dim">
                      {runLabel(r)}{r.branch ? ` · ${r.branch}` : ''} · <span title={exactDate(r.created_at)}>{formatDate(r.created_at)}</span>
                    </span>
                  </button>
                )}
              </For>
            </Show>
          </Show>
        </div>
        <div class="hx-issue-detail">
          <Show when={triggering()}>
            <TriggerForm target={target()} repoId={props.repoId} onDone={(started) => { setTriggering(false); if (started) setTimeout(refreshAll, 3000); }} />
          </Show>
          <Show when={!triggering()}>
            <Show when={selected() !== null} fallback={<StateNotice title="No run selected" text="Pick a run from the list to see its jobs and logs." />}>
              <Show when={current()} fallback={<Show when={run()?.error} fallback={<div class="hx-loading"><span class="spinner" aria-hidden="true" /> Loading…</div>}>
                <ErrorNotice message={run()?.error ?? ''} onRetry={() => refetchRun()} onReconnect={() => openModal('settings', 'accounts')} />
              </Show>}>
                {(r) => (
                  <div class="hx-view">
                    <h3 class="hx-issue-heading">{r().title || runLabel(r())} <span class="hx-dim">{runLabel(r())}</span></h3>
                    <div class="hx-meta">
                      <span class={`hx-state pl-state pl-${r().status}`}>{STATUS_LABEL[r().status]}</span>
                      <Show when={r().branch}><span class="hx-chip mono">{r().branch}</span></Show>
                      <span class="mono hx-dim" title={r().sha}>{r().sha.slice(0, 8)}</span>
                      <Show when={r().event}><span class="hx-dim">{r().event.replace(/_/g, ' ')}</span></Show>
                      <Show when={r().actor}><span>by <b>{r().actor}</b></span></Show>
                      <span class="hx-dim" title={exactDate(r().created_at)}>{formatDate(r().created_at)}</span>
                      <Show when={formatDuration(r().created_at, isFinished(r().status) ? r().updated_at : nowSecs())}>
                        {(d) => <span class="hx-dim">{d()}</span>}
                      </Show>
                    </div>
                    <div class="hx-row">
                      <Show when={!isFinished(r().status)}>
                        <button class="btn-secondary" onClick={() => void act('cancel')}>Cancel run</button>
                        <button class="btn-secondary pl-watch" aria-pressed={isWatched(target(), r().id)} onClick={() => toggleWatch(target(), r())}
                          title="Get a notification when this run ends, even with this window closed">
                          <Show when={isWatched(target(), r().id)} fallback="Notify me when done">{Icon.check(12)} Notifying when done</Show>
                        </button>
                      </Show>
                      <Show when={isFinished(r().status)}>
                        <Show when={props.remote.provider !== 'gitlab' || r().branch || r().status === 'failure' || r().status === 'cancelled'}>
                          <button class="btn-secondary" onClick={() => void act('rerun')}>Re-run</button>
                        </Show>
                        <Show when={r().status === 'failure' && props.remote.provider === 'github'}>
                          <button class="btn-secondary" onClick={() => void act('rerun_failed')}>Re-run failed jobs</button>
                        </Show>
                      </Show>
                      <button class="btn-secondary" onClick={() => openExternal(r().url)}>Open on the web</button>
                    </div>
                    <h4 class="hx-h">Jobs</h4>
                    <Show when={!jobs()?.error} fallback={<p class="hx-hint hx-warn" role="alert">{jobs()?.error}</p>}>
                      <For each={groupByStage(jobs()?.jobs ?? [])} fallback={<p class="hx-empty">{jobs.loading ? 'Loading…' : 'No jobs.'}</p>}>
                        {(g) => (
                          <div class="pl-stage">
                            <Show when={g.stage}><div class="pl-stage-name">{g.stage}</div></Show>
                            <For each={g.jobs}>
                              {(j) => (
                                <div class="pl-job">
                                  <button class="pl-job-row" classList={{ active: jobId() === j.id }} aria-expanded={jobId() === j.id} onClick={() => setJobId(jobId() === j.id ? null : j.id)}>
                                    <StatusDot status={j.status} />
                                    <span class="pl-job-name">{j.name}</span>
                                    <Show when={j.allow_failure}><span class="hx-chip">allowed to fail</span></Show>
                                    <span class="hx-dim">{formatDuration(j.started_at, j.finished_at || (isFinished(j.status) ? 0 : nowSecs()))}</span>
                                  </button>
                                  <Show when={jobId() === j.id && j.steps.length}>
                                    <ol class="pl-steps">
                                      <For each={j.steps}>{(s) => <li><StatusDot status={s.status} /> {s.name}</li>}</For>
                                    </ol>
                                  </Show>
                                </div>
                              )}
                            </For>
                          </div>
                        )}
                      </For>
                    </Show>
                    {/* Not keyed: a jobs refresh hands in a new object for the same job, which must not reload the log. */}
                    <Show when={job()}>
                      {(j) => <JobLog target={target()} job={j()} onRetried={() => setTimeout(refreshAll, 1500)} />}
                    </Show>
                  </div>
                )}
              </Show>
            </Show>
          </Show>
        </div>
      </div>
    </ModalFrame>
  );
}
