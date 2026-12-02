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
import { statusCode, statusClass } from '../../utils/fileStatus';
import { errorMessage } from '../../utils/errorHandler';
import { copyHostingLink, openHostingLink } from '../../utils/refActions';
import { SignatureBadge } from '../SignatureBadge';
import { openFileView } from '../../stores/fileViewStore';
import { explainCommits } from '../../actions/aiActions';

/** Message without its subject line, which the modal title already shows; '' when nothing else is left. */
export function commitBody(message: string, subject: string): string {
  const rest = message.startsWith(subject) ? message.slice(subject.length) : message;
  return rest.trim();
}

function CIBadge(props: { state: StatusState }) {
  const colors: Record<StatusState, string> = {
    Success: 'bg-green-700 text-green-200',
    Failure: 'bg-red-700 text-red-200',
    Pending: 'bg-yellow-700 text-yellow-200',
    Unknown: 'bg-gray-700 text-gray-400',
  };
  const labels: Record<StatusState, string> = {
    Success: '✓ CI passing',
    Failure: '✗ CI failing',
    Pending: '◌ CI pending',
    Unknown: '',
  };
  return (
    <Show when={props.state !== 'Unknown'}>
      <span class={`text-xs px-2 py-0.5 rounded font-medium ${colors[props.state]}`}>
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

  return (
    <ModalFrame
      title={details()?.message_short ?? 'Commit'}
      subtitle={props.sha?.slice(0, 12)}
      width={760}
      onClose={props.onClose}
      footer={
        <>
          <button class="btn-secondary" onClick={() => navigator.clipboard.writeText(props.sha ?? '')}>Copy SHA</button>
          <button class="btn-secondary" disabled={!props.sha} onClick={() => void copyHostingLink(props.repoId, { kind: 'commit', sha: props.sha ?? '' })}>Copy link</button>
          <button class="btn-secondary" disabled={!props.sha} onClick={() => void openHostingLink(props.repoId, { kind: 'commit', sha: props.sha ?? '' })}>Open on the web</button>
          <button class="btn-secondary" disabled={!props.sha} title="Explain this commit with your AI provider" onClick={() => { if (props.sha) explainCommits([props.sha]); }}>Explain with AI</button>
          <button class="btn-secondary" onClick={() => { props.onClose?.(); }}>Close</button>
        </>
      }
    >
      <Show when={details()} fallback={
        <div role={loadError() ? 'alert' : undefined} style={{ padding: "24px", color: loadError() ? "var(--removed)" : "var(--fg-4)", "font-family": "var(--font-mono)", "font-size": "11px" }}>
          {result.loading ? 'Loading…' : loadError() ? `Error: ${loadError()}` : 'No details.'}
        </div>
      }>
        {(d) => (
          <div class="commit-detail">
            <div class="top">
              <AuthorAvatar name={d().author} email={d().author_email} size={38} />
              <div>
                <div class="who">{d().author}
                  <span style={{ color: "var(--fg-4)", "font-weight": "400" }}> · </span>
                  <span style={{ color: "var(--fg-3)", "font-family": "var(--font-mono)", "font-size": "11.5px" }}>{d().author_email}</span>
                </div>
                <div class="when" title={exactDate(d().date)}>{formatDate(d().date)}</div>
                <Show when={commitBody(d().message, d().message_short)}>
                  {(body) => <div class="body-md">{body()}</div>}
                </Show>
                <Show when={ciStatus() != null && ciStatus()!.state !== 'Unknown'}>
                  <CIBadge state={ciStatus()!.state} />
                </Show>
                <Show when={issueLinks().length > 0}>
                  <div class="flex flex-wrap gap-1 mt-1">
                    <For each={issueLinks()}>
                      {(link) => (
                        <span class="text-blue-400 text-xs bg-blue-950 px-1.5 py-0.5 rounded">
                          {link.raw}
                        </span>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            </div>

            <div class="meta-grid">
              <div class="k">commit</div>
              <div class="v" style={{ "font-family": "var(--font-mono)", "font-size": "11px" }}>{d().sha}</div>
              <div class="k">parents</div>
              <div class="v">{d().parents.join(', ')}</div>
              <div class="k">signature</div>
              <div class="v"><SignatureBadge repoId={props.repoId} sha={d().sha} showUnsigned plainUnsigned /></div>
            </div>

            <Show when={d().changed_files.length > 0}>
              <div>
                <div style={{ "font-size": "10px", "font-weight": "600", "letter-spacing": ".08em", "text-transform": "uppercase", color: "var(--fg-4)", "margin-bottom": "8px" }}>
                  {d().changed_files.length} {d().changed_files.length === 1 ? 'file' : 'files'} changed
                </div>
                <div class="files-changed">
                  <For each={d().changed_files}>{(f) => (
                    <div class="row">
                      <div class={`stat ${statusClass(f.status)}`}>{statusCode(f.status)}</div>
                      <div>{f.path}</div>
                      <div style={{ display: "inline-flex", gap: "4px", "font-size": "11px" }}>
                        {f.additions > 0 && <span style={{ color: "var(--add)" }}>+{f.additions}</span>}
                        {f.deletions > 0 && <span style={{ color: "var(--rem)" }}>−{f.deletions}</span>}
                      </div>
                      <div class="files-changed-actions">
                        <button class="diff-tool-btn" title="Commits that changed this file"
                          onClick={() => { props.onClose?.(); void openFileView(props.repoId, f.path, 'history'); }}>History</button>
                        <Show when={f.status !== 'Deleted'}>
                          <button class="diff-tool-btn" title="Blame the file as of this commit"
                            onClick={() => { props.onClose?.(); void openFileView(props.repoId, f.path, 'blame', { rev: props.sha ?? undefined }); }}>Blame</button>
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
