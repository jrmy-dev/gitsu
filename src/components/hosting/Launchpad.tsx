// Launchpad: my pull requests and issues across connected accounts, with CI and review state,
// filters, pin and snooze (kept locally) and refresh.
import { createMemo, createResource, createSignal, For, onMount, Show } from 'solid-js';
import { ModalFrame } from '../modals/ModalFrame';
import { closeModal, openModal } from '../../stores/appStore';
import { openRepo, openRepos } from '../../stores/repoStore';
import { loadWorkspaces, workspaces } from '../../stores/repoLibrary';
import { openExternal } from '../../utils/external';
import { toastError } from '../../utils/errorHandler';
import {
  PROVIDER_LABEL, REVIEW_DECISION_LABEL, launchKey, launchpadView, repoKey,
  type AccountItem, type LaunchGroup, type LaunchState,
} from '../../utils/hosting';
import { loadLaunchState, loadLaunchpad, localRepos, saveLaunchState } from '../../hosting/launchpad';
import { openPullRequest } from '../../hosting/pullRequests';
import type { IssuesViewProps } from '../../hosting/issues';
import { Chips, ErrorNotice, StateNotice, StatusDot } from './shared';
import { exactDate, formatDate } from '../../utils/dateFormat';

const GROUPS: { id: LaunchGroup; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'review', label: 'Needs my review' },
  { id: 'assigned', label: 'Assigned to me' },
  { id: 'authored', label: 'Opened by me' },
];

const DAY = 86400;

export function Launchpad() {
  const [kind, setKind] = createSignal<'pr' | 'issue'>('pr');
  const [group, setGroup] = createSignal<LaunchGroup>('all');
  const [query, setQuery] = createSignal('');
  const [onlyMine, setOnlyMine] = createSignal(false);
  const [showSnoozed, setShowSnoozed] = createSignal(false);
  const [state, setState] = createSignal<LaunchState>(loadLaunchState());
  // Workspaces are only loaded by the management view: "My repositories" needs them too.
  onMount(() => { void loadWorkspaces().catch(() => {}); });
  const update = (fn: (s: LaunchState) => LaunchState) => { const next = fn(state()); setState(next); saveLaunchState(next); };

  const [data, { refetch }] = createResource(() => loadLaunchpad().catch(e => ({ items: [] as AccountItem[], errors: [{ account: { provider: 'github' as const, host: null }, message: String(e) }] })));
  const workspacePaths = () => workspaces().flatMap(w => w.repos.map(r => r.path));
  const [locals] = createResource(() => ({ n: openRepos().length, w: workspacePaths().join('|') }), () => localRepos(workspacePaths()));

  const view = createMemo(() => launchpadView(data()?.items ?? [], state(), {
    kind: kind(),
    group: group(),
    query: query(),
    repos: onlyMine() ? new Set(locals()?.keys() ?? []) : null,
    showSnoozed: showSnoozed(),
    now: Date.now() / 1000,
  }));
  const count = (k: 'pr' | 'issue') => (data()?.items ?? []).filter(i => i.kind === k).length;

  const isPinned = (i: AccountItem) => state().pinned.includes(launchKey(i));
  const snoozedUntil = (i: AccountItem) => state().snoozed[launchKey(i)] ?? 0;
  const togglePin = (i: AccountItem) => update(s => ({ ...s, pinned: isPinned(i) ? s.pinned.filter(k => k !== launchKey(i)) : [...s.pinned, launchKey(i)] }));
  const snooze = (i: AccountItem, days: number) => update(s => {
    const snoozed = { ...s.snoozed };
    if (days <= 0) delete snoozed[launchKey(i)];
    else snoozed[launchKey(i)] = Date.now() / 1000 + days * DAY;
    return { ...s, snoozed };
  });

  /** Opens the item in Gitsu when its repository is open (or in a workspace), else in the browser. */
  async function openItem(i: AccountItem) {
    const local = locals()?.get(repoKey(i.provider, i.host, i.repo));
    if (!local) { void openExternal(i.url); return; }
    let repoId = local.repoId;
    if (!repoId) {
      try { repoId = (await openRepo(local.path)).id; } catch (e) { toastError(e, 'Could not open the repository'); return; }
    }
    if (i.kind === 'pr') openPullRequest({ repoId, remote: local.remote, number: i.number });
    else openModal('issues', { repoId, remote: local.remote, number: i.number } satisfies IssuesViewProps);
  }

  return (
    <ModalFrame title="Launchpad" subtitle="Pull requests and issues across your connected accounts" width="1000px" onClose={closeModal}
      footer={<button class="btn-secondary" onClick={closeModal}>Close</button>}>
      <div class="hx-launchpad">
        <div class="hx-filters">
          <div class="hx-segment" role="group" aria-label="Kind">
            <button classList={{ active: kind() === 'pr' }} aria-pressed={kind() === 'pr'} onClick={() => setKind('pr')}>Pull requests ({count('pr')})</button>
            <button classList={{ active: kind() === 'issue' }} aria-pressed={kind() === 'issue'} onClick={() => setKind('issue')}>Issues ({count('issue')})</button>
          </div>
          <select class="form-input" value={group()} onChange={e => setGroup(e.currentTarget.value as LaunchGroup)} aria-label="Show">
            <For each={GROUPS}>{(g) => <option value={g.id} disabled={kind() === 'issue' && g.id === 'review'}>{g.label}</option>}</For>
          </select>
          <input class="form-input" placeholder="Filter by repository, title, author, label…" value={query()} onInput={e => setQuery(e.currentTarget.value)} aria-label="Filter" />
          <label class="hx-check" title="Repositories open in a tab or part of a workspace"><input type="checkbox" checked={onlyMine()} onChange={e => setOnlyMine(e.currentTarget.checked)} /> My repositories</label>
          <label class="hx-check"><input type="checkbox" checked={showSnoozed()} onChange={e => setShowSnoozed(e.currentTarget.checked)} /> Snoozed</label>
          <button class="pr-icon-btn" title="Refresh" aria-label="Refresh" disabled={data.loading} onClick={() => refetch()}>↻</button>
        </div>
        <For each={data()?.errors ?? []}>
          {(e) => (
            <ErrorNotice
              heading={`${PROVIDER_LABEL[e.account.provider]}${e.account.host ? ` (${e.account.host})` : ''} could not be loaded`}
              message={e.message}
              onRetry={() => refetch()}
              onReconnect={() => openModal('settings', 'accounts')}
            />
          )}
        </For>
        <Show when={kind() === 'pr'}>
          <div class="hx-legend" aria-label="Status legend">
            <span><StatusDot state="Success" /> Checks passed</span>
            <span><StatusDot state="Failure" /> Checks failed</span>
            <span><StatusDot state="Pending" /> Running</span>
            <span><StatusDot state="Unknown" /> No checks</span>
          </div>
        </Show>
        <Show when={!data.loading || data()} fallback={<div class="hx-empty"><span class="spinner" /> Loading…</div>}>
          <Show when={(data()?.items.length ?? 0) > 0 || (data()?.errors.length ?? 0) > 0} fallback={
            <StateNotice title="Nothing to show yet" text="Launchpad lists the pull requests and issues of your connected accounts. Connect GitHub, GitLab or Bitbucket, or refresh if you just did.">
              <button class="btn-primary" onClick={() => openModal('settings', 'accounts')}>Connect an account…</button>
              <button class="btn-secondary" onClick={() => refetch()}>Refresh</button>
            </StateNotice>
          }>
            <div class="hx-launch-list">
              <For each={view()} fallback={<p class="hx-empty">Nothing matches these filters.</p>}>
                {(i) => (
                  <div class="hx-launch-row" classList={{ pinned: isPinned(i), snoozed: snoozedUntil(i) > Date.now() / 1000 }}>
                    <button class="hx-launch-main" onClick={() => void openItem(i)} title={locals()?.has(repoKey(i.provider, i.host, i.repo)) ? 'Open in Gitsu' : 'Open in the browser'}>
                      <Show when={i.kind === 'pr'}><StatusDot state={i.checks ?? 'Unknown'} /></Show>
                      <span class="hx-launch-title">{i.title}<Show when={i.draft}> <span class="hx-chip">Draft</span></Show></span>
                      <span class="hx-dim">{i.repo} #{i.number} · {i.author} · <span title={exactDate(i.updated_at)}>{formatDate(i.updated_at)}</span></span>
                      <Show when={i.review}><span class={`hx-review hx-review-${i.review}`}>{REVIEW_DECISION_LABEL[i.review!] ?? i.review}</span></Show>
                      <Chips items={i.groups.map(g => GROUPS.find(x => x.id === g)?.label ?? g)} />
                      <Show when={i.labels.length}><Chips items={i.labels} kind="label" /></Show>
                    </button>
                    <div class="hx-launch-actions">
                      <button class="hx-link" onClick={() => togglePin(i)}>{isPinned(i) ? 'Unpin' : 'Pin'}</button>
                      <Show when={snoozedUntil(i) > Date.now() / 1000} fallback={
                        <>
                          <button class="hx-link" onClick={() => snooze(i, 1)} title="Hide until tomorrow">Snooze 1d</button>
                          <button class="hx-link" onClick={() => snooze(i, 7)} title="Hide for a week">1w</button>
                        </>
                      }>
                        <button class="hx-link" onClick={() => snooze(i, 0)}>Unsnooze</button>
                      </Show>
                      <button class="hx-link" onClick={() => openExternal(i.url)} title="Open in the browser">↗</button>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </div>
    </ModalFrame>
  );
}
