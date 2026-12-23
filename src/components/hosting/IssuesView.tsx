// Issues of a hosted repository: filtered list, issue with its comments, comment, close /
// reopen, new issue, and a branch (or worktree) made from an issue.
import { createEffect, createResource, createSignal, For, on, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from '../modals/ModalFrame';
import { appSettings, closeModal, openModal } from '../../stores/appStore';
import { openRepos } from '../../stores/repoStore';
import { currentLogin } from '../../stores/hostingStore';
import { runRepoAction } from '../../gitActions';
import { openWorktreeTab } from '../../repoTools/worktrees';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { openExternal } from '../../utils/external';
import { suggestWorktreePath } from '../../utils/repoTools';
import {
  PROVIDER_LABEL, appendIssues, defaultBaseBranch, issueScopeSupported, parseLabels, repoTarget,
  type Issue, type IssueDetail, type IssuePage, type IssueScope, type RepoMetadata, type UserRef,
} from '../../utils/hosting';
import type { IssuesViewProps } from '../../hosting/issues';
import { exactDate, formatDate } from '../../utils/dateFormat';
import type { BranchInfo } from '../../types';
import { Chips, CommentItem, ErrorNotice, MarkdownBody, ReplyBox, StateNotice } from './shared';

const SCOPES: { id: IssueScope; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'assigned', label: 'Assigned to me' },
  { id: 'created', label: 'Created by me' },
  { id: 'mentioned', label: 'Mentioning me' },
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
      <h4 class="hx-h">Create a branch for this issue</h4>
      <label class="form-label">Branch name</label>
      <input class="form-input mono" value={name()} onInput={e => setName(e.currentTarget.value)} />
      <label class="form-label">From</label>
      <select class="form-input mono" value={base()} onChange={e => setBase(e.currentTarget.value)}>
        <Show when={base() && !choices().includes(base())}><option value={base()}>{base()}</option></Show>
        <For each={choices()}>{(b) => <option value={b}>{b}</option>}</For>
      </select>
      <label class="hx-check"><input type="checkbox" checked={worktree()} onChange={e => setWorktree(e.currentTarget.checked)} /> Open it in a new worktree</label>
      <Show when={path()}>{(p) => <p class="hx-hint mono">{p()}</p>}</Show>
      <div class="pr-create-actions">
        <button class="btn-secondary" disabled={busy()} onClick={props.onDone}>Cancel</button>
        <button class="btn-primary" disabled={busy() || !name().trim() || !base().trim()} onClick={create}>{busy() ? 'Creating…' : worktree() ? 'Create worktree' : 'Create and check out'}</button>
      </div>
    </div>
  );
}

function NewIssueForm(props: { target: ReturnType<typeof repoTarget>; provider: IssuesViewProps['remote']['provider']; onCreated: (i: Issue) => void; onCancel: () => void }) {
  const [title, setTitle] = createSignal('');
  const [body, setBody] = createSignal('');
  const [labels, setLabels] = createSignal('');
  const [assignees, setAssignees] = createSignal<UserRef[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [meta] = createResource(() => props.target, (target) => invoke<RepoMetadata>('cmd_pr_metadata', { target }).catch(() => null));
  const remainingUsers = () => (meta()?.users ?? []).filter(u => !assignees().some(a => a.id === u.id));

  async function submit() {
    if (!title().trim() || busy()) return;
    setBusy(true);
    setError(null);
    try {
      const issue = await invoke<Issue>('cmd_create_issue', {
        target: props.target,
        issue: { title: title().trim(), body: body().trim() || null, labels: parseLabels(labels()), assignees: assignees() },
      });
      showToast(`Created issue #${issue.number}`, 'success', issue.title);
      props.onCreated(issue);
    } catch (e) {
      setError(errorMessage(e, 'Could not create the issue'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="modal-form hx-new-issue">
      <label class="form-label">Title</label>
      <input class="form-input" autofocus value={title()} onInput={e => setTitle(e.currentTarget.value)} />
      <label class="form-label">Description</label>
      <textarea class="form-input resizable" rows={8} value={body()} onInput={e => setBody(e.currentTarget.value)} placeholder="Markdown" />
      <Show when={props.provider !== 'bitbucket'}>
        <label class="form-label">Labels (comma separated)</label>
        <input class="form-input" value={labels()} onInput={e => setLabels(e.currentTarget.value)} placeholder={(meta()?.labels ?? []).slice(0, 4).map(l => l.name).join(', ')} />
        <label class="form-label">Assignees</label>
        <div class="hx-pick-row">
          <For each={assignees()}>
            {(u) => <span class="hx-chip">{u.login}<button class="hx-chip-x" aria-label={`Remove ${u.login}`} onClick={() => setAssignees(assignees().filter(a => a.id !== u.id))}>×</button></span>}
          </For>
          <Show when={remainingUsers().length > 0}>
            <select class="form-input hx-pick-add" value="" aria-label="Add assignee" onChange={e => {
              const u = remainingUsers().find(x => x.id === e.currentTarget.value);
              e.currentTarget.value = '';
              if (u) setAssignees([...assignees(), u]);
            }}>
              <option value="">Add…</option>
              <For each={remainingUsers()}>{(u) => <option value={u.id}>{u.login}</option>}</For>
            </select>
          </Show>
        </div>
      </Show>
      <Show when={error()}><div class="repo-picker-error" role="alert"><span>{error()}</span></div></Show>
      <div class="pr-create-actions">
        <Show when={!busy() && !title().trim()}><span class="modal-why">Enter a title</span></Show>
        <button class="btn-secondary" disabled={busy()} onClick={props.onCancel}>Cancel</button>
        <button class="btn-primary" disabled={busy() || !title().trim()} onClick={submit}>{busy() ? 'Creating…' : 'Create issue'}</button>
      </div>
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
    <ModalFrame title={`Issues · ${props.remote.owner}/${props.remote.name}`} subtitle={PROVIDER_LABEL[provider()]} width="1100px" onClose={closeModal}
      footer={<button class="btn-secondary" onClick={closeModal}>Close</button>}>
      <div class="hx-issues">
        <div class="hx-issue-list">
          <div class="hx-filters hx-filters-stacked">
            <input class="form-input" placeholder="Search…" value={search()} onInput={e => setSearch(e.currentTarget.value)} aria-label="Search issues" />
            <div class="hx-row">
              <label class="hx-select-label">
                <span>Show</span>
                <select class="form-input" value={scope()} onChange={e => setScope(e.currentTarget.value as IssueScope)} aria-label="Show">
                  <For each={SCOPES}>{(s) => <option value={s.id} disabled={!issueScopeSupported(provider(), s.id) || (s.id !== 'all' && !me())}>{s.label}</option>}</For>
                </select>
              </label>
              <label class="hx-select-label">
                <span>State</span>
                <select class="form-input" value={state()} onChange={e => setState(e.currentTarget.value as 'open' | 'closed' | 'all')} aria-label="State">
                  <option value="open">Open</option>
                  <option value="closed">Closed</option>
                  <option value="all">All</option>
                </select>
              </label>
            </div>
            <Show when={provider() !== 'bitbucket'}>
              <input class="form-input" placeholder="Labels (comma separated)" value={labels()} onChange={e => setLabels(e.currentTarget.value)} aria-label="Labels" />
            </Show>
          </div>
          <button class="btn-primary hx-new-issue-btn" onClick={() => { setCreating(true); setBranching(false); }}>New issue</button>
          <Show when={listLoaded()} fallback={<div class="hx-empty"><span class="spinner" /> Loading…</div>}>
            <Show when={!listError()} fallback={<ErrorNotice message={listError() ?? ''} onRetry={() => refetchList()} onReconnect={() => openModal('settings', 'accounts')} />}>
              {/* A GitHub page can hold only pull requests: issues may still follow. */}
              <For each={issues()} fallback={<Show when={!more()}>
                <StateNotice
                  title={state() === 'open' && scope() === 'all' && !debounced().trim() && !labels().trim() ? 'No open issues' : 'No issues match'}
                  text={state() === 'open' && scope() === 'all' && !debounced().trim() && !labels().trim() ? 'Create one to start tracking work.' : 'Try other filters or a different search.'}
                />
              </Show>}>
                {(i) => (
                  <button class="hx-issue-row" classList={{ active: selected() === i.number && !creating() }} onClick={() => { setSelected(i.number); setCreating(false); setBranching(false); }}>
                    <span class={`hx-issue-dot ${i.state}`} role="img" title={i.state === 'open' ? 'Open' : 'Closed'} aria-label={i.state === 'open' ? 'Open' : 'Closed'} />
                    <span class="hx-issue-title">{i.title}</span>
                    <span class="hx-dim">#{i.number} · {i.author} · <span title={exactDate(i.updated_at)}>{formatDate(i.updated_at)}</span></span>
                    <Show when={i.labels.length}><Chips items={i.labels} kind="label" /></Show>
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
            <NewIssueForm target={target()} provider={provider()} onCancel={() => setCreating(false)}
              onCreated={(i) => { setCreating(false); setSelected(i.number); refetchList(); }} />
          </Show>
          <Show when={!creating()}>
            <Show when={selected() !== null} fallback={<StateNotice title="No issue selected" text="Pick an issue from the list to read it, or create a new one." />}>
              <Show when={issue()} fallback={<Show when={detail()?.error} fallback={<div class="hx-empty"><span class="spinner" /> Loading…</div>}>
                <ErrorNotice message={detail()?.error ?? ''} onRetry={() => refetchDetail()} onReconnect={() => openModal('settings', 'accounts')} />
              </Show>}>
                {(i) => (
                  <div class="hx-view">
                    <h3 class="hx-issue-heading">{i().title} <span class="hx-dim">#{i().number}</span></h3>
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
                      <button class="btn-secondary" onClick={() => setBranching(v => !v)}>Create branch…</button>
                      <button class="btn-secondary" onClick={() => setOpen(i().state !== 'open')}>{i().state === 'open' ? 'Close issue' : 'Reopen'}</button>
                      <button class="btn-secondary" onClick={() => openExternal(i().url)}>Open in browser ↗</button>
                    </div>
                    <Show when={branching()}>
                      <IssueBranchForm repoId={props.repoId} issue={i()} onDone={() => setBranching(false)} />
                    </Show>
                    <MarkdownBody source={i().body} />
                    <h4 class="hx-h">Comments</h4>
                    <For each={detail()?.detail?.warnings ?? []}>{(w) => <p class="hx-hint hx-warn" role="status">{w}</p>}</For>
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
