// In-app pull / merge request view: description, checks, reviews, conversation, files, and
// the actions on it (review, merge, close / reopen, ready for review, checkout, worktree).
import { createMemo, createResource, createSignal, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from '../modals/ModalFrame';
import { closeModal, openModal } from '../../stores/appStore';
import { confirm } from '../ConfirmDialog';
import { showToast } from '../Toast';
import { DiffBody } from '../Diff';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { openExternal } from '../../utils/external';
import { parseUnifiedDiff, splitPath, type FileDiff } from '../../utils/diffParser';
import {
  MERGE_METHOD_LABEL, REVIEW_STATE_LABEL, canDeleteBranch, localBranchForPr, prNoun, prRef, repoTarget, statusLabel, type PrDetail,
  mergeChecksWarning, mergeBlockReason, mergeBlockerNotice, prActionPhrase,
} from '../../utils/hosting';
import { checkoutPullRequest, openPullRequest, viewPullRequestInGraph, type PrViewProps } from '../../hosting/pullRequests';
import { OverflowMenu, type OverflowItem } from '../OverflowMenu';
import { accountArgs } from '../../utils/shellUtils';
import { buildStack, dependentsOf, parentOf, stackMergeNotice, stackPositionLabel } from '../../utils/prStack';
import type { PR } from '../../types';
import type { BranchPr } from '../../utils/hosting';
import { invalidateBranchPrs } from '../../stores/branchPrStore';
import { openRepos } from '../../stores/repoStore';
import { SuggestionBlock } from './SuggestionBlock';
import { Chips, CommentItem, ErrorNotice, MarkdownBody, ReplyBox, StatusDot } from './shared';
import { exactDate, formatDate } from '../../utils/dateFormat';
import { nextIndex } from '../../utils/a11y';

const NO_LINES = new Set<string>();

/** Arrow keys, Home and End move between the tabs of a tablist and select the one focused. */
function onTabsKey(e: KeyboardEvent & { currentTarget: HTMLElement }) {
  const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const key = e.key === 'ArrowLeft' ? 'ArrowUp' : e.key === 'ArrowRight' ? 'ArrowDown' : e.key;
  const i = nextIndex(tabs.indexOf(document.activeElement as HTMLElement), tabs.length, key);
  if (i < 0) return;
  e.preventDefault();
  tabs[i]!.focus();
  tabs[i]!.click();
}

/** `title`: the list row's title, so the header names the pull request while its detail loads (or fails). */
export type PrViewOpenProps = PrViewProps & { title?: string };

export function PullRequestView(props: PrViewOpenProps) {
  const target = () => repoTarget(props.remote);
  const provider = () => props.remote.provider;
  const noun = () => prNoun(provider());
  const [tab, setTab] = createSignal<'overview' | 'files'>('overview');
  const [busy, setBusy] = createSignal<string | null>(null);

  const [detail, { refetch }] = createResource(
    () => ({ target: target(), number: props.number }),
    async (args): Promise<{ detail: PrDetail | null; error: string | null }> => {
      try {
        return { detail: await invoke<PrDetail>('cmd_pr_detail', args), error: null };
      } catch (e) {
        return { detail: null, error: errorMessage(e, `Could not load the ${noun()}`) };
      }
    },
  );
  const d = () => detail()?.detail ?? null;

  // Stacked pull requests: derived from the open list, with CI of the other members.
  const [openPrs, { refetch: refetchOpen }] = createResource(
    () => ({ ...accountArgs(props.remote), repoOwner: props.remote.owner, repoName: props.remote.name, state: 'open' }),
    (args) => invoke<PR[]>('cmd_list_prs', args).catch(() => [] as PR[]),
  );
  const stack = createMemo(() => buildStack(openPrs() ?? [], props.number));
  const [stackChecks] = createResource(
    () => { const s = stack(); return s ? s.entries.map(e => e.pr.head_branch) : undefined; },
    (branches) => invoke<BranchPr[]>('cmd_branch_prs', { target: target(), branches, refresh: false })
      .then(list => new Map(list.map(b => [b.branch, b.checks])))
      .catch(() => new Map<string, BranchPr['checks']>()),
  );
  const parent = () => { const det = d(); return det ? parentOf(openPrs() ?? [], det.pr) : null; };
  const dependents = () => { const det = d(); return det ? dependentsOf(openPrs() ?? [], det.pr) : []; };
  const [afterMerge, setAfterMerge] = createSignal<string | null>(null);

  const [files] = createResource(
    () => (tab() === 'files' ? { target: target(), number: props.number } : undefined),
    async (args): Promise<{ files: FileDiff[]; error: string | null; truncated: boolean }> => {
      try {
        const r = await invoke<{ diff: string; files: number; truncated: boolean }>('cmd_pr_files', args);
        const parsed = parseUnifiedDiff(r.diff);
        if (!activeFile() && parsed[0]) setActiveFile(parsed[0].path);
        return { files: parsed, error: null, truncated: r.truncated };
      } catch (e) {
        return { files: [], error: errorMessage(e, 'Could not load the changes'), truncated: false };
      }
    },
  );
  const [activeFile, setActiveFile] = createSignal<string | null>(null);
  const [forceLarge, setForceLarge] = createSignal(false);
  const currentFile = () => files()?.files.find(f => f.path === activeFile()) ?? null;

  /** Runs a remote action, then reloads the view. */
  async function act(key: string, fn: () => Promise<unknown>, success: string, errorTitle: string): Promise<boolean> {
    if (busy()) return false;
    setBusy(key);
    try {
      await fn();
      showToast(success, 'success');
      refetch();
      invalidateBranchPrs();
      return true;
    } catch (e) {
      toastError(e, errorTitle);
      return false;
    } finally {
      setBusy(null);
    }
  }

  const call = (cmd: string, args: Record<string, unknown> = {}) => invoke(cmd, { target: target(), number: props.number, ...args });

  const [method, setMethod] = createSignal<string | null>(null);
  const [deleteBranch, setDeleteBranch] = createSignal(true);
  const mergeMethod = () => method() ?? d()?.merge_methods[0] ?? 'merge';

  async function merge() {
    const det = d();
    if (!det) return;
    const ok = await confirm({
      title: `Merge ${prRef(provider(), det.pr.number)} into ${det.pr.base_branch}?`,
      message: [
        `${MERGE_METHOD_LABEL[mergeMethod()] ?? mergeMethod()}: ${det.pr.head_branch} into ${det.pr.base_branch}${deleteBranch() && canDeleteBranch(det) ? `, then ${det.pr.head_branch} is deleted` : ''}.`,
        det.checks_state === 'Failure' ? mergeChecksWarning(det.checks_state) : null,
        stackMergeNotice(det.pr, dependents(), det.pr.base_branch),
      ].filter(Boolean).join('\n'),
      confirmLabel: det.checks_state === 'Failure' ? 'Merge anyway' : 'Merge',
      warn: det.checks_state === 'Failure',
    });
    if (!ok) return;
    const notice = stackMergeNotice(det.pr, dependents(), det.pr.base_branch, true);
    const merged = await act('merge', async () => {
      const warning = await call('cmd_pr_merge', { method: mergeMethod(), deleteBranch: canDeleteBranch(det) && deleteBranch(), expectedSha: det.pr.head_sha });
      if (warning) showToast('Branch kept', 'warn', String(warning));
    }, `Merged ${prRef(provider(), det.pr.number)}`, 'Merge failed');
    if (merged) { setAfterMerge(notice); refetchOpen(); }
  }

  async function setOpen(open: boolean) {
    const det = d();
    if (!det) return;
    if (!open && !(await confirm({
      title: `Close ${prRef(provider(), det.pr.number)} without merging?`,
      // Bitbucket has no reopen (the Reopen button below is disabled for it): only there is closing a real loss.
      message: provider() === 'bitbucket' ? 'Bitbucket cannot reopen a declined pull request.' : `The ${noun()} can be reopened later.`,
      confirmLabel: `Close ${noun()}`,
      dangerConfirm: provider() === 'bitbucket',
    }))) return;
    await act(open ? 'reopen' : 'close', () => call('cmd_pr_set_state', { open }), open ? 'Reopened' : 'Closed', open ? 'Could not reopen' : 'Could not close');
  }

  const [reviewBody, setReviewBody] = createSignal('');
  async function review(event: 'approve' | 'request_changes' | 'comment') {
    const labels = { approve: 'Approved', request_changes: 'Changes requested', comment: 'Review posted' };
    if (await act(`review:${event}`, () => call('cmd_pr_review', { event, body: reviewBody().trim() || null }), labels[event], 'Review failed')) setReviewBody('');
  }

  const isOpen = () => d()?.pr.state === 'Open' || d()?.pr.state === 'Draft';
  // Where the merge lands, one line each at the top of the Stack box; the Merge box keeps only the reasons to hesitate.
  const stackLines = (det: PrDetail): string[] => {
    if (!isOpen()) return [];
    const p = parent();
    const deps = dependents();
    return [
      ...(p ? [`Merge ${prRef(provider(), p.number)} first`] : []),
      ...(deps.length ? [`Retarget ${deps.map(x => prRef(provider(), x.number)).join(', ')} to ${det.pr.base_branch} after merge`] : []),
    ];
  };
  const mergeWarnings = (det: PrDetail): { warn: string[] } => {
    const blocked = det.pr.state !== 'Draft' ? mergeBlockReason(det.pr, det, noun()) : null;
    const notice = mergeBlockerNotice(det);
    // Beside a blocker notice the checks line repeated it: the notice already says what to do.
    const checks = mergeBlockReason(det.pr, det, noun()) || notice ? null : mergeChecksWarning(det.checks_state);
    const keep = (xs: (string | null)[]) => xs.filter((w): w is string => !!w);
    return { warn: keep([blocked, notice, checks]) };
  };
  const reviewers = createMemo(() => d()?.reviewers ?? []);

  return (
    <ModalFrame
      title={d() ? `${prRef(provider(), d()!.pr.number)} ${d()!.pr.title}` : `${prRef(provider(), props.number)}${props.title ? ` ${props.title}` : ''}`}
      subtitle={`${props.remote.owner}/${props.remote.name}`}
      width="1100px"
      busy={!!busy()}
      onClose={closeModal}
      footer={
        <>
          {/* While loading, only Done: it holds the footer height, and disabled actions around a spinner said nothing. */}
          <Show when={d()}>
            {(det) => {
              // The branch the PR checks out into is the one checked out here: Check out could only re-point it,
              // and a worktree is refused (a branch can be in only one worktree).
              const local = () => localBranchForPr(det().pr.head_branch, det().is_fork, det().head_owner, det().pr.number);
              const here = () => openRepos().find(r => r.id === props.repoId)?.branch === local();
              // A merged or closed pull request is rarely checked out: its Check out joins the menu.
              const done = () => det().pr.state === 'Merged' || det().pr.state === 'Closed';
              const checkout = async (worktree: boolean) => {
                setBusy('checkout');
                try { if (await checkoutPullRequest(props.repoId, props.remote, det(), worktree)) closeModal(); } finally { setBusy(null); }
              };
              const hereWhy = () => (here() ? `“${local()}” is checked out here; a branch can be in only one worktree` : undefined);
              // Two or three actions stay in view; the rarer ones go in the menu, a disabled one with its reason as its second line.
              const more = (): OverflowItem[] => [
                { label: 'Select in graph', disabled: !!busy(), title: 'Fetch the head if needed and select it in the graph',
                  onClick: () => void viewPullRequestInGraph(props.repoId, props.remote, det(), false) },
                { label: 'Compare with base', disabled: !!busy() || !det().base_sha, title: det().base_sha ? undefined : 'Base commit not known',
                  onClick: () => void viewPullRequestInGraph(props.repoId, props.remote, det(), true) },
                { label: 'Open in worktree', disabled: !!busy() || here(), title: hereWhy(), onClick: () => void checkout(true) },
                ...(done() ? [{ label: 'Check out', disabled: !!busy() || here(), title: here() ? 'Checked out' : undefined, onClick: () => void checkout(false) }] : []),
              ];
              return (
              <>
                {/* The one reason in view: a disabled button's tooltip never reaches the keyboard. */}
                <Show when={here() && !done()} fallback={<span class="hx-footer-reason" />}>
                  <span class="modal-why hx-footer-reason" id="pr-here-why" data-tip={hereWhy()}>Checked out</span>
                </Show>
                <OverflowMenu items={more()} buttonClass="hx-footer-more" />
                <button class="btn-secondary" onClick={() => openExternal(det().pr.url)}>Open on the web</button>
                {/* Checked out: the reason stays as the footer's leading line, the button that could not serve goes. */}
                <Show when={!done() && !here()}>
                  <button class="btn-secondary" disabled={!!busy()} onClick={() => void checkout(false)}>Check out</button>
                </Show>
              </>
              );
            }}
          </Show>
          <button class="btn-secondary" onClick={closeModal} disabled={!!busy()}>Done</button>
        </>
      }
    >
      {/* One persistent live region: a role="status" inserted together with its text is often not announced. */}
      <span class="sr-only" role="status">{detail.loading ? 'Loading…' : ''}</span>
      {/* The loading block has the view's height, so the frame opens at its final size. */}
      <Show when={!detail.loading || d()} fallback={<div class="hx-loading hx-pr-loading"><span class="spinner" aria-hidden="true" /> Loading…</div>}>
        <Show when={d()} fallback={<ErrorNotice message={detail()?.error ?? ''} onRetry={() => refetch()} onReconnect={() => openModal('settings', 'accounts')} />}>
          {(det) => (
            <div class="hx-view">
              <div class="hx-meta">
                <span class={`hx-state hx-state-${det().pr.state.toLowerCase()}`}>{det().pr.state}</span>
                <span><b>{det().pr.author}</b> {prActionPhrase(det().pr.state)} <code>{det().pr.head_branch}</code> into <code>{det().pr.base_branch}</code></span>
                <Show when={det().is_fork}><span class="hx-chip">from {det().head_owner}</span></Show>
                <span class="hx-dim" title={exactDate(det().pr.updated_at)}>updated {formatDate(det().pr.updated_at)}</span>
                <span class="hx-spacer" />
                <StatusDot state={det().checks_state} />
                <span class="hx-dim">{statusLabel(det().checks_state)}</span>
              </div>
              <Show when={afterMerge()}>{(n) => <p class="hx-hint hx-warn" role="status">{n()}</p>}</Show>
              <For each={det().warnings}>{(w) => <p class="hx-hint hx-warn" role="status">{w}</p>}</For>
              <div class="hx-tabs" role="tablist" aria-label={`${noun()} sections`} onKeyDown={onTabsKey}>
                <button role="tab" id="pr-tab-overview" aria-controls="pr-panel" tabIndex={tab() === 'overview' ? 0 : -1} aria-selected={tab() === 'overview'} classList={{ active: tab() === 'overview' }} onClick={() => setTab('overview')}>Overview</button>
                <button role="tab" id="pr-tab-files" aria-controls="pr-panel" tabIndex={tab() === 'files' ? 0 : -1} aria-selected={tab() === 'files'} classList={{ active: tab() === 'files' }} onClick={() => setTab('files')}>Files changed</button>
              </div>

              <div id="pr-panel" role="tabpanel" aria-labelledby={`pr-tab-${tab()}`}>
              <Show when={tab() === 'overview'}>
                <div class="hx-columns">
                  <div class="hx-main">
                    <MarkdownBody source={det().pr.description} />
                    <h4 class="hx-h">Conversation</h4>
                    <For each={det().comments} fallback={<p class="hx-empty">No comments yet.</p>}>
                      {(c) => <CommentItem author={c.author} body={c.body} createdAt={c.created_at} />}
                    </For>
                    <For each={det().threads}>
                      {(t) => (
                        <div class="hx-thread" classList={{ resolved: t.resolved }}>
                          <div class="hx-thread-head">
                            <code>{t.path ?? 'file'}{t.line ? `:${t.line}` : ''}</code>
                            <Show when={t.resolved}><span class="hx-chip ok">Resolved</span></Show>
                          </div>
                          <For each={t.comments}>
                            {(c) => (
                              <CommentItem author={c.author} body={c.body} createdAt={c.created_at}
                                suggestion={(s) => <SuggestionBlock repoId={props.repoId} provider={provider()} detail={det()} thread={t} suggestion={s} />} />
                            )}
                          </For>
                          <ReplyBox compact placeholder="Reply…" label="Reply"
                            onSend={(body) => act(`reply:${t.id}`, () => call('cmd_pr_reply', { threadId: t.id, body }), 'Reply posted', 'Reply failed')} />
                        </div>
                      )}
                    </For>
                    <ReplyBox placeholder={`Comment on this ${noun()} (Markdown)…`} label="Comment"
                      onSend={(body) => act('comment', () => call('cmd_pr_comment', { body }), 'Comment posted', 'Comment failed')} />
                  </div>

                  <div class="hx-side">
                    <Show when={isOpen()}>
                      <section class="hx-box">
                        <h4 class="hx-h">Merge</h4>
                        {/* Controls that cannot serve are not drawn: a draft or a blocked pull request shows its one reason
                            and what can be done about it. */}
                        <Show when={det().pr.state === 'Draft'}>
                          <p class="hx-hint">This {noun()} is a draft.</p>
                          <div class="hx-row">
                            {/* A draft's way forward is the box's one primary action, as Merge is once it is ready. */}
                            <button class="btn-primary" disabled={!!busy()} onClick={() => act('ready', () => call('cmd_pr_mark_ready'), 'Marked ready for review', 'Could not mark ready')}>Ready for review</button>
                            <button class="btn-secondary" disabled={!!busy()} onClick={() => setOpen(false)}>Close {noun()}</button>
                          </div>
                        </Show>
                        {/* Every reason to hesitate in one notice. The checks line only shows when Merge is enabled
                            (it says merging is possible) and no blocker notice already speaks. */}
                        <Show when={mergeWarnings(det()).warn.length}>
                          <ul class="hx-callout" role="status">
                            <For each={mergeWarnings(det()).warn}>{(w) => <li>{w}</li>}</For>
                          </ul>
                        </Show>
                        <Show when={det().pr.state !== 'Draft' && !mergeBlockReason(det().pr, det(), noun())}>
                          <select class="form-input" value={mergeMethod()} onChange={e => setMethod(e.currentTarget.value)} aria-label="Merge method">
                            <For each={det().merge_methods}>{(m) => <option value={m}>{MERGE_METHOD_LABEL[m] ?? m}</option>}</For>
                          </select>
                          <Show when={canDeleteBranch(det())}>
                            <label class="hx-check">
                              <input type="checkbox" checked={deleteBranch()} onChange={e => setDeleteBranch(e.currentTarget.checked)} />
                              Delete {det().pr.head_branch} after merging
                            </label>
                          </Show>
                        </Show>
                        <Show when={det().pr.state !== 'Draft'}>
                          <div class="hx-row">
                            <Show when={!mergeBlockReason(det().pr, det(), noun())}>
                              <button class="btn-primary" disabled={!!busy()} aria-busy={busy() === 'merge'} onClick={merge}>
                                <Show when={busy() === 'merge'}><span class="spinner" aria-hidden="true" /></Show>
                                {busy() === 'merge' ? 'Merging…' : 'Merge'}
                              </button>
                            </Show>
                            <button class="btn-secondary" disabled={!!busy()} onClick={() => setOpen(false)}>Close {noun()}</button>
                          </div>
                        </Show>
                      </section>
                    </Show>
                    {/* Right after Merge: the stack says what to merge first and what moves after. */}
                    <Show when={stack()}>
                      {(st) => (
                        <section class="hx-box hx-stack" aria-label="Pull request stack">
                          <h4 class="hx-h">Stack · {stackPositionLabel(st())}</h4>
                          <For each={stackLines(det())}>{(l) => <p class="hx-hint">{l}</p>}</For>
                          <ol class="hx-stack-list">
                            <For each={st().entries}>
                              {(e) => (
                                <li classList={{ current: e.pr.number === props.number }}>
                                  {/* The row leads with the pull request's state, drawn like the panel's list; the checks dot sits at the end
                                      so it is not read as the state. */}
                                  <span class={`pr-state-dot pr-state-${e.pr.state === 'Draft' ? 'draft' : 'open'}`} role="img" title={e.pr.state === 'Draft' ? 'Draft' : 'Open'} aria-label={e.pr.state === 'Draft' ? 'Draft' : 'Open'} />
                                  <Show when={e.pr.number !== props.number} fallback={<span class="hx-stack-title" aria-current="step">{prRef(provider(), e.pr.number)} {e.pr.title}</span>}>
                                    <button class="hx-link hx-stack-title" title={`Open ${prRef(provider(), e.pr.number)}`}
                                      onClick={() => openPullRequest({ repoId: props.repoId, remote: props.remote, number: e.pr.number })}>{prRef(provider(), e.pr.number)} {e.pr.title}</button>
                                  </Show>
                                  <StatusDot state={e.pr.number === props.number ? det().checks_state : (stackChecks()?.get(e.pr.head_branch) ?? 'Unknown')} />
                                </li>
                              )}
                            </For>
                          </ol>
                          <Show when={st().forked}><p class="hx-hint">Another {noun()} branches off this stack.</p></Show>
                        </section>
                      )}
                    </Show>
                    <Show when={isOpen()}>
                      <section class="hx-box">
                        <h4 class="hx-h" id="pr-review-heading">Review</h4>
                        <textarea class="form-input hx-review-input" rows={1} aria-labelledby="pr-review-heading" placeholder="Review comment…"
                          aria-describedby={!reviewBody().trim() ? 'pr-review-why' : undefined} value={reviewBody()} onInput={e => setReviewBody(e.currentTarget.value)} />
                        <Show when={!reviewBody().trim()}><p class="hx-hint" id="pr-review-why">Add a comment to request changes.</p></Show>
                        <div class="hx-row hx-review-actions">
                          {/* Merge is the view's one primary action: the three review verbs weigh the same. Without a comment the
                              two that need one stay focusable (aria-disabled) and point at the reason. */}
                          <button class="btn-secondary" disabled={!!busy()} onClick={() => review('approve')}>Approve</button>
                          <button class="btn-secondary" disabled={!!busy()} aria-disabled={!reviewBody().trim()} aria-describedby={!reviewBody().trim() ? 'pr-review-why' : undefined}
                            onClick={() => { if (reviewBody().trim()) void review('request_changes'); }}>Request changes</button>
                          <button class="btn-secondary" disabled={!!busy()} aria-disabled={!reviewBody().trim()} aria-describedby={!reviewBody().trim() ? 'pr-review-why' : undefined}
                            onClick={() => { if (reviewBody().trim()) void review('comment'); }}>Comment</button>
                        </div>
                        <Show when={provider() === 'gitlab'}><p class="hx-hint">GitLab: “Request changes” withdraws your approval and posts the comment.</p></Show>
                      </section>
                    </Show>
                    <Show when={det().pr.state === 'Closed'}>
                      <section class="hx-box">
                        <button class="btn-secondary" disabled={!!busy() || provider() === 'bitbucket'} onClick={() => setOpen(true)}>Reopen</button>
                      </section>
                    </Show>
                    {/* No reviewer can be requested from here: an empty box would only say "None". */}
                    <Show when={reviewers().length}>
                    <section class="hx-box">
                      <h4 class="hx-h">Reviewers</h4>
                      <For each={reviewers()}>
                        {(r) => <div class="hx-kv"><span>{r.login}</span><span class={`hx-review hx-review-${r.state}`}>{REVIEW_STATE_LABEL[r.state] ?? r.state}</span></div>}
                      </For>
                    </section>
                    </Show>
                    <section class="hx-box">
                      <h4 class="hx-h">Checks</h4>
                      <For each={det().checks} fallback={<p class="hx-empty">No checks reported.</p>}>
                        {(c) => (
                          <div class="hx-kv">
                            <span class="hx-check-name"><StatusDot state={c.state} /> {c.name}</span>
                            <Show when={c.url}>{(u) => <button class="hx-link" aria-label={`Details of ${c.name} on the web`} onClick={() => openExternal(u())}>Details</button>}</Show>
                          </div>
                        )}
                      </For>
                    </section>
                    <Show when={det().pr.assignees.length || det().pr.labels.length || det().milestone}>
                    <section class="hx-box">
                      <Show when={det().pr.assignees.length}><div class="hx-kv"><span class="hx-dim">Assignees</span><Chips items={det().pr.assignees} /></div></Show>
                      <Show when={det().pr.labels.length}><div class="hx-kv"><span class="hx-dim">Labels</span><Chips items={det().pr.labels} kind="label" /></div></Show>
                      <Show when={det().milestone}><div class="hx-kv"><span class="hx-dim">Milestone</span><span>{det().milestone}</span></div></Show>
                    </section>
                    </Show>
                  </div>
                </div>
              </Show>

              <Show when={tab() === 'files'}>
                <Show when={!files.loading} fallback={<div class="file-viewer-status"><span class="spinner" /> Loading changes…</div>}>
                  <Show when={!files()?.error} fallback={<div class="file-viewer-status error" role="alert">{files()?.error}</div>}>
                    <Show when={files()?.truncated}><p class="hx-hint hx-warn">Only the first {files()?.files.length} files are shown: open the pull request on the web for the rest.</p></Show>
                    <div class="compare-layout">
                      <div class="compare-files dv-files">
                        <For each={files()?.files ?? []} fallback={<div class="dv-files-empty">No changes.</div>}>
                          {(f) => (
                            <button class="dv-file" classList={{ active: activeFile() === f.path }} title={f.path} onClick={() => { setActiveFile(f.path); setForceLarge(false); }}>
                              <span class="dv-file-name">
                                <span class="wt-name">{splitPath(f.path).name}</span>
                                <Show when={splitPath(f.path).dir}><span class="wt-dir"> {splitPath(f.path).dir}</span></Show>
                              </span>
                              <span class="wt-lines">
                                <Show when={f.additions > 0}><span class="add">+{f.additions}</span></Show>
                                <Show when={f.deletions > 0}><span class="rem">−{f.deletions}</span></Show>
                              </span>
                            </button>
                          )}
                        </For>
                      </div>
                      <div class="compare-body dv-body">
                        <DiffBody file={currentFile()} loading={false} error={null} forceLarge={forceLarge()} onForceLarge={() => setForceLarge(true)}
                          split={false} canStageHunks={false} busy={false} onStageHunk={() => {}} selected={NO_LINES} onLineClick={() => {}} blame={null} />
                      </div>
                    </div>
                  </Show>
                </Show>
              </Show>
              </div>
            </div>
          )}
        </Show>
      </Show>
    </ModalFrame>
  );
}
