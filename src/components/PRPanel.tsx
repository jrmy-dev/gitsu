import { createMemo, createResource, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { setupDialogFocus } from '../utils/a11y';
import { invoke } from '@tauri-apps/api/core';
import { prDraft, setPrDraft, setPrPanelOpen, openModal } from '../stores/appStore';
import type { PR } from '../types';
import { accountArgs } from '../utils/shellUtils';
import { currentLogin, findHostedRemote } from '../stores/hostingStore';
import { filterPrs, type PrScope, type PrStateFilter } from '../utils/hosting';
import type { RemoteRepoRef } from '../utils/shellUtils';
import { errorMessage } from '../utils/errorHandler';
import { openExternal } from '../utils/external';
import { Icon } from '../icons';
import { formatDate } from '../utils/dateFormat';
import { openPullRequest } from '../hosting/pullRequests';
import { openIssues } from '../hosting/issues';
import { openPipelines } from '../hosting/pipelines';
import { PullRequestCreateForm } from './hosting/PullRequestCreateForm';
import { ErrorNotice, StateNotice } from './hosting/shared';
import { promptText } from './ConfirmDialog';
import { showToast } from './Toast';
import {
  MAX_FILTERS, filtersFull, loadSavedFilters, matchingFilter, removeFilter, storeSavedFilters, upsertFilter, type SavedPrFilter,
} from '../utils/savedPrFilters';

interface PRPanelProps { repoId: string | null }

const SCOPES: { id: PrScope; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'mine', label: 'Mine' },
  { id: 'review', label: 'Review requested' },
  { id: 'assigned', label: 'Assigned' },
];

const PROVIDER_LABEL: Record<RemoteRepoRef['provider'], string> = {
  github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket',
};

export type PRLoadResult =
  | { kind: 'ok'; prs: PR[]; remote: RemoteRepoRef }
  | { kind: 'no-remote' }
  | { kind: 'unauth'; remote: RemoteRepoRef }
  | { kind: 'error'; remote: RemoteRepoRef; message: string };

export { findHostedRemote } from '../stores/hostingStore';

export async function loadPullRequests(repoId: string, state: PrStateFilter = 'open'): Promise<PRLoadResult> {
  const remote = await findHostedRemote(repoId);
  if (!remote) return { kind: 'no-remote' };
  const authed = await invoke<boolean>('cmd_is_provider_authenticated', accountArgs(remote)).catch(() => false);
  if (!authed) return { kind: 'unauth', remote };
  try {
    const prs = await invoke<PR[]>('cmd_list_prs', {
      ...accountArgs(remote),
      repoOwner: remote.owner,
      repoName: remote.name,
      state,
    });
    return { kind: 'ok', prs, remote };
  } catch (e) {
    return { kind: 'error', remote, message: errorMessage(e, 'Could not load pull requests') };
  }
}

export { defaultBaseBranch } from '../utils/hosting';


export function PRPanel(props: PRPanelProps) {
  // A branch dropped on another one opens the panel straight on the new pull request form.
  const draft = prDraft();
  setPrDraft(null);
  const [creating, setCreating] = createSignal(!!draft);
  const [stateFilter, setStateFilter] = createSignal<PrStateFilter>('open');
  const [scope, setScope] = createSignal<PrScope>('all');
  const [query, setQuery] = createSignal('');
  const [saved, setSaved] = createSignal<SavedPrFilter[]>(loadSavedFilters());
  const commitSaved = (next: SavedPrFilter[]) => { setSaved(next); storeSavedFilters(next); };
  const currentSaved = createMemo(() => matchingFilter(saved(), { state: stateFilter(), scope: scope(), query: query() }));
  const applyFilter = (name: string) => {
    const f = saved().find(x => x.name === name);
    if (!f) return;
    setStateFilter(f.state);
    setScope(f.scope);
    setQuery(f.query);
  };
  async function saveCurrent() {
    const name = (await promptText({
      title: 'Save filter', message: 'The current state, scope and search text are saved under this name.', label: 'Filter name',
      placeholder: 'Needs my review', confirmLabel: 'Save filter',
      validate: v => (v.trim().length > 60 ? 'Use at most 60 characters' : null),
    }))?.trim();
    if (!name) return;
    if (filtersFull(saved(), name)) { showToast(`At most ${MAX_FILTERS} saved filters`, 'warn', 'Delete one to save another.'); return; }
    commitSaved(upsertFilter(saved(), { name, state: stateFilter(), scope: scope(), query: query() }));
  }
  const [result, { refetch }] = createResource(
    () => (props.repoId ? { repoId: props.repoId, state: stateFilter() } : undefined),
    ({ repoId, state }) => loadPullRequests(repoId, state),
  );
  const [me] = createResource(
    () => { const r = result(); return r && r.kind === 'ok' ? r.remote : undefined; },
    (r) => currentLogin(r),
  );

  const allPrs = () => {
    const r = result();
    return r?.kind === 'ok' ? r.prs : [];
  };
  const prs = () => filterPrs(allPrs(), { scope: scope(), query: query(), me: me() ?? null });
  const remote = () => {
    const r = result();
    return r && r.kind !== 'no-remote' ? r.remote : null;
  };

  const openPr = (number: number) => {
    const r = remote();
    if (r && props.repoId) openPullRequest({ repoId: props.repoId, remote: r, number });
  };

  // Focus moves into the panel and returns to the toolbar button on close.
  let panelEl!: HTMLDivElement;
  onMount(() => onCleanup(setupDialogFocus(panelEl)));

  return (
    <>
      <div class="pr-backdrop" onClick={() => setPrPanelOpen(false)} />
      <div class="pr-slideover" role="dialog" aria-modal="true" aria-label="Pull requests" ref={panelEl}>
        <div class="pr-header">
          <span class="pr-header-icon" aria-hidden="true">{Icon.pullRequest(14)}</span>
          <span class="pr-header-title">
            Pull requests
            <span class="pr-header-repo">{remote() ? `${remote()!.owner}/${remote()!.name}` : ' '}</span>
          </span>
          <Show when={result()?.kind === 'ok' && !creating()}>
            <button class="btn-secondary pr-header-btn" onClick={() => setCreating(true)}>New</button>
          </Show>
          <Show when={result()?.kind === 'ok'}>
            <button class="btn-secondary pr-header-btn" onClick={() => void openIssues()} title="Issues of this repository">Issues</button>
            <Show when={remote()?.provider !== 'bitbucket'}>
              <button class="btn-secondary pr-header-btn" onClick={() => void openPipelines()} title="CI runs of this repository">Pipelines</button>
            </Show>
          </Show>
          <button class="btn-secondary pr-header-btn" onClick={() => { setPrPanelOpen(false); openModal('launchpad'); }} title="Your pull requests and issues across connected accounts">Launchpad</button>
          <button class="pr-icon-btn" title="Refresh" aria-label="Refresh" onClick={() => refetch()} disabled={result.loading}>↻</button>
          <button class="modal-close-btn" aria-label="Close" onClick={() => setPrPanelOpen(false)}>×</button>
        </div>
        <div class="pr-body">
          <Show when={result()?.kind === 'ok' && !creating()}>
            <div class="hx-filters">
              <input class="form-input" placeholder="Search title, branch, author, #number…" value={query()} onInput={e => setQuery(e.currentTarget.value)} aria-label="Search pull requests" />
              <select class="form-input" value={stateFilter()} onChange={e => setStateFilter(e.currentTarget.value as PrStateFilter)} aria-label="State">
                <option value="open">Open</option>
                <option value="merged">Merged</option>
                <option value="closed">Closed</option>
                <option value="all">All</option>
              </select>
              <div class="hx-segment" role="group" aria-label="Show">
                <For each={SCOPES}>
                  {(s) => (
                    <button classList={{ active: scope() === s.id }} aria-pressed={scope() === s.id} disabled={s.id !== 'all' && !me()}
                      title={s.id !== 'all' && !me() ? 'Needs the connected account' : undefined} onClick={() => setScope(s.id)}>{s.label}</button>
                  )}
                </For>
              </div>
            </div>
            <div class="hx-filters pr-saved-filters">
              <select class="form-input" value={currentSaved()?.name ?? ''} aria-label="Saved filters"
                onChange={e => { const v = e.currentTarget.value; if (v) applyFilter(v); }}>
                <option value="">{saved().length ? 'Saved filters…' : 'No saved filters'}</option>
                <For each={saved()}>{(f) => <option value={f.name}>{f.name}</option>}</For>
              </select>
              <button class="btn-secondary pr-header-btn" disabled={!!currentSaved()} title={currentSaved() ? `Already saved as “${currentSaved()!.name}”` : 'Save the current filters under a name'} onClick={() => void saveCurrent()}>Save filter…</button>
              <Show when={currentSaved()}>
                {(f) => <button class="btn-secondary pr-header-btn" onClick={() => commitSaved(removeFilter(saved(), f().name))} title={`Delete the saved filter “${f().name}”`}>Delete filter</button>}
              </Show>
            </div>
          </Show>
          <Show when={creating() && remote()}>
            {(r) => (
              <PullRequestCreateForm
                remote={r()}
                initialHead={draft?.head}
                initialBase={draft?.base}
                onCancel={() => setCreating(false)}
                onCreated={() => { setCreating(false); refetch(); }}
              />
            )}
          </Show>
          <Show when={result.loading}>
            <div class="pr-loading"><div class="spinner" /> Loading pull requests…</div>
          </Show>
          <Show when={!creating()}>
            <For each={prs()}>
              {(pr) => (
                <div
                  class="pr-row"
                  role="button"
                  tabIndex={0}
                  title={`Open #${pr.number}`}
                  onClick={() => openPr(pr.number)}
                  onKeyDown={e => { if (e.key === 'Enter') openPr(pr.number); }}
                >
                  <span class={`pr-state-dot pr-state-${pr.state.toLowerCase()}`} role="img" title={pr.state} aria-label={pr.state} />
                  <div class="pr-row-body">
                    <div class="pr-row-meta">
                      <code class="pr-num">#{pr.number}</code>
                      <span class="pr-title" title={pr.title}>{pr.title}</span>
                    </div>
                    <div class="pr-row-branches">
                      <code>{pr.head_branch}</code>
                      <span>→</span>
                      <code>{pr.base_branch}</code>
                      <span class="pr-row-author">· {pr.author} · {formatDate(pr.updated_at || pr.created_at)}</span>
                    </div>
                  </div>
                  <button class="pr-icon-btn" title="Open in browser" aria-label={`Open #${pr.number} in browser`}
                    onClick={e => { e.stopPropagation(); void openExternal(pr.url); }}
                    onKeyDown={e => e.stopPropagation()}>↗</button>
                </div>
              )}
            </For>
          </Show>
          <Show when={result()?.kind === 'no-remote'}>
            <div class="pr-empty">
              <span class="pr-empty-icon" aria-hidden="true">{Icon.pullRequest(22)}</span>
              <p class="pr-empty-title">No hosted remote</p>
              <p class="pr-empty-text">
                Pull requests come from GitHub, GitLab or Bitbucket. This repository has no remote on those
                services — add one (for example <code>git remote add origin &lt;url&gt;</code> in the terminal), then
                connect your account so Gitsu can list and create pull requests.
              </p>
              <div class="pr-empty-actions">
                <button class="btn-primary" onClick={() => { setPrPanelOpen(false); openModal('settings', 'accounts'); }}>Connect account…</button>
                <button class="btn-secondary" onClick={() => refetch()}>Check again</button>
              </div>
            </div>
          </Show>
          <Show when={result()?.kind === 'unauth'}>
            <StateNotice title={`${PROVIDER_LABEL[remote()?.provider ?? 'github']} is not connected`} text="Connect your account to list and create pull requests for this repository.">
              <button class="btn-primary" onClick={() => { setPrPanelOpen(false); openModal('settings', 'accounts'); }}>Connect account…</button>
              <button class="btn-secondary" onClick={() => refetch()}>Check again</button>
            </StateNotice>
          </Show>
          <Show when={result()?.kind === 'error' && result()}>
            {(r) => <ErrorNotice message={(r() as { message: string }).message} onRetry={() => refetch()} onReconnect={() => { setPrPanelOpen(false); openModal('settings', 'accounts'); }} />}
          </Show>
          <Show when={result()?.kind === 'ok' && prs().length === 0 && !creating()}>
            <p class="staging-empty-hint">{allPrs().length === 0 && stateFilter() === 'open' ? 'No open pull requests.' : 'No pull requests match.'}</p>
          </Show>
        </div>
      </div>
    </>
  );
}
