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
const counts = new Map<string, { at: number; value: Promise<{ prs: number | null; issues: number | null } | null> }>();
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

function countsFor(remote: RemoteRepoRef): Promise<{ prs: number | null; issues: number | null } | null> {
  const key = repoKey(remote.provider, remote.host, `${remote.owner}/${remote.name}`);
  const hit = counts.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = limit(async () => {
    const authed = await invoke<boolean>('cmd_is_provider_authenticated', accountArgs(remote)).catch(() => false);
    if (!authed) return null;
    // The services' own totals: lists stop at a page, and GitHub's issue list includes pull requests.
    const c = await invoke<{ prs: number | null; issues: number | null }>('cmd_open_counts', { target: repoTarget(remote) });
    return { prs: c.prs, issues: c.issues };
  }).catch(() => null);
  counts.set(key, { at: Date.now(), value });
  return value;
}

function CountCell(props: { row: WorkspaceRow; pick: 'prs' | 'issues' }) {
  const [data] = createResource(() => props.row.repo.path, async (path) => {
    const remote = await remoteForPath(path);
    return remote ? countsFor(remote) : null;
  });
  return (
    <Show when={!data.loading} fallback={<span class="lc-dim">…</span>}>
      <Show when={data()} fallback={<span class="lc-dim rm-na" title="Connect a GitHub or GitLab account in Settings to see counts here">no account</span>}>
        {(c) => {
          const n = c()[props.pick];
          return n === null ? <span class="lc-dim rm-na" title="Not available for this repository">n/a</span> : <span class="mono" classList={{ 'lc-dim': n === 0 }}>{n}</span>;
        }}
      </Show>
    </Show>
  );
}

registerWorkspaceColumn({ id: 'prs', label: 'Pull requests', width: 'minmax(80px, 0.6fr)', render: (row) => <CountCell row={row} pick="prs" /> });
registerWorkspaceColumn({ id: 'issues', label: 'Issues', width: 'minmax(70px, 0.5fr)', render: (row) => <CountCell row={row} pick="issues" /> });
