// Launchpad: my pull requests and issues across connected accounts, with CI and review state,
// filters, pin and snooze (kept locally) and refresh.
import { createEffect, createMemo, on, createResource, createSignal, For, onMount, Show, untrack } from 'solid-js';
import { ModalFrame } from '../modals/ModalFrame';
import { activeModal, closeModal, openModal } from '../../stores/appStore';
import { openRepo, openRepos } from '../../stores/repoStore';
import { loadWorkspaces, requestSummary, summaryOf, workspaces } from '../../stores/repoLibrary';
import { openExternal } from '../../utils/external';
import { toastError } from '../../utils/errorHandler';
import {
  PROVIDER_LABEL, REVIEW_DECISION_LABEL, launchKey, launchpadView, repoKey,
  type AccountItem, type LaunchGroup,
} from '../../utils/hosting';
import { launchState as state, loadLaunchpad, localRepos, setLaunchItems, updateLaunchState as update } from '../../hosting/launchpad';
import { SNOOZE_PRESETS, snoozeUntil, wipLabel, wipRepos, type SnoozePreset } from '../../utils/launchpadExtras';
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

export function Launchpad(props: { tab?: 'wip' }) {
  const [kind, setKind] = createSignal<'pr' | 'issue' | 'wip'>(props.tab ?? 'pr');
  // The palette entry reopens Launchpad on its tab even when it is already open.
  createEffect(on(activeModal, (m) => {
    const tab = m?.name === 'launchpad' ? (m.props as { tab?: 'wip' } | undefined)?.tab : undefined;
    if (tab) setKind(tab);
  }, { defer: true }));
  const [group, setGroup] = createSignal<LaunchGroup>('all');
  const [query, setQuery] = createSignal('');
  const [onlyMine, setOnlyMine] = createSignal(false);
  const [showSnoozed, setShowSnoozed] = createSignal(false);
  // Workspaces are only loaded by the management view: "My repositories" needs them too.
  onMount(() => { void loadWorkspaces().catch(() => {}); });

  const [data, { refetch }] = createResource(() => loadLaunchpad().then(d => { setLaunchItems(d.items); return d; }).catch(e => ({ items: [] as AccountItem[], errors: [{ account: { provider: 'github' as const, host: null }, message: String(e) }] })));
  const workspacePaths = () => workspaces().flatMap(w => w.repos.map(r => r.path));
  const [locals] = createResource(() => ({ n: openRepos().length, w: workspacePaths().join('|') }), () => localRepos(workspacePaths()));

  const view = createMemo(() => launchpadView(data()?.items ?? [], state(), {
    kind: kind() === 'issue' ? 'issue' : 'pr',
    group: group(),
    query: query(),
    repos: onlyMine() ? new Set(locals()?.keys() ?? []) : null,
    showSnoozed: showSnoozed(),
    now: Date.now() / 1000,
  }));
  const onlyErrors = () => (data()?.errors.length ?? 0) > 0 && (data()?.items.length ?? 0) === 0;
  const count = (k: 'pr' | 'issue') => (data()?.items ?? []).filter(i => i.kind === k).length;

  const isPinned = (i: AccountItem) => state().pinned.includes(launchKey(i));
  const snoozedUntil = (i: AccountItem) => state().snoozed[launchKey(i)] ?? 0;
  const togglePin = (i: AccountItem) => update(s => ({ ...s, pinned: isPinned(i) ? s.pinned.filter(k => k !== launchKey(i)) : [...s.pinned, launchKey(i)] }));
  const snooze = (i: AccountItem, preset: SnoozePreset | null) => update(s => {
    const snoozed = { ...s.snoozed };
    if (!preset) delete snoozed[launchKey(i)];
    else snoozed[launchKey(i)] = snoozeUntil(preset, Date.now() / 1000);
    return { ...s, snoozed };
  });

  // Work in progress: open tabs plus the workspaces' repositories, summarised lazily.
  const wipPaths = () => [...openRepos().map(r => r.path), ...workspacePaths()];
  // requestSummary reads the summaries it fills: untracked, or each answer would re-run this effect.
  createEffect(() => {
    if (kind() !== 'wip') return;
    const paths = wipPaths();
    untrack(() => { for (const p of paths) requestSummary(p); });
  });
  const refreshWip = () => { for (const p of wipPaths()) requestSummary(p, true); };
  const wip = createMemo(() => wipRepos(wipPaths(), summaryOf));
  const wipPending = () => wipPaths().some(p => !summaryOf(p));
  const wipUnavailable = () => wipPaths().filter(p => summaryOf(p)?.available === false).length;
  async function openWip(path: string) {
    try { await openRepo(path); closeModal(); } catch (e) { toastError(e, 'Could not open the repository'); }
  }

  /** The issue's repository must exist locally: it is opened (if only in a workspace) to host the worktree. */
  async function startAgent(i: AccountItem) {
    const local = locals()?.get(repoKey(i.provider, i.host, i.repo));
    if (!local) return;
    try {
      const repoId = local.repoId ?? (await openRepo(local.path)).id;
      openModal('agent-from-issue', { repoId, number: i.number, title: i.title });
    } catch (e) { toastError(e, 'Could not open the repository'); }
  }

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
            <button classList={{ active: kind() === 'wip' }} aria-pressed={kind() === 'wip'} onClick={() => setKind('wip')} title="Repositories with uncommitted changes or unpushed commits">Work in progress{wipPending() ? '' : ` (${wip().length})`}</button>
          </div>
          <Show when={kind() !== 'wip'}>
          <select class="form-input" value={group()} onChange={e => setGroup(e.currentTarget.value as LaunchGroup)} aria-label="Show">
            <For each={GROUPS}>{(g) => <option value={g.id} disabled={kind() === 'issue' && g.id === 'review'}>{g.label}</option>}</For>
          </select>
          <input class="form-input" placeholder="Filter by repository, title, author, label…" value={query()} onInput={e => setQuery(e.currentTarget.value)} aria-label="Filter" />
          <label class="hx-check" title="Repositories open in a tab or part of a workspace"><input type="checkbox" checked={onlyMine()} onChange={e => setOnlyMine(e.currentTarget.checked)} /> My repositories</label>
          <label class="hx-check"><input type="checkbox" checked={showSnoozed()} onChange={e => setShowSnoozed(e.currentTarget.checked)} /> Snoozed</label>
          </Show>
          <button class="pr-icon-btn" title="Refresh" aria-label="Refresh" disabled={kind() === 'wip' ? wipPending() : data.loading} onClick={() => (kind() === 'wip' ? refreshWip() : refetch())}>↻</button>
        </div>
        <Show when={kind() === 'wip'}>
          <div class="hx-launch-list">
            <Show when={wipPaths().length > 0} fallback={
              <StateNotice title="No repositories to check" text="Work in progress lists the repositories open in a tab or part of a workspace that have uncommitted changes or unpushed commits." />
            }>
              <For each={wip()} fallback={<p class="hx-empty">{wipPending() ? 'Checking your repositories…' : 'Nothing in progress: every repository is clean and pushed.'}</p>}>
                {(r) => (
                  <div class="hx-launch-row">
                    <button class="hx-launch-main" onClick={() => void openWip(r.path)} title={`Open ${r.path}`}>
                      <span class="hx-launch-title">{r.name}</span>
                      <span class="hx-dim"><span class="mono">{r.branch || '(detached)'}</span> · {wipLabel(r)}</span>
                    </button>
                  </div>
                )}
              </For>
            </Show>
            <Show when={wipUnavailable() > 0}>
              <p class="hx-hint" role="status">{wipUnavailable()} {wipUnavailable() === 1 ? 'repository' : 'repositories'} could not be read (folder moved or deleted).</p>
            </Show>
          </div>
        </Show>
        <Show when={kind() !== 'wip'}>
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
        <Show when={kind() === 'pr' && count('pr') > 0}>
          <div class="hx-legend" aria-label="Status legend">
            <span><StatusDot state="Success" /> Checks passed</span>
            <span><StatusDot state="Failure" /> Checks failed</span>
            <span><StatusDot state="Pending" /> Running</span>
            <span><StatusDot state="Unknown" /> No checks</span>
          </div>
        </Show>
        <Show when={!data.loading || data()} fallback={<div class="hx-empty"><span class="spinner" /> Loading…</div>}>
          <Show when={!onlyErrors()}>
          <Show when={(data()?.items.length ?? 0) > 0} fallback={
            <StateNotice title="Nothing to show yet" text="Launchpad lists the pull requests and issues of your connected accounts. Connect GitHub, GitLab or Bitbucket, or refresh if you just did.">
              <button class="btn-primary" onClick={() => openModal('settings', 'accounts')}>Connect an account…</button>
              <button class="btn-secondary" onClick={() => refetch()}>Refresh</button>
            </StateNotice>
          }>
            <div class="hx-launch-list">
              <For each={view()} fallback={
                <StateNotice
                  title={count(kind() === 'issue' ? 'issue' : 'pr') === 0 ? `No ${kind() === 'issue' ? 'issues' : 'pull requests'}` : 'No items match these filters'}
                  text={count(kind() === 'issue' ? 'issue' : 'pr') === 0 ? 'Nothing was found on your connected accounts.' : 'Change or clear the filters, or show snoozed items.'}
                />
              }>
                {(i) => (
                  <div class="hx-launch-row" classList={{ pinned: isPinned(i), snoozed: snoozedUntil(i) > Date.now() / 1000 }}>
                    <button class="hx-launch-main" onClick={() => void openItem(i)} title={locals()?.has(repoKey(i.provider, i.host, i.repo)) ? 'Open in Gitsu' : 'Open in the browser'}>
                      <span class="hx-launch-title">
                        <Show when={i.kind === 'pr'}><StatusDot state={i.checks ?? 'Unknown'} /></Show>
                        <span>{i.title}<Show when={i.draft}> <span class="hx-chip">Draft</span></Show></span>
                      </span>
                      <span class="hx-dim">{i.repo} #{i.number} · {i.author} · <span title={exactDate(i.updated_at)}>{formatDate(i.updated_at)}</span></span>
                      <Show when={i.review}><span class={`hx-review hx-review-${i.review}`}>{REVIEW_DECISION_LABEL[i.review!] ?? i.review}</span></Show>
                      <Chips items={i.groups.map(g => GROUPS.find(x => x.id === g)?.label ?? g)} />
                      <Show when={i.labels.length}><Chips items={i.labels} kind="label" /></Show>
                    </button>
                    <div class="hx-launch-actions">
                      <button class="hx-launch-btn" aria-pressed={isPinned(i)} onClick={() => togglePin(i)}>{isPinned(i) ? 'Unpin' : 'Pin'}</button>
                      <Show when={snoozedUntil(i) > Date.now() / 1000} fallback={
                        <select
                          class="hx-launch-btn hx-snooze"
                          aria-label={`Snooze ${i.title}`}
                          value=""
                          onChange={(e) => { const v = e.currentTarget.value as SnoozePreset; e.currentTarget.value = ''; if (v) snooze(i, v); }}
                        >
                          <option value="">Snooze…</option>
                          <For each={SNOOZE_PRESETS}>{(p) => <option value={p.id}>{p.label}</option>}</For>
                        </select>
                      }>
                        <button class="hx-launch-btn" onClick={() => snooze(i, null)} title={`Snoozed until ${exactDate(snoozedUntil(i))}`}>Unsnooze</button>
                      </Show>
                      <Show when={i.kind === 'issue'}>
                        <button
                          class="hx-launch-btn"
                          disabled={!locals()?.has(repoKey(i.provider, i.host, i.repo))}
                          title={locals()?.has(repoKey(i.provider, i.host, i.repo)) ? 'Create a worktree on a new branch and start a coding agent' : 'Open or clone this repository in Gitsu first'}
                          onClick={() => void startAgent(i)}
                        >Start agent session</button>
                      </Show>
                      <button class="hx-launch-btn" onClick={() => openExternal(i.url)} title="Open in the browser" aria-label={`Open ${i.title} in the browser`}>↗</button>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </Show>
          </Show>
        </Show>
        </Show>
      </div>
    </ModalFrame>
  );
}
