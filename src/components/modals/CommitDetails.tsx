import type { JSX } from 'solid-js';
import { createResource, Show, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { exactDate, formatDate } from '../../utils/dateFormat';
import { AuthorAvatar } from '../graph/AuthorAvatar';
import type { CommitDetailsInfo, CommitStatus } from '../../types';
import type { StatusState } from '../../types';
import { parseIssueLinks } from '../../utils/issueLinks';
import { accountArgs } from '../../utils/shellUtils';
import { findHostedRemote } from '../PRPanel';
import { statusCode, statusClass, statusTitle } from '../../utils/fileStatus';
import { errorMessage } from '../../utils/errorHandler';
import { copyHostingLink, openHostingLink } from '../../utils/refActions';
import { linkUnavailableReason, type RemoteInfo } from '../../utils/remotes';
import { SignatureBadge } from '../SignatureBadge';
import { openFileView } from '../../stores/fileViewStore';
import { explainCommits } from '../../actions/aiActions';

/** Message without its subject line, which the modal title already shows; '' when nothing else is left. */
export function commitBody(message: string, subject: string): string {
  const rest = message.startsWith(subject) ? message.slice(subject.length) : message;
  return rest.trim();
}

function CIBadge(props: { state: StatusState }) {
  // Project tokens only (no utility stylesheet exists): the colour carries the state, the words say it.
  const colors: Record<StatusState, string> = {
    Success: 'var(--added)',
    Failure: 'var(--removed)',
    Pending: 'var(--fg-3)',
    Unknown: 'var(--fg-3)',
  };
  const labels: Record<StatusState, string> = {
    Success: 'CI passing',
    Failure: 'CI failing',
    Pending: 'CI pending',
    Unknown: '',
  };
  return (
    <Show when={props.state !== 'Unknown'}>
      <span style={{ display: "inline-block", "margin-top": "6px", "font-size": "var(--fs-xs)", "font-weight": "500", color: colors[props.state] }}>
        {labels[props.state]}
      </span>
    </Show>
  );
}

export function CommitDetails(props: {
  sha: string | null;
  repoId: string;
  onClose?: () => void;
  repoOwner?: string;
  repoName?: string;
}): JSX.Element {
  // The fetcher never rejects: reading an errored resource would throw out of the modal.
  const [result] = createResource(
    () => props.sha && props.repoId ? { sha: props.sha, repoId: props.repoId } : null,
    async (p): Promise<{ data: CommitDetailsInfo | null; error: string | null }> => {
      try {
        return { data: await invoke<CommitDetailsInfo>('cmd_get_commit_details', { repoId: p.repoId, sha: p.sha }), error: null };
      } catch (e) {
        return { data: null, error: errorMessage(e, 'Could not load commit') };
      }
    },
  );
  const details = () => result()?.data ?? null;
  const loadError = () => result()?.error ?? null;

  // CI status needs the hosting owner/name: explicit props (GitHub), else the origin remote.
  const [ciStatus] = createResource<CommitStatus | null, { sha: string; repoId: string }>(
    () => (props.sha && props.repoId ? { sha: props.sha, repoId: props.repoId } : undefined),
    async ({ sha, repoId }) => {
      let account: { provider: string; host: string | null } = { provider: 'github', host: null };
      let owner = props.repoOwner;
      let name = props.repoName;
      if (!owner || !name) {
        const hosted = await findHostedRemote(repoId);
        if (!hosted) return null;
        account = accountArgs(hosted); owner = hosted.owner; name = hosted.name;
      }
      const authed = await invoke<boolean>('cmd_is_provider_authenticated', account).catch(() => false);
      if (!authed) return null;
      return invoke<CommitStatus>('cmd_get_commit_status', { ...account, repoOwner: owner, repoName: name, sha })
        .catch(() => null);
    }
  );

  const issueLinks = () => parseIssueLinks(details()?.message ?? '');
  // Same check as the commit menu: without a recognised hosting remote the link buttons would only fail on click.
  const [remotes] = createResource(() => props.repoId, id => invoke<RemoteInfo[] | null>('cmd_get_remotes', { repoId: id }).catch(() => null));
  const linkReason = () => { const r = remotes(); return (r ? linkUnavailableReason(r, null) : null) ?? undefined; };

  return (
    <ModalFrame
      title={details()?.message_short ?? 'Commit'}
      // No subtitle: the author, date, SHA and file count each have their own row below.
      width={760}
      onClose={props.onClose}
      footer={
        <>
          {/* Quiet actions, Close the only bordered button. No hosting remote: the links are not offered at all (a disabled
              pair only said "unavailable" twice); they wait for the remotes so they do not flash in and out. */}
          <button class="btn-secondary btn-ghost" onClick={() => navigator.clipboard.writeText(props.sha ?? '')}>Copy SHA</button>
          <Show when={remotes.state === 'ready' && !linkReason()}>
            <button class="btn-secondary btn-ghost" disabled={!props.sha} onClick={() => void copyHostingLink(props.repoId, { kind: 'commit', sha: props.sha ?? '' })}>Copy link</button>
            <button class="btn-secondary btn-ghost" disabled={!props.sha} onClick={() => void openHostingLink(props.repoId, { kind: 'commit', sha: props.sha ?? '' })}>Open on the web</button>
          </Show>
          <button class="btn-secondary btn-ghost" disabled={!props.sha} title="Explain this commit with your AI provider" onClick={() => { if (props.sha) explainCommits([props.sha]); }}>Explain with AI</button>
          <button class="btn-secondary" onClick={() => { props.onClose?.(); }}>Close</button>
        </>
      }
    >
      <Show when={details()} fallback={
        <div role={loadError() ? 'alert' : 'status'} style={{ padding: "24px", color: loadError() ? "var(--danger)" : "var(--fg-3)", "font-size": "var(--fs-sm)" }}>
          {result.loading ? 'Loading commit…' : loadError() ? `Could not load this commit: ${loadError()}` : 'No details for this commit.'}
        </div>
      }>
        {(d) => (
          <div class="commit-detail">
            <div class="top">
              <AuthorAvatar name={d().author} email={d().author_email} size={38} />
              <div>
                <div class="who">{d().author}
                  <span style={{ color: "var(--fg-4)", "font-weight": "400" }}> · </span>
                  <span style={{ color: "var(--fg-3)", "font-family": "var(--font-mono)", "font-size": "var(--fs-sm)" }}>{d().author_email}</span>
                </div>
                <div class="when" title={exactDate(d().date)}>{formatDate(d().date)}</div>
                <Show when={commitBody(d().message, d().message_short)}>
                  {(body) => <div class="body-md">{body()}</div>}
                </Show>
                <Show when={ciStatus() != null && ciStatus()!.state !== 'Unknown'}>
                  <CIBadge state={ciStatus()!.state} />
                </Show>
                <Show when={issueLinks().length > 0}>
                  <div style={{ display: "flex", "flex-wrap": "wrap", gap: "4px 8px", "margin-top": "6px" }}>
                    <For each={issueLinks()}>
                      {(link) => (
                        <span style={{ "font-size": "var(--fs-xs)", color: "var(--fg-2)", "font-family": "var(--font-mono)" }}>
                          {link.raw}
                        </span>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            </div>

            <div class="meta-grid">
              <div class="k">Commit</div>
              <div class="v" style={{ "font-family": "var(--font-mono)", "font-size": "var(--fs-xs)" }}>{d().sha}</div>
              <div class="k">{d().parents.length === 1 ? 'Parent' : 'Parents'}</div>
              <div class="v commit-detail-parents">
                <For each={d().parents}>{(p) => <code class="sha-chip" title={p}>{p.slice(0, 7)}</code>}</For>
              </div>
              <div class="k">Signature</div>
              <div class="v"><SignatureBadge repoId={props.repoId} sha={d().sha} showUnsigned plainUnsigned /></div>
            </div>

            <Show when={d().changed_files.length > 0}>
              <div>
                <div style={{ "font-size": "var(--fs-xs)", "font-weight": "600", color: "var(--fg-3)", "margin-bottom": "8px" }}>
                  {d().changed_files.length} {d().changed_files.length === 1 ? 'file' : 'files'}
                </div>
                <div class="files-changed">
                  <For each={d().changed_files}>{(f) => (
                    <div class="row">
                      <span class={`file-status-badge wt-stat-${statusClass(f.status)}`} title={statusTitle(f.status)}>{statusCode(f.status)}</span>
                      <div class="fc-path" title={f.path}>{f.path}</div>
                      <div class="fc-stat">
                        {f.additions > 0 && <span style={{ color: "var(--added)" }}>+{f.additions}</span>}
                        {f.deletions > 0 && <span style={{ color: "var(--removed)" }}>−{f.deletions}</span>}
                      </div>
                      <div class="files-changed-actions">
                        <button class="diff-tool-btn" title="Commits that changed this file"
                          onClick={() => { props.onClose?.(); void openFileView(props.repoId, f.path, 'history'); }}>History</button>
                        <Show when={f.status !== 'Deleted'}>
                          <button class="diff-tool-btn" title="Blame the file as of this commit"
                            onClick={() => { props.onClose?.(); void openFileView(props.repoId, f.path, 'blame', { rev: props.sha ?? undefined }); }}>Blame file</button>
                        </Show>
                      </div>
                    </div>
                  )}</For>
                </div>
              </div>
            </Show>
          </div>
        )}
      </Show>
    </ModalFrame>
  );
}
