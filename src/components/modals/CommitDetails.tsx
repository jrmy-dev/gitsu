import type { JSX } from 'solid-js';
import { createResource, Show, For } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { Icon, Avatar } from '../../icons';
import type { CommitDetailsInfo, FileStatusKind, CommitStatus } from '../../types';
import type { StatusState } from '../../types';
import { parseIssueLinks } from '../../utils/issueLinks';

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

function fileStatLabel(status: FileStatusKind): string {
  if (status === 'Added') return 'A';
  if (status === 'Deleted') return 'D';
  if (typeof status === 'object' && 'Renamed' in status) return 'R';
  return 'M';
}

export function CommitDetails(props: {
  sha: string | null;
  repoId: string;
  onClose: () => void;
  repoOwner?: string;
  repoName?: string;
}): JSX.Element {
  const [details] = createResource(
    () => props.sha && props.repoId ? { sha: props.sha, repoId: props.repoId } : null,
    async (p) => invoke<CommitDetailsInfo>('cmd_get_commit_details', { repoId: p.repoId, sha: p.sha })
  );

  const [ciStatus] = createResource<CommitStatus | null, string>(
    () => props.sha ?? undefined,
    (sha: string) =>
      props.repoOwner && props.repoName
        ? invoke<CommitStatus>('cmd_get_commit_status', {
            provider: 'github',
            repoOwner: props.repoOwner,
            repoName: props.repoName,
            sha,
          }).catch(() => null)
        : Promise.resolve(null)
  );

  const issueLinks = () => parseIssueLinks(details()?.message ?? '');

  return (
    <div class="scrim" onClick={props.onClose}>
      <div class="modal" style={{ width: "760px", "max-height": "84vh" }} onClick={e => e.stopPropagation()}>
        <div class="head">
          <div>
            <h2>{details()?.message_short ?? 'Loading…'}</h2>
            <div class="sub" style={{ "font-family": "var(--font-mono)", "font-size": "11px" }}>{props.sha}</div>
          </div>
          <button class="x" onClick={props.onClose}>{Icon.cross(13)}</button>
        </div>
        <div class="body">
          <Show when={details()} fallback={
            <div style={{ padding: "24px", color: details.error ? "var(--rem)" : "var(--fg-3)", "font-family": "var(--font-mono)", "font-size": "11px" }}>
              {details.loading ? 'Loading…' : details.error ? `Error: ${String(details.error)}` : 'No details.'}
            </div>
          }>
            {(d) => (
              <div class="commit-detail">
                <div class="top">
                  <Avatar name={d().author} col={1} size={38}/>
                  <div>
                    <div class="who">{d().author}
                      <span style={{ color: "var(--fg-3)", "font-weight": "400" }}> · </span>
                      <span style={{ color: "var(--fg-2)", "font-family": "var(--font-mono)", "font-size": "11.5px" }}>{d().author_email}</span>
                    </div>
                    <div class="when">{new Date(d().date * 1000).toLocaleString()}</div>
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
                    <div style={{ "font-size": "10px", "font-weight": "600", "letter-spacing": ".08em", "text-transform": "uppercase", color: "var(--fg-3)", "margin-bottom": "8px" }}>
                      {d().changed_files.length} files changed
                    </div>
                    <div class="files-changed">
                      <For each={d().changed_files}>{(f) => (
                        <div class="row">
                          <div class={`stat ${fileStatLabel(f.status)}`}>{fileStatLabel(f.status)}</div>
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
        </div>
        <div class="foot">
          <button class="btn ghost" onClick={() => navigator.clipboard.writeText(props.sha ?? '')}>Copy SHA</button>
          <div class="spacer"/>
          <button class="btn primary" onClick={props.onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
