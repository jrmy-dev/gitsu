// "Pull requests" and "Issues" columns of the workspace overview: open counts per repository,
// loaded lazily (a few requests at a time) and cached for the session.
import { createResource, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { registerWorkspaceColumn, type WorkspaceRow } from '../components/workspaceColumns';
import { ensureProviderHosts } from '../stores/hostingStore';
import { accountArgs, parseRemoteUrl, type RemoteRepoRef } from '../utils/shellUtils';
import { createLimiter, repoKey, repoTarget } from '../utils/hosting';

const limit = createLimiter(3);
const remotes = new Map<string, Promise<RemoteRepoRef | null>>();
const counts = new Map<string, { at: number; value: Promise<CountsResult> }>();
const TTL_MS = 5 * 60 * 1000;

function remoteForPath(path: string): Promise<RemoteRepoRef | null> {
  let p = remotes.get(path);
  if (!p) {
    p = (async () => {
      await ensureProviderHosts();
      const [found] = await invoke<{ path: string; remotes: [string, string][] }[]>('cmd_remotes_by_path', { paths: [path] }).catch(() => []);
      const ordered = [...(found?.remotes ?? [])].sort(([a], [b]) => (a === 'origin' ? -1 : b === 'origin' ? 1 : 0));
      for (const [, url] of ordered) {
        const r = parseRemoteUrl(url);
        if (r) return r;
      }
      return null;
    })();
    remotes.set(path, p);
  }
  return p;
}

type CountsResult = { kind: 'ok'; prs: number | null; issues: number | null } | { kind: 'no-remote' } | { kind: 'unauth' } | { kind: 'error' };

function countsFor(remote: RemoteRepoRef): Promise<CountsResult> {
  const key = repoKey(remote.provider, remote.host, `${remote.owner}/${remote.name}`);
  const hit = counts.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = limit(async (): Promise<CountsResult> => {
    const authed = await invoke<boolean>('cmd_is_provider_authenticated', accountArgs(remote)).catch(() => false);
    if (!authed) return { kind: 'unauth' };
    // The services' own totals: lists stop at a page, and GitHub's issue list includes pull requests.
    const c = await invoke<{ prs: number | null; issues: number | null }>('cmd_open_counts', { target: repoTarget(remote) });
    return { kind: 'ok', prs: c.prs, issues: c.issues };
  }).catch((): CountsResult => ({ kind: 'error' }));
  counts.set(key, { at: Date.now(), value });
  return value;
}

function CountCell(props: { row: WorkspaceRow; pick: 'prs' | 'issues' }) {
  // "No account" only when there is a hosted remote to connect to; no hosted remote reads as nothing to count.
  const [data] = createResource(() => props.row.repo.path, async (path): Promise<CountsResult> => {
    const remote = await remoteForPath(path);
    return remote ? countsFor(remote) : { kind: 'no-remote' };
  });
  return (
    <Show when={!data.loading && data()} keyed fallback={<span class="lc-dim">…</span>}>
      {(c) => {
        if (c.kind === 'no-remote') return <span class="lc-dim rm-na" title="No GitHub, GitLab or Bitbucket remote">—</span>;
        if (c.kind === 'unauth') return <span class="lc-dim rm-na" title="Connect your account in Settings › Accounts to see counts">no account</span>;
        if (c.kind === 'error') return <span class="lc-dim rm-na" title="The service did not answer">n/a</span>;
        const n = c[props.pick];
        return n === null ? <span class="lc-dim rm-na" title="Not available for this repository">n/a</span> : <span class="mono" classList={{ 'lc-dim': n === 0 }}>{n}</span>;
      }}
    </Show>
  );
}

// A workspace with no hosted repository has nothing to count: both columns stay out of its table.
const anyHosted = async (paths: string[]) => (await Promise.all(paths.map(remoteForPath))).some(Boolean);

registerWorkspaceColumn({ id: 'prs', label: 'Pull requests', width: 'minmax(80px, 0.6fr)', render: (row) => <CountCell row={row} pick="prs" />, shownFor: anyHosted });
registerWorkspaceColumn({ id: 'issues', label: 'Issues', width: 'minmax(70px, 0.5fr)', render: (row) => <CountCell row={row} pick="issues" />, shownFor: anyHosted });
