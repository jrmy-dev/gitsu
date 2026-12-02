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
  MERGE_METHOD_LABEL, PROVIDER_LABEL, REVIEW_STATE_LABEL, canDeleteBranch, prNoun, prRef, repoTarget, statusLabel, type PrDetail,
  mergeChecksWarning, mergeBlockReason, mergeBlockerNotice, prActionPhrase,
} from '../../utils/hosting';
import { checkoutPullRequest, openPullRequest, viewPullRequestInGraph, type PrViewProps } from '../../hosting/pullRequests';
import { accountArgs } from '../../utils/shellUtils';
import { buildStack, dependentsOf, parentOf, stackMergeNotice, stackPositionLabel } from '../../utils/prStack';
import type { PR } from '../../types';
import type { BranchPr } from '../../utils/hosting';
import { invalidateBranchPrs } from '../../stores/branchPrStore';
import { SuggestionBlock } from './SuggestionBlock';
import { Chips, CommentItem, ErrorNotice, MarkdownBody, ReplyBox, StatusDot } from './shared';
import { exactDate, formatDate } from '../../utils/dateFormat';

const NO_LINES = new Set<string>();

export function PullRequestView(props: PrViewProps) {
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
      title: `Merge ${prRef(provider(), det.pr.number)}`,
      message: `${MERGE_METHOD_LABEL[mergeMethod()] ?? mergeMethod()} ${det.pr.head_branch} into ${det.pr.base_branch}${deleteBranch() && canDeleteBranch(det) ? `, then delete ${det.pr.head_branch}` : ''}?${det.checks_state === 'Failure' ? ` ${mergeChecksWarning(det.checks_state)}` : ''}${stackMergeNotice(det.pr, dependents(), det.pr.base_branch) ? ` ${stackMergeNotice(det.pr, dependents(), det.pr.base_branch)}` : ''}`,
      confirmLabel: det.checks_state === 'Failure' ? 'Merge anyway' : 'Merge',
      dangerConfirm: det.checks_state === 'Failure',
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
    if (!open && !(await confirm({ title: `Close ${prRef(provider(), det.pr.number)}`, message: `Close this ${noun()} without merging?`, confirmLabel: `Close ${noun()}`, dangerConfirm: true }))) return;
    await act(open ? 'reopen' : 'close', () => call('cmd_pr_set_state', { open }), open ? 'Reopened' : 'Closed', open ? 'Could not reopen' : 'Could not close');
  }

  const [reviewBody, setReviewBody] = createSignal('');
  async function review(event: 'approve' | 'request_changes' | 'comment') {
    const labels = { approve: 'Approved', request_changes: 'Changes requested', comment: 'Review posted' };
    if (await act(`review:${event}`, () => call('cmd_pr_review', { event, body: reviewBody().trim() || null }), labels[event], 'Review failed')) setReviewBody('');
  }

  const isOpen = () => d()?.pr.state === 'Open' || d()?.pr.state === 'Draft';
  const reviewers = createMemo(() => d()?.reviewers ?? []);

  return (
    <ModalFrame
      title={d() ? `${prRef(provider(), d()!.pr.number)} ${d()!.pr.title}` : `${PROVIDER_LABEL[provider()]} ${noun()} ${prRef(provider(), props.number)}`}
      subtitle={`${props.remote.owner}/${props.remote.name}`}
      width="1100px"
      busy={!!busy()}
      onClose={closeModal}
      footer={
        <>
          <Show when={d()}>
            {(det) => (
              <>
                <button class="btn-secondary" onClick={() => openExternal(det().pr.url)}>Open in browser ↗</button>
                <button class="btn-secondary" disabled={!!busy()} onClick={() => void viewPullRequestInGraph(props.repoId, props.remote, det(), false)} title="Fetch the head if needed and select it in the graph">View in graph</button>
                <button class="btn-secondary" disabled={!!busy() || !det().base_sha} onClick={() => void viewPullRequestInGraph(props.repoId, props.remote, det(), true)} title={det().base_sha ? 'Fetch the head if needed and compare it with its base' : 'The base commit is unknown'}>View changes in graph</button>
                <button class="btn-secondary" disabled={!!busy()} onClick={async () => { setBusy('checkout'); try { if (await checkoutPullRequest(props.repoId, props.remote, det(), true)) closeModal(); } finally { setBusy(null); } }}>Open in worktree</button>
                <button class="btn-secondary" disabled={!!busy()} onClick={async () => { setBusy('checkout'); try { if (await checkoutPullRequest(props.repoId, props.remote, det(), false)) closeModal(); } finally { setBusy(null); } }}>Check out</button>
              </>
            )}
          </Show>
          <button class="btn-secondary" onClick={closeModal} disabled={!!busy()}>Done</button>
        </>
      }
    >
      <Show when={!detail.loading || d()} fallback={<div class="file-viewer-status"><span class="spinner" /> Loading…</div>}>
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
              <div class="hx-tabs" role="tablist">
                <button role="tab" aria-selected={tab() === 'overview'} classList={{ active: tab() === 'overview' }} onClick={() => setTab('overview')}>Overview</button>
                <button role="tab" aria-selected={tab() === 'files'} classList={{ active: tab() === 'files' }} onClick={() => setTab('files')}>Files changed</button>
              </div>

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
                        <h4 class="hx-h">Review</h4>
                        <textarea class="form-input" rows={3} placeholder="Review comment (required to request changes)" value={reviewBody()} onInput={e => setReviewBody(e.currentTarget.value)} />
                        <div class="hx-row hx-review-actions">
                          <button class="btn-primary" disabled={!!busy()} onClick={() => review('approve')}>Approve</button>
                          <button class="btn-secondary" disabled={!!busy() || !reviewBody().trim()} onClick={() => review('request_changes')}>Request changes</button>
                          <button class="btn-secondary" disabled={!!busy() || !reviewBody().trim()} onClick={() => review('comment')}>Comment</button>
                        </div>
                        <Show when={provider() === 'gitlab'}><p class="hx-hint">GitLab: “Request changes” withdraws your approval and posts the comment.</p></Show>
                      </section>
                      <section class="hx-box">
                        <h4 class="hx-h">Merge</h4>
                        <Show when={det().pr.state === 'Draft'}>
                          <p class="hx-hint">This {noun()} is a draft.</p>
                          <button class="btn-secondary" disabled={!!busy() || provider() === 'bitbucket'} onClick={() => act('ready', () => call('cmd_pr_mark_ready'), 'Marked ready for review', 'Could not mark ready')}>Ready for review</button>
                        </Show>
                        <Show when={parent()}>{(p) => <p class="hx-hint hx-warn" role="status">Stacked on {prRef(provider(), p().number)} ({p().head_branch}): merge it first, or this one lands in that branch instead of {det().pr.base_branch}.</p>}</Show>
                        <Show when={stackMergeNotice(det().pr, dependents(), det().pr.base_branch)}>{(n) => <p class="hx-hint" role="status">{n()}</p>}</Show>
                        <Show when={det().pr.state !== 'Draft' && mergeBlockReason(det().pr, det())}>{(why) => <p class="hx-hint hx-warn" role="status">{why()}</p>}</Show>
                        <Show when={mergeBlockerNotice(det())}>{(n) => <p class="hx-hint hx-warn" role="status">{n()}</p>}</Show>
                        <Show when={mergeChecksWarning(det().checks_state)}>{(w) => <p class="hx-hint hx-warn" role="status">{w()}</p>}</Show>
                        <select class="form-input" value={mergeMethod()} onChange={e => setMethod(e.currentTarget.value)} aria-label="Merge method">
                          <For each={det().merge_methods}>{(m) => <option value={m}>{MERGE_METHOD_LABEL[m] ?? m}</option>}</For>
                        </select>
                        <label class="hx-check">
                          <input type="checkbox" checked={deleteBranch() && canDeleteBranch(det())} disabled={!canDeleteBranch(det())} onChange={e => setDeleteBranch(e.currentTarget.checked)} />
                          Delete {det().pr.head_branch} after merging
                        </label>
                        <div class="hx-row">
                          <button class="btn-primary" disabled={!!busy() || !!mergeBlockReason(det().pr, det())} title={mergeBlockReason(det().pr, det()) ?? undefined} onClick={merge}>{busy() === 'merge' ? 'Merging…' : 'Merge'}</button>
                          <button class="btn-secondary danger" disabled={!!busy()} onClick={() => setOpen(false)}>Close {noun()}</button>
                        </div>
                      </section>
                    </Show>
                    <Show when={det().pr.state === 'Closed'}>
                      <section class="hx-box">
                        <button class="btn-secondary" disabled={!!busy() || provider() === 'bitbucket'} onClick={() => setOpen(true)}>Reopen</button>
                      </section>
                    </Show>
                    <Show when={stack()}>
                      {(st) => (
                        <section class="hx-box hx-stack" aria-label="Pull request stack">
                          <h4 class="hx-h">Stack · {stackPositionLabel(st())}</h4>
                          <ol class="hx-stack-list">
                            <For each={st().entries}>
                              {(e) => (
                                <li classList={{ current: e.pr.number === props.number }}>
                                  <StatusDot state={e.pr.number === props.number ? det().checks_state : (stackChecks()?.get(e.pr.head_branch) ?? 'Unknown')} />
                                  <Show when={e.pr.number !== props.number} fallback={<span class="hx-stack-title" aria-current="step">{prRef(provider(), e.pr.number)} {e.pr.title}</span>}>
                                    <button class="hx-link hx-stack-title" title={`Open ${prRef(provider(), e.pr.number)}`}
                                      onClick={() => openPullRequest({ repoId: props.repoId, remote: props.remote, number: e.pr.number })}>{prRef(provider(), e.pr.number)} {e.pr.title}</button>
                                  </Show>
                                  <span class="hx-chip">{e.pr.state === 'Draft' ? 'Draft' : 'Open'}</span>
                                </li>
                              )}
                            </For>
                          </ol>
                          <Show when={st().forked}><p class="hx-hint">Another {noun()} branches off this stack.</p></Show>
                        </section>
                      )}
                    </Show>
                    <section class="hx-box">
                      <h4 class="hx-h">Reviewers</h4>
                      <For each={reviewers()} fallback={<p class="hx-empty">None</p>}>
                        {(r) => <div class="hx-kv"><span>{r.login}</span><span class={`hx-review hx-review-${r.state}`}>{REVIEW_STATE_LABEL[r.state] ?? r.state}</span></div>}
                      </For>
                    </section>
                    <section class="hx-box">
                      <h4 class="hx-h">Checks</h4>
                      <For each={det().checks} fallback={<p class="hx-empty">No checks reported.</p>}>
                        {(c) => (
                          <div class="hx-kv">
                            <span><StatusDot state={c.state} /> {c.name}</span>
                            <Show when={c.url}>{(u) => <button class="hx-link" onClick={() => openExternal(u())}>details ↗</button>}</Show>
                          </div>
                        )}
                      </For>
                    </section>
                    <section class="hx-box">
                      <Show when={det().pr.assignees.length}><div class="hx-kv"><span class="hx-dim">Assignees</span><Chips items={det().pr.assignees} /></div></Show>
                      <Show when={det().pr.labels.length}><div class="hx-kv"><span class="hx-dim">Labels</span><Chips items={det().pr.labels} kind="label" /></div></Show>
                      <Show when={det().milestone}><div class="hx-kv"><span class="hx-dim">Milestone</span><span>{det().milestone}</span></div></Show>
                    </section>
                  </div>
                </div>
              </Show>

              <Show when={tab() === 'files'}>
                <Show when={!files.loading} fallback={<div class="file-viewer-status"><span class="spinner" /> Loading changes…</div>}>
                  <Show when={!files()?.error} fallback={<div class="file-viewer-status error" role="alert">{files()?.error}</div>}>
                    <Show when={files()?.truncated}><p class="hx-hint hx-warn">Only the first {files()?.files.length} files are shown: open the pull request in the browser for the rest.</p></Show>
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
          )}
        </Show>
      </Show>
    </ModalFrame>
  );
}
