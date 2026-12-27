import { createMemo, createResource, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { setupDialogFocus } from '../utils/a11y';
import { invoke } from '@tauri-apps/api/core';
import { prDraft, setPrDraft, setPrPanelOpen, openModal } from '../stores/appStore';
import type { PR } from '../types';
import type { RemoteInfo } from '../utils/remotes';
import { accountArgs } from '../utils/shellUtils';
import { currentLogin, findHostedRemote } from '../stores/hostingStore';
import { filterPrs, type PrScope, type PrStateFilter } from '../utils/hosting';
import type { RemoteRepoRef } from '../utils/shellUtils';
import { errorMessage } from '../utils/errorHandler';
import { openExternal } from '../utils/external';
import { Icon } from '../icons';
import { formatDate } from '../utils/dateFormat';
import { openRemoteDialog } from '../utils/refActions';
import { openPullRequest } from '../hosting/pullRequests';
import type { PrViewOpenProps } from './hosting/PullRequestView';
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
  { id: 'review', label: 'Review requested' },
  { id: 'assigned', label: 'Assigned to me' },
  { id: 'mine', label: 'Opened by me' },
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
      placeholder: 'e.g. My reviews', hint: 'Enter a filter name', confirmLabel: 'Save filter', mono: false,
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

  const addRemote = async () => {
    const existing = props.repoId
      ? await invoke<RemoteInfo[]>('cmd_get_remotes', { repoId: props.repoId }).then(list => list.map(r => r.name)).catch(() => [] as string[])
      : [];
    setPrPanelOpen(false);
    openRemoteDialog(existing);
  };
  const clearFilters = () => { setQuery(''); setScope('all'); setStateFilter('open'); };

  const openPr = (pr: PR) => {
    const r = remote();
    if (!r || !props.repoId) return;
    const view: PrViewOpenProps = { repoId: props.repoId, remote: r, number: pr.number, title: pr.title };
    openPullRequest(view);
  };
  // Issues and Pipelines are drawn only when they can open (the list loaded). While the first load runs they keep their
  // place, hidden, so the header does not shift when they appear.
  const navShown = () => !result() || result()!.kind === 'ok';
  const navHidden = () => !result();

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
            <Show when={remote()}>{(r) => <span class="pr-header-repo">{`${r().owner}/${r().name}`}</span>}</Show>
          </span>
          <Show when={result()?.kind === 'ok' && !creating()}>
            <button class="btn-secondary pr-header-btn pr-header-new" onClick={() => setCreating(true)}>{Icon.plus(12)} New</button>
          </Show>
          {/* Creation is the panel's one framed button; the other views are quiet navigation, shown only when they can open. */}
          <Show when={navShown()}>
            <button class="pr-header-nav" style={{ visibility: navHidden() ? 'hidden' : undefined }} onClick={() => void openIssues()} title="Issues of this repository">Issues</button>
            <Show when={remote()?.provider !== 'bitbucket'}>
              <button class="pr-header-nav" style={{ visibility: navHidden() ? 'hidden' : undefined }} onClick={() => void openPipelines()} title="CI runs of this repository">Pipelines</button>
            </Show>
          </Show>
          <button class="pr-header-nav" onClick={() => { setPrPanelOpen(false); openModal('launchpad'); }} title="Your pull requests and issues across connected accounts">Launchpad</button>
          <button class="pr-icon-btn" title="Refresh" aria-label="Refresh" onClick={() => refetch()} disabled={result.loading}>{Icon.refresh(14)}</button>
          <button class="modal-close-btn" aria-label="Close" onClick={() => setPrPanelOpen(false)}>{Icon.cross(14)}</button>
        </div>
        <div class="pr-body">
          <Show when={result()?.kind === 'ok' && !creating()}>
            {/* Two rows, each holding what it acts on: which list (search, state, saved filters), then this filter
                (scope, save, delete). The saved-filter select only exists once there is something to pick. */}
            <div class="hx-filters pr-filters">
              <div class="pr-filter-row">
                <input class="form-input" placeholder="Search title, branch, author, #number…" value={query()} onInput={e => setQuery(e.currentTarget.value)} aria-label="Search pull requests" />
                <select class="form-input" value={stateFilter()} onChange={e => setStateFilter(e.currentTarget.value as PrStateFilter)} aria-label="State">
                  <option value="open">Open</option>
                  <option value="merged">Merged</option>
                  <option value="closed">Closed</option>
                  <option value="all">All</option>
                </select>
                <Show when={saved().length > 0}>
                  <select class="form-input pr-saved-select" value={currentSaved()?.name ?? ''} aria-label="Saved filters"
                    onChange={e => { const v = e.currentTarget.value; if (v) applyFilter(v); }}>
                    <option value="">Saved filters…</option>
                    <For each={saved()}>{(f) => <option value={f.name}>{f.name}</option>}</For>
                  </select>
                </Show>
              </div>
              <div class="pr-filter-row">
                <div class="hx-segment" role="group" aria-label="Show">
                  <For each={SCOPES}>
                    {(s) => (
                      <button classList={{ active: scope() === s.id }} aria-pressed={scope() === s.id} disabled={s.id !== 'all' && !me()}
                        title={s.id !== 'all' && !me() ? 'Needs the connected account' : undefined} onClick={() => setScope(s.id)}>{s.label}</button>
                    )}
                  </For>
                </div>
                <span class="pr-saved-filters">
                  {/* Offered only over a list, and only for filters not already saved (then Delete takes its place). */}
                  <Show when={allPrs().length > 0 && !currentSaved()}>
                  <button class="pr-header-nav" title="Save the current filters under a name" onClick={() => void saveCurrent()}>Save filter…</button>
                  </Show>
                  {/* A word, not the bare cross: the cross is the panel's close glyph 30px away. */}
                  <Show when={currentSaved()}>
                    {(f) => <button class="pr-header-nav" aria-label="Delete filter" onClick={() => commitSaved(removeFilter(saved(), f().name))} title={`Delete the saved filter “${f().name}”`}>Delete</button>}
                  </Show>
                </span>
              </div>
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
            <div class="hx-loading pr-list-loading" role="status"><span class="spinner" aria-hidden="true" /> Loading pull requests…</div>
          </Show>
          <Show when={!creating()}>
            <For each={prs()}>
              {(pr) => {
                // The full title as a tooltip only when the row cuts it: on a title shown whole it repeated the row.
                let titleEl: HTMLSpanElement | undefined;
                const tipIfCut = () => {
                  if (!titleEl) return;
                  if (titleEl.scrollWidth > titleEl.clientWidth) titleEl.setAttribute('data-tip', pr.title);
                  else titleEl.removeAttribute('data-tip');
                };
                return (
                // A real button for the row and its web link as a sibling: a button nested in a role="button" div
                // was an interactive control inside another.
                <div class="pr-row">
                  <button class="pr-row-main" onPointerEnter={tipIfCut} onFocusIn={tipIfCut} onClick={() => openPr(pr)}>
                    <span class={`pr-state-dot pr-state-${pr.state.toLowerCase()}`} role="img" title={pr.state} aria-label={pr.state} />
                    <span class="pr-row-body">
                      <span class="pr-row-meta">
                        <code class="pr-num">#{pr.number}</code>
                        <span class="pr-title" ref={titleEl}>{pr.title}</span>
                      </span>
                      <span class="pr-row-branches">
                        <code>{pr.head_branch}</code>
                        <span class="pr-row-into" role="img" aria-label="into">{Icon.chev(10, 'right')}</span>
                        <code>{pr.base_branch}</code>
                        <span class="pr-row-author">· {pr.author} · {pr.updated_at ? `updated ${formatDate(pr.updated_at)}` : `opened ${formatDate(pr.created_at)}`}</span>
                      </span>
                    </span>
                  </button>
                  <button class="pr-icon-btn" title="Open on the web" aria-label={`Open #${pr.number} on the web`}
                    onClick={() => void openExternal(pr.url)}>{Icon.external(12)}</button>
                </div>
                );
              }}
            </For>
          </Show>
          <Show when={result()?.kind === 'no-remote'}>
            <StateNotice icon={Icon.pullRequest(16)} title="No hosted remote"
              text="Pull requests come from GitHub, GitLab, Bitbucket or a server added in Settings › Accounts. This repository has no remote there yet: add one, then connect your account.">
              <button class="btn-primary" onClick={() => void addRemote()}>Add remote…</button>
              <button class="btn-secondary" onClick={() => { setPrPanelOpen(false); openModal('settings', 'accounts'); }}>Connect account…</button>
              <button class="btn-secondary" onClick={() => refetch()}>Check again</button>
            </StateNotice>
          </Show>
          <Show when={result()?.kind === 'unauth'}>
            <StateNotice icon={Icon.pullRequest(16)} title={`${PROVIDER_LABEL[remote()?.provider ?? 'github']} is not connected`} text="Connect your account to list and create pull requests for this repository.">
              <button class="btn-primary" onClick={() => { setPrPanelOpen(false); openModal('settings', 'accounts'); }}>Connect account…</button>
              <button class="btn-secondary" onClick={() => refetch()}>Check again</button>
            </StateNotice>
          </Show>
          <Show when={result()?.kind === 'error' && result()}>
            {(r) => <ErrorNotice message={(r() as { message: string }).message} onRetry={() => refetch()} onReconnect={() => { setPrPanelOpen(false); openModal('settings', 'accounts'); }} />}
          </Show>
          <Show when={result()?.kind === 'ok' && prs().length === 0 && !creating()}>
            <Show when={allPrs().length === 0 && stateFilter() === 'open'}
              fallback={<StateNotice title="No pull requests match"><button class="btn-secondary" onClick={clearFilters}>Clear filters</button></StateNotice>}>
              {/* The header's New is the create action: a second one here said the same thing twice. */}
              <StateNotice title="No open pull requests" text="Create one with New." />
            </Show>
          </Show>
        </div>
      </div>
    </>
  );
}
