// Launchpad: my pull requests and issues across connected accounts, with CI and review state,
// filters, pin and snooze (kept locally) and refresh.
import { createEffect, createMemo, on, createResource, createSignal, For, onMount, Show, untrack } from 'solid-js';
import { ModalFrame } from '../modals/ModalFrame';
import { activeModal, closeModal, openModal } from '../../stores/appStore';
import { openRepo, openRepos } from '../../stores/repoStore';
import { loadWorkspaces, requestSummary, summaryOf, workspaces } from '../../stores/repoLibrary';
import { openExternal } from '../../utils/external';
import { toastError } from '../../utils/errorHandler';
import { displayPath } from '../../actions/pickers';
import {
  PROVIDER_LABEL, REVIEW_DECISION_LABEL, launchKey, launchpadView, repoKey, statusLabel,
  type AccountItem, type LaunchGroup,
} from '../../utils/hosting';
import { launchState as state, loadLaunchpad, localRepos, setLaunchItems, updateLaunchState as update } from '../../hosting/launchpad';
import { SNOOZE_PRESETS, snoozeUntil, wipLabel, wipRepos, type SnoozePreset } from '../../utils/launchpadExtras';
import { openPullRequest } from '../../hosting/pullRequests';
import type { PrViewOpenProps } from './PullRequestView';
import type { IssuesViewProps } from '../../hosting/issues';
import { Chips, ErrorNotice, StateNotice, StatusDot } from './shared';
import { exactDate, formatDate, formatUntil } from '../../utils/dateFormat';
import { Icon } from '../../icons';

const GROUPS: { id: LaunchGroup; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'review', label: 'Review requested' },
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
  // Shows snoozed items too, so a cleared filter really shows everything the tab holds.
  const clearFilters = () => { setQuery(''); setGroup('all'); setOnlyMine(false); setShowSnoozed(true); };
  const onlyErrors = () => (data()?.errors.length ?? 0) > 0 && (data()?.items.length ?? 0) === 0;
  const count = (k: 'pr' | 'issue') => (data()?.items ?? []).filter(i => i.kind === k).length;
  // A count only once something was listed: with no account, a failed load or a load in progress the count is
  // unknown, not zero. With one item listed, a zero for the other kind is real.
  const showCounts = () => (data()?.items.length ?? 0) > 0;
  // A muted figure as in the sidebar; the parentheses stay for screen readers, so the name still reads "Issues (1)".
  const segCount = (n: number) => <><span class="sr-only"> (</span><span class="hx-seg-count">{n}</span><span class="sr-only">)</span></>;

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
  const nothingAnywhere = () => kind() !== 'wip' && !data.loading && !!data() && !data()!.items.length && !data()!.errors.length && !wipPaths().length;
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

  const unreadableText = () => (wipUnavailable() > 0
    ? `${wipUnavailable()} ${wipUnavailable() === 1 ? 'repository' : 'repositories'} could not be read (folder moved or deleted).`
    : '');
  // Set once the user clicks or keys in the kind segment: the filter field then no longer takes focus when it appears.
  let segmentTouched = false;

  /** Opens the item in Gitsu when its repository is open (or in a workspace), else in the browser. */
  async function openItem(i: AccountItem) {
    const local = locals()?.get(repoKey(i.provider, i.host, i.repo));
    if (!local) { void openExternal(i.url); return; }
    let repoId = local.repoId;
    if (!repoId) {
      try { repoId = (await openRepo(local.path)).id; } catch (e) { toastError(e, 'Could not open the repository'); return; }
    }
    if (i.kind === 'pr') { const view: PrViewOpenProps = { repoId, remote: local.remote, number: i.number, title: i.title }; openPullRequest(view); }
    else openModal('issues', { repoId, remote: local.remote, number: i.number } satisfies IssuesViewProps);
  }

  return (
    <ModalFrame title="Launchpad" subtitle="Pull requests and issues across your connected accounts" width="1000px" onClose={closeModal}
      footer={<button class="btn-secondary" onClick={closeModal}>Done</button>}>
      <span class="sr-only" role="status">{kind() === 'wip' ? (wipPending() && !wip().length ? 'Checking your repositories…' : unreadableText()) : data.loading ? 'Loading…' : ''}</span>
      <div class="hx-launchpad">
        {/* Nothing anywhere (no account, no repository to check): the segment and refresh would act on nothing above
            the notice, which carries its own actions. */}
        <Show when={!nothingAnywhere()}>
        <div class="hx-filters">
          <div class="hx-segment" role="group" aria-label="Kind" onClick={() => { segmentTouched = true; }} onKeyDown={() => { segmentTouched = true; }}>
            <button classList={{ active: kind() === 'pr' }} aria-pressed={kind() === 'pr'} onClick={() => setKind('pr')}>Pull requests<Show when={showCounts()}>{segCount(count('pr'))}</Show></button>
            <button classList={{ active: kind() === 'issue' }} aria-pressed={kind() === 'issue'} onClick={() => setKind('issue')}>Issues<Show when={showCounts()}>{segCount(count('issue'))}</Show></button>
            <button classList={{ active: kind() === 'wip' }} aria-pressed={kind() === 'wip'} onClick={() => setKind('wip')} title="Repositories with uncommitted changes or unpushed commits">Work in progress<Show when={!wipPending()}>{segCount(wip().length)}</Show></button>
          </div>
          {/* The filters show once there is something to filter: with no account or only errors they had nothing to act on. */}
          <Show when={kind() !== 'wip' && (data()?.items.length ?? 0) > 0}>
          <label class="hx-select-label hx-launch-group">
            <span>Show</span>
            <select class="form-input" value={group()} onChange={e => setGroup(e.currentTarget.value as LaunchGroup)}>
              <For each={GROUPS}>{(g) => <option value={g.id} disabled={kind() === 'issue' && g.id === 'review'}>{g.label}</option>}</For>
            </select>
          </label>
          {/* The filter appears once data loads, after the dialog focused the segment: it takes focus then, unless the
              user has meanwhile used the segment (autofocus only works on elements present when the dialog opens). */}
          <input class="form-input" ref={(el) => queueMicrotask(() => { if (document.activeElement?.closest('.hx-segment') && !segmentTouched) el.focus(); })} placeholder="Filter by repository, title, author, label…" value={query()} onInput={e => setQuery(e.currentTarget.value)} aria-label="Filter" />
          {/* Toggles in the 28px row: two checkboxes read as a form inside the filter bar. */}
          <button class="pr-header-nav" aria-pressed={onlyMine()} data-tip="Repositories open in a tab or part of a workspace" onClick={() => setOnlyMine(v => !v)}>My repositories</button>
          <button class="pr-header-nav" aria-pressed={showSnoozed()} onClick={() => setShowSnoozed(v => !v)}>Snoozed</button>
          </Show>
          <button class="pr-icon-btn" title="Refresh" aria-label="Refresh" disabled={kind() === 'wip' ? wipPending() : data.loading} onClick={() => (kind() === 'wip' ? refreshWip() : refetch())}>{Icon.refresh(14)}</button>
        </div>
        </Show>
        <Show when={kind() === 'wip'}>
          <div class="hx-launch-list">
            <Show when={wipPaths().length > 0} fallback={
              <StateNotice title="No repositories to check" text="Work in progress lists the repositories open in a tab or part of a workspace that have uncommitted changes or unpushed commits." />
            }>
              <For each={wip()} fallback={wipPending()
                ? <div class="hx-loading hx-pr-loading"><span class="spinner" aria-hidden="true" /> Checking your repositories…</div>
                : <StateNotice title="Nothing in progress" text="Every repository open in a tab or part of a workspace has a clean working tree and nothing to push on its current branch." />}>
                {(r) => (
                  <div class="hx-launch-row">
                    {/* No lead glyph: the same branch icon on every row said nothing; the body takes the full width. */}
                    <button class="hx-launch-main hx-launch-main-bare" onClick={() => void openWip(r.path)} data-tip={`Open ${displayPath(r.path)}`}>
                      <span class="hx-launch-body">
                        <span class="hx-launch-title">{r.name}</span>
                        <span class="hx-dim"><span class="mono">{r.branch || '(detached)'}</span> · {wipLabel(r)}</span>
                      </span>
                    </button>
                  </div>
                )}
              </For>
            </Show>
            <Show when={wipUnavailable() > 0}>
              {/* Announced by the view's persistent status above: a status inserted with its text is often not read. */}
              <p class="hx-hint">{unreadableText()}</p>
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
        {/* No legend: each status dot has its own shape and names its state in a tooltip and to screen readers. */}
        <Show when={!data.loading || data()} fallback={<div class="hx-loading hx-pr-loading"><span class="spinner" aria-hidden="true" /> Loading…</div>}>
          <Show when={!onlyErrors()}>
          <Show when={(data()?.items.length ?? 0) > 0} fallback={
            <StateNotice icon={Icon.pullRequest(16)} title="Nothing to show yet" text="Launchpad lists the pull requests and issues of your connected accounts. Connect GitHub, GitLab or Bitbucket, or refresh if you just did.">
              <button class="btn-primary" onClick={() => openModal('settings', 'accounts')}>Connect account…</button>
              {/* The filter band (and its refresh) is hidden when there is nothing anywhere: refresh lives here then. */}
              <Show when={nothingAnywhere()}><button class="btn-secondary" onClick={() => refetch()}>Refresh</button></Show>
            </StateNotice>
          }>
            <div class="hx-launch-list">
              <For each={view()} fallback={
                <StateNotice
                  title={count(kind() === 'issue' ? 'issue' : 'pr') === 0 ? `No ${kind() === 'issue' ? 'issues' : 'pull requests'}` : 'No items match these filters'}
                  text={count(kind() === 'issue' ? 'issue' : 'pr') === 0 ? 'Nothing was found on your connected accounts.' : 'Change or clear the filters, or show snoozed items.'}
                >
                  <Show when={count(kind() === 'issue' ? 'issue' : 'pr') > 0}>
                    <button class="btn-secondary" onClick={clearFilters}>Clear filters</button>
                  </Show>
                </StateNotice>
              }>
                {(i) => (
                  <div class="hx-launch-row" classList={{ pinned: isPinned(i), snoozed: snoozedUntil(i) > Date.now() / 1000 }}>
                    <button class="hx-launch-main" onClick={() => void openItem(i)} title={locals()?.has(repoKey(i.provider, i.host, i.repo)) ? 'Open in Gitsu' : 'Open on the web'}>
                      {/* The lead is the pull request's state, as in the PR panel and the stack list. It has its own column, so
                          the meta line starts under the title, not under the glyph. The hollow ring already says draft. */}
                      <span class="hx-launch-lead">
                        <Show when={i.kind === 'pr'} fallback={<span class="hx-issue-dot open" aria-hidden="true" />}>
                          <span class={`pr-state-dot pr-state-${i.draft ? 'draft' : 'open'}`} role="img" title={i.draft ? 'Draft' : 'Open'} aria-label={i.draft ? 'Draft' : 'Open'} />
                        </Show>
                      </span>
                      <span class="hx-launch-body">
                        <span class="hx-launch-title">
                          {/* After the title: in front of it the glyph pushed pinned titles off the column the others start on. */}
                          <span>{i.title}</span>
                          <Show when={isPinned(i)}><span class="hx-launch-pin" role="img" aria-label="Pinned">{Icon.pin(12)}</span></Show>
                        </span>
                        {/* The review decision, then the checks with their own label: flush together, the checks dot read as
                            the bullet of the decision. */}
                        {/* The snooze is time, so it is text next to the other time, not a chip in the grammar of the relation
                            chips; no seconds, the exact time stays in the tooltip. */}
                        <span class="hx-dim hx-launch-meta">{i.repo} #{i.number} · {i.author} · <span title={exactDate(i.updated_at)}>updated {formatDate(i.updated_at)}</span>
                          <Show when={snoozedUntil(i) > Date.now() / 1000}> · <span title={exactDate(snoozedUntil(i))}>snoozed until {formatUntil(snoozedUntil(i))}</span></Show>
                          <Show when={i.review}> · <span class={`hx-review hx-review-${i.review}`}>{REVIEW_DECISION_LABEL[i.review!] ?? i.review}</span></Show>
                          <Show when={i.kind === 'pr' && i.checks && i.checks !== 'Unknown'}>
                            <span class="hx-launch-checks"><span aria-hidden="true"><StatusDot state={i.checks} /></span>{statusLabel(i.checks)}</span>
                          </Show>
                        </span>
                        {/* "Review requested" beside "Review required" said the same thing twice. */}
                        <Chips items={i.groups.filter(g => !(g === 'review' && i.review === 'review_required')).map(g => GROUPS.find(x => x.id === g)?.label ?? g)} />
                        <Show when={i.labels.length}><Chips items={i.labels} kind="label" /></Show>
                      </span>
                    </button>
                    <div class="hx-launch-actions">
                      <button class="hx-launch-btn" aria-pressed={isPinned(i)} onClick={() => togglePin(i)}>{isPinned(i) ? 'Unpin' : 'Pin'}</button>
                      <Show when={snoozedUntil(i) > Date.now() / 1000} fallback={
                        <select
                          class="form-input hx-snooze"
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
                      <button class="hx-launch-btn" onClick={() => openExternal(i.url)} title="Open on the web" aria-label={`Open ${i.title} on the web`}>{Icon.external(12)}</button>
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
