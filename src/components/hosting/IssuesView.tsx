// Issues of a hosted repository: filtered list, issue with its comments, comment, close /
// reopen, new issue, and a branch (or worktree) made from an issue.
import { createEffect, createResource, createSignal, createUniqueId, For, on, onCleanup, onMount, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from '../modals/ModalFrame';
import { appSettings, closeModal, openModal } from '../../stores/appStore';
import { openRepos } from '../../stores/repoStore';
import { currentLogin } from '../../stores/hostingStore';
import { runRepoAction } from '../../gitActions';
import { openWorktreeTab } from '../../repoTools/worktrees';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { quietFocus } from '../../utils/a11y';
import { openExternal } from '../../utils/external';
import { suggestWorktreePath } from '../../utils/repoTools';
import {
  PROVIDER_LABEL, appendIssues, defaultBaseBranch, issueScopeSupported, parseLabels, repoTarget,
  type Issue, type IssueDetail, type IssuePage, type IssueScope, type RepoMetadata, type UserRef,
} from '../../utils/hosting';
import type { IssuesViewProps } from '../../hosting/issues';
import { exactDate, formatDate } from '../../utils/dateFormat';
import { Icon } from '../../icons';
import type { BranchInfo } from '../../types';
import { Chips, CommentItem, ErrorNotice, MarkdownBody, ReplyBox, StateNotice } from './shared';
import { MultiPick } from './PullRequestCreateForm';

const SCOPES: { id: IssueScope; label: string; short: string }[] = [
  { id: 'all', label: 'All', short: 'All' },
  { id: 'assigned', label: 'Assigned to me', short: 'Assigned' },
  { id: 'created', label: 'Created by me', short: 'Created' },
  { id: 'mentioned', label: 'Mentioning me', short: 'Mentioning' },
];

/** Branch (or worktree) for an issue: `<number>-<slug>` from a base branch. */
function IssueBranchForm(props: { repoId: string; issue: Issue; onDone: () => void }) {
  const repo = () => openRepos().find(r => r.id === props.repoId);
  const [name, setName] = createSignal('');
  const [base, setBase] = createSignal('');
  const [worktree, setWorktree] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  void invoke<string>('cmd_issue_branch_name', { number: props.issue.number, title: props.issue.title }).then(setName).catch(() => setName(`${props.issue.number}`));
  const [branches] = createResource(() => props.repoId, (repoId) => invoke<BranchInfo[]>('cmd_list_branches', { repoId }).catch(() => [] as BranchInfo[]));
  createEffect(on(branches, (list) => {
    if (list && !base()) setBase(defaultBaseBranch(list, appSettings().default_branch));
  }));
  const choices = () => (branches() ?? []).filter(b => !b.name.endsWith('/HEAD')).map(b => b.name);
  const path = () => (worktree() && repo() ? suggestWorktreePath(repo()!.path, name()) : null);
  const id = createUniqueId();
  const why = () => (busy() ? null : !name().trim() ? 'Enter a branch name' : !base().trim() ? 'Choose a base branch' : null);
  // The trigger unmounts on click: focus moves into the form instead of falling to <body>. The heading is not a
  // control, so it takes focus without a ring.
  let headingEl: HTMLHeadingElement | undefined;
  onMount(() => { if (headingEl) { headingEl.focus(); quietFocus(headingEl); } });

  async function create() {
    if (!name().trim() || !base().trim() || busy()) return;
    setBusy(true);
    try {
      const ok = await runRepoAction(
        props.repoId,
        () => invoke('cmd_create_issue_branch', { repoId: props.repoId, name: name().trim(), base: base().trim(), worktree: path() }),
        worktree() ? `Opened ${name().trim()} in a new worktree` : `Created and checked out ${name().trim()}`,
        'Could not create the branch',
      );
      if (ok) {
        const p = path();
        if (p) await openWorktreeTab(p);
        props.onDone();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="hx-box hx-branch-form">
      <h4 class="hx-h" tabIndex={-1} ref={headingEl}>Create a branch for this issue</h4>
      <label class="form-label" for={`${id}-name`}>Branch name</label>
      <input id={`${id}-name`} class="form-input mono" value={name()} onInput={e => setName(e.currentTarget.value)} aria-describedby={why() ? `${id}-why` : undefined} />
      <label class="form-label" for={`${id}-base`}>From</label>
      <select id={`${id}-base`} class="form-input mono" value={base()} onChange={e => setBase(e.currentTarget.value)}>
        <Show when={base() && !choices().includes(base())}><option value={base()}>{base()}</option></Show>
        <For each={choices()}>{(b) => <option value={b}>{b}</option>}</For>
      </select>
      <label class="hx-check"><input type="checkbox" checked={worktree()} onChange={e => setWorktree(e.currentTarget.checked)} /> Open it in a new worktree</label>
      <Show when={path()}>{(p) => <p class="hx-hint mono">{p()}</p>}</Show>
      <div class="pr-create-actions">
        {/* The reason in view, not in a tooltip a disabled button never shows to the keyboard. */}
        <Show when={why()}><span class="modal-why" id={`${id}-why`}>{why()}</span></Show>
        <button class="btn-secondary" disabled={busy()} onClick={props.onDone}>Cancel</button>
        <button class="btn-primary" disabled={busy() || !name().trim() || !base().trim()} aria-describedby={why() ? `${id}-why` : undefined} onClick={create}>{busy() ? 'Creating…' : worktree() ? 'Create worktree' : 'Create and check out'}</button>
      </div>
    </div>
  );
}

const NEW_ISSUE_WHY = 'new-issue-why';

/** What the modal footer needs to carry the form's actions. */
interface NewIssueActions { why: () => string | null; busy: () => boolean; submit: () => void }

function NewIssueForm(props: { target: ReturnType<typeof repoTarget>; provider: IssuesViewProps['remote']['provider']; onCreated: (i: Issue) => void; onReady: (api: NewIssueActions | null) => void }) {
  const [title, setTitle] = createSignal('');
  const [body, setBody] = createSignal('');
  const [labels, setLabels] = createSignal('');
  const [pickedLabels, setPickedLabels] = createSignal<string[]>([]);
  const [assignees, setAssignees] = createSignal<UserRef[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [meta] = createResource(() => props.target, (target) => invoke<RepoMetadata>('cmd_pr_metadata', { target }).catch(() => null));
  // Labels are picked from the repository's own, as in the pull request form; typed only when they could not be read.
  const labelChoices = () => (meta()?.labels ?? []).map(l => l.name);
  const pickLabels = () => labelChoices().length > 0;
  const id = createUniqueId();
  const why = () => (!busy() && !title().trim() ? 'Enter a title' : null);

  async function submit() {
    if (!title().trim() || busy()) return;
    setBusy(true);
    setError(null);
    try {
      const issue = await invoke<Issue>('cmd_create_issue', {
        target: props.target,
        issue: { title: title().trim(), body: body().trim() || null, labels: pickLabels() ? pickedLabels() : parseLabels(labels()), assignees: assignees() },
      });
      showToast(`Created issue #${issue.number}`, 'success', issue.title);
      props.onCreated(issue);
    } catch (e) {
      setError(errorMessage(e, 'Could not create the issue'));
    } finally {
      setBusy(false);
    }
  }
  props.onReady({ why, busy, submit: () => void submit() });
  onCleanup(() => props.onReady(null));

  return (
    <div class="modal-form hx-new-issue">
      {/* Named like its sibling, the branch form: without it the form filled the column under no title. */}
      <h3 class="hx-issue-heading">New issue</h3>
      <label class="form-label" for={`${id}-title`}>Title</label>
      <input id={`${id}-title`} class="form-input" autofocus value={title()} onInput={e => setTitle(e.currentTarget.value)}
        aria-describedby={why() ? NEW_ISSUE_WHY : undefined} />
      <label class="form-label" for={`${id}-body`}>Description</label>
      <textarea id={`${id}-body`} class="form-input resizable" rows={8} value={body()} onInput={e => setBody(e.currentTarget.value)} placeholder="Markdown, optional" />
      <Show when={props.provider !== 'bitbucket'}>
        <Show when={pickLabels()} fallback={<>
          <label class="form-label" for={`${id}-labels`}>Labels (comma separated)</label>
          <input id={`${id}-labels`} class="form-input" value={labels()} onInput={e => setLabels(e.currentTarget.value)} />
        </>}>
          <MultiPick label="Labels" options={labelChoices()} chosen={pickedLabels()} key={l => l} text={l => l} onChange={setPickedLabels} />
        </Show>
        <MultiPick label="Assignees" options={meta()?.users ?? []} chosen={assignees()} key={u => u.id} text={u => u.login} onChange={setAssignees} />
      </Show>
      <Show when={error()}><div class="repo-picker-error" role="alert"><span>{error()}</span></div></Show>
    </div>
  );
}

export function IssuesView(props: IssuesViewProps) {
  const target = () => repoTarget(props.remote);
  const provider = () => props.remote.provider;
  const [scope, setScope] = createSignal<IssueScope>('all');
  const [state, setState] = createSignal<'open' | 'closed' | 'all'>('open');
  const [labels, setLabels] = createSignal('');
  const [search, setSearch] = createSignal('');
  const [debounced, setDebounced] = createSignal('');
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(on(search, (s) => { clearTimeout(timer); timer = setTimeout(() => setDebounced(s), 350); }, { defer: true }));

  const [selected, setSelected] = createSignal<number | null>(props.number ?? null);
  const [creating, setCreating] = createSignal(!!props.create);
  const [branching, setBranching] = createSignal(false);
  const [newIssue, setNewIssue] = createSignal<NewIssueActions | null>(null);
  const [me] = createResource(() => props.remote, (r) => currentLogin(r));

  const listArgs = () => ({ target: target(), filter: { filter: scope(), state: state(), labels: parseLabels(labels()), search: debounced(), me: me() ?? null } });
  const [issues, setIssues] = createSignal<Issue[]>([]);
  const [listError, setListError] = createSignal<string | null>(null);
  const [listLoaded, setListLoaded] = createSignal(false);
  const [listLoading, setListLoading] = createSignal(false);
  const [page, setPage] = createSignal(1);
  const [more, setMore] = createSignal(false);
  // Any newer request (filter change, reload, next page) makes older answers stale.
  let listRequest = 0;

  async function loadPage(n: number) {
    const id = ++listRequest;
    setListLoading(true);
    try {
      const res = await invoke<IssuePage>('cmd_list_issues', { ...listArgs(), page: n });
      if (id !== listRequest) return;
      setIssues(prev => (n === 1 ? res.issues : appendIssues(prev, res.issues)));
      // The service may have skipped pages holding only pull requests.
      setPage(res.page);
      setMore(res.has_more);
      setListError(null);
    } catch (e) {
      if (id !== listRequest) return;
      if (n === 1) {
        setIssues([]);
        setMore(false);
        setListError(errorMessage(e, 'Could not load issues'));
      } else {
        // The issues already shown stay usable.
        toastError(e, 'Could not load more issues');
      }
    } finally {
      if (id === listRequest) {
        setListLoading(false);
        setListLoaded(true);
      }
    }
  }
  const refetchList = () => void loadPage(1);
  createEffect(on(listArgs, refetchList));

  const [detail, { refetch: refetchDetail }] = createResource(
    () => (selected() !== null && !creating() ? { target: target(), number: selected()! } : undefined),
    async (args): Promise<{ detail: IssueDetail | null; error: string | null }> => {
      try {
        return { detail: await invoke<IssueDetail>('cmd_issue_detail', args), error: null };
      } catch (e) {
        return { detail: null, error: errorMessage(e, 'Could not load the issue') };
      }
    },
  );
  const issue = () => detail()?.detail?.issue ?? null;

  const unfiltered = () => state() === 'open' && scope() === 'all' && !debounced().trim() && !labels().trim();

  async function setOpen(open: boolean) {
    const i = issue();
    if (!i) return;
    try {
      await invoke('cmd_issue_set_state', { target: target(), number: i.number, open });
      showToast(open ? `Reopened #${i.number}` : `Closed #${i.number}`, 'success');
      refetchDetail();
      // Reloading would drop the pages added with Load more: update the row where it is.
      if (page() > 1) setIssues(list => list.map(x => (x.number === i.number ? { ...x, state: open ? 'open' : 'closed' } : x)));
      else refetchList();
    } catch (e) {
      toastError(e, open ? 'Could not reopen' : 'Could not close');
    }
  }

  async function comment(body: string): Promise<boolean> {
    const i = issue();
    if (!i) return false;
    try {
      await invoke('cmd_issue_comment', { target: target(), number: i.number, body });
      refetchDetail();
      return true;
    } catch (e) {
      toastError(e, 'Comment failed');
      return false;
    }
  }

  return (
    <ModalFrame title="Issues" subtitle={`${props.remote.owner}/${props.remote.name} · ${PROVIDER_LABEL[provider()]}`} width="1100px" onClose={closeModal}
      footer={
        // While the New issue form is open the footer carries its actions, where every other dialog keeps them.
        <Show when={creating() && newIssue()} fallback={<button class="btn-secondary" onClick={closeModal}>Done</button>}>
          {(api) => <>
            <Show when={api().why()}><span class="modal-why" id={NEW_ISSUE_WHY}>{api().why()}</span></Show>
            <button class="btn-secondary" disabled={api().busy()} onClick={() => setCreating(false)}>Cancel</button>
            <button class="btn-primary" disabled={api().busy() || !!api().why()} aria-describedby={api().why() ? NEW_ISSUE_WHY : undefined}
              onClick={() => api().submit()}>{api().busy() ? 'Creating…' : 'Create issue'}</button>
          </>}
        </Show>
      }>
      <span class="sr-only" role="status">{!listLoaded() || (selected() !== null && !creating() && detail.loading) ? 'Loading…' : (detail()?.detail?.warnings ?? []).join(' ')}</span>
      <div class="hx-issues" classList={{ 'hx-issues-single': !!listError() }}>
        <div class="hx-issue-list">
          {/* Filters over a list that failed to load filter nothing: they come back with the list. */}
          <Show when={!listError()}>
          <div class="hx-filters hx-filters-stacked">
            {/* Search and New share a row, so the first issue starts higher; New is hidden while a form is open. */}
            <div class="hx-row hx-issue-search">
              <input class="form-input" placeholder="Search…" value={search()} onInput={e => setSearch(e.currentTarget.value)} aria-label="Search issues" />
              <select class="form-input hx-issue-state" value={state()} onChange={e => setState(e.currentTarget.value as 'open' | 'closed' | 'all')} aria-label="State">
                <option value="open">Open</option>
                <option value="closed">Closed</option>
                <option value="all">All</option>
              </select>
              <Show when={!creating() && !branching()}>
                <button class="btn-secondary hx-new-issue-btn" aria-label="New issue" data-tip="New issue" onClick={() => { setCreating(true); setBranching(false); }}>{Icon.plus(14)}</button>
              </Show>
            </div>
            {/* The scope as a segment, like the pull request panel's row: every choice in view, one click away. Short labels
                fit the 340px column with GitHub's fourth scope; the full meaning is in each button's name and tooltip. A scope the provider or an
                unknown account cannot filter on is not offered. */}
            <div class="hx-segment" role="group" aria-label="Show">
              <For each={SCOPES.filter(s => issueScopeSupported(provider(), s.id))}>
                {(s) => (
                  <button classList={{ active: scope() === s.id }} aria-pressed={scope() === s.id} disabled={s.id !== 'all' && !me()}
                    aria-label={s.label} data-tip={s.id === 'all' ? undefined : s.label} onClick={() => setScope(s.id)}>{s.short}</button>
                )}
              </For>
            </div>
            <Show when={provider() !== 'bitbucket'}>
              <input class="form-input hx-labels-filter" placeholder="Labels (comma separated)" value={labels()} onChange={e => setLabels(e.currentTarget.value)} aria-label="Labels" />
            </Show>
          </div>
          </Show>
          <Show when={listLoaded()} fallback={<div class="hx-loading"><span class="spinner" aria-hidden="true" /> Loading…</div>}>
            {/* A failed list hides this column (hx-issues-single) and an empty one leaves it to the filters: the notice
                in the detail column says it once. */}
            <Show when={!listError()}>
              <For each={issues()}>
                {(i) => (
                  <button class="hx-issue-row" classList={{ active: selected() === i.number && !creating() }} onClick={() => { setSelected(i.number); setCreating(false); setBranching(false); }}>
                    <span class={`hx-issue-dot ${i.state}`} role="img" title={i.state === 'open' ? 'Open' : 'Closed'} aria-label={i.state === 'open' ? 'Open' : 'Closed'} />
                    <span class="hx-issue-title">{i.title}</span>
                    {/* Meta and labels share the second line, under the title. */}
                    <span class="hx-issue-meta">
                      <span class="hx-dim">#{i.number} · {i.author} · <span title={exactDate(i.updated_at)}>updated {formatDate(i.updated_at)}</span></span>
                      <Show when={i.labels.length}><Chips items={i.labels} kind="label" /></Show>
                    </span>
                  </button>
                )}
              </For>
              <Show when={more()}>
                <button class="btn-secondary hx-more" disabled={listLoading()} onClick={() => void loadPage(page() + 1)}>
                  {listLoading() ? 'Loading…' : 'Load more'}
                </button>
              </Show>
            </Show>
          </Show>
        </div>
        <div class="hx-issue-detail">
          <Show when={creating()}>
            <NewIssueForm target={target()} provider={provider()} onReady={setNewIssue}
              onCreated={(i) => { setCreating(false); setSelected(i.number); refetchList(); }} />
          </Show>
          <Show when={!creating()}>
            {/* Nothing before the list loads; an empty or failed list is explained here, beside its one-line note. */}
            <Show when={selected() !== null} fallback={<Show when={listLoaded()}>
              <Show when={!listError()} fallback={<ErrorNotice message={listError() ?? ''} onRetry={() => refetchList()} onReconnect={() => openModal('settings', 'accounts')} />}>
                <Show when={issues().length > 0} fallback={<Show when={!more()}>
                  <StateNotice
                    title={unfiltered() ? 'No open issues' : 'No issues match'}
                    text={unfiltered() ? 'Create one with New.' : 'Try other filters or a different search.'}
                  />
                </Show>}>
                  <StateNotice title="No issue selected" text="Pick an issue from the list to read it, or create a new one." />
                </Show>
              </Show>
            </Show>}>
              <Show when={issue()} fallback={<Show when={detail()?.error} fallback={<div class="hx-loading"><span class="spinner" aria-hidden="true" /> Loading…</div>}>
                <ErrorNotice message={detail()?.error ?? ''} onRetry={() => refetchDetail()} onReconnect={() => openModal('settings', 'accounts')} />
              </Show>}>
                {(i) => (
                  <div class="hx-view">
                    <h3 class="hx-issue-heading"><span class="hx-dim">#{i().number}</span> {i().title}</h3>
                    <div class="hx-meta">
                      <span class={`hx-state hx-state-${i().state === 'open' ? 'open' : 'closed'}`}>{i().state === 'open' ? 'Open' : 'Closed'}</span>
                      <span><b>{i().author}</b> opened <span title={exactDate(i().created_at)}>{formatDate(i().created_at)}</span></span>
                    </div>
                    <div class="hx-meta hx-meta-groups">
                      <Show when={i().assignees.length}><span class="hx-meta-group"><span class="hx-dim">Assignees</span><Chips items={i().assignees} /></span></Show>
                      <Show when={i().labels.length}><span class="hx-meta-group"><span class="hx-dim">Labels</span><Chips items={i().labels} kind="label" /></span></Show>
                      <Show when={i().milestone}><span class="hx-meta-group"><span class="hx-dim">Milestone</span><span class="hx-chip">{i().milestone}</span></span></Show>
                    </div>
                    <div class="hx-row">
                      {/* Hidden while its form is open, as New issue and New pull request hide theirs: the form has its own Cancel. */}
                      <Show when={!branching()}>
                        <button class="btn-secondary" onClick={() => setBranching(true)}>Create branch…</button>
                      </Show>
                      <button class="btn-secondary" onClick={() => setOpen(i().state !== 'open')}>{i().state === 'open' ? 'Close issue' : 'Reopen'}</button>
                      <button class="btn-secondary" onClick={() => openExternal(i().url)}>Open on the web</button>
                    </div>
                    <Show when={branching()}>
                      <IssueBranchForm repoId={props.repoId} issue={i()} onDone={() => setBranching(false)} />
                    </Show>
                    <MarkdownBody source={i().body} />
                    <h4 class="hx-h">Comments</h4>
                    {/* Read out by the view's persistent status: a status inserted with its text is often not announced. */}
                    <For each={detail()?.detail?.warnings ?? []}>{(w) => <p class="hx-hint hx-warn">{w}</p>}</For>
                    <For each={detail()?.detail?.comments ?? []} fallback={<p class="hx-empty">No comments yet.</p>}>
                      {(c) => <CommentItem author={c.author} body={c.body} createdAt={c.created_at} />}
                    </For>
                    <ReplyBox placeholder="Comment (Markdown)…" label="Comment" onSend={comment} />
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
