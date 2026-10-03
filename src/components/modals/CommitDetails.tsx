import type { JSX } from 'solid-js';
import { createResource, Show, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './ModalFrame';
import { Avatar } from '../../icons';
import type { CommitDetailsInfo, CommitStatus } from '../../types';
import type { StatusState } from '../../types';
import { parseIssueLinks } from '../../utils/issueLinks';
import { parseRemoteUrl } from '../../utils/shellUtils';
import { statusCode, statusClass } from '../../utils/fileStatus';
import { errorMessage } from '../../utils/errorHandler';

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
      let provider: string = 'github';
      let owner = props.repoOwner;
      let name = props.repoName;
      if (!owner || !name) {
        const remotes = await invoke<[string, string][]>('cmd_list_remotes', { repoId }).catch(() => []);
        const origin = remotes.find(([n]) => n === 'origin') ?? remotes[0];
        const hosted = origin ? parseRemoteUrl(origin[1]) : null;
        if (!hosted) return null;
        provider = hosted.provider; owner = hosted.owner; name = hosted.name;
      }
      const authed = await invoke<boolean>('cmd_is_provider_authenticated', { provider }).catch(() => false);
      if (!authed) return null;
      return invoke<CommitStatus>('cmd_get_commit_status', { provider, repoOwner: owner, repoName: name, sha })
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
          <button class="btn-primary" onClick={() => { props.onClose?.(); }}>Close</button>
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
              <Avatar name={d().author} col={1} size={38}/>
              <div>
                <div class="who">{d().author}
                  <span style={{ color: "var(--fg-4)", "font-weight": "400" }}> · </span>
                  <span style={{ color: "var(--fg-3)", "font-family": "var(--font-mono)", "font-size": "11.5px" }}>{d().author_email}</span>
                </div>
                <div class="when">{new Date(d().date * 1000).toLocaleString('en', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>
                <Show when={d().message !== d().message_short}>
                  <div class="body-md">{d().message}</div>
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
            </div>

            <Show when={d().changed_files.length > 0}>
              <div>
                <div style={{ "font-size": "10px", "font-weight": "600", "letter-spacing": ".08em", "text-transform": "uppercase", color: "var(--fg-4)", "margin-bottom": "8px" }}>
                  {d().changed_files.length} files changed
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
                      <div/>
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
