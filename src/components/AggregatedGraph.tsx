import { createSignal, createEffect, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
// workspaceStore removed — stubs until workspace feature is reimplemented
const activeWorkspaceId = () => null as string | null;
const activeWorkspace = () => null as { name: string; repos: { path: string }[] } | null;
import { showToast } from './Toast';
import type { AggregatedCommit } from '../types';

function relativeTime(epochSecs: number): string {
  const diff = Math.floor(Date.now() / 1000) - epochSecs;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export function AggregatedGraph(props: { onRepoSelect?: (repoPath: string) => void }) {
  const [commits, setCommits] = createSignal<AggregatedCommit[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [filterRepo, setFilterRepo] = createSignal<string>('all');
  const [sortBy, setSortBy] = createSignal<'date' | 'repo'>('date');

  createEffect(async () => {
    const wsId = activeWorkspaceId();
    if (!wsId) { setCommits([]); return; }
    setLoading(true);
    try {
      const result = await invoke<AggregatedCommit[]>('cmd_get_aggregated_commits', {
        workspaceId: wsId,
        limit: 200,
      });
      setCommits(result);
    } catch (e: unknown) {
      showToast(String(e), 'error');
    } finally {
      setLoading(false);
    }
  });

  const repoList = () => {
    const seen = new Set<string>();
    return commits().filter(c => {
      if (seen.has(c.repo_path)) return false;
      seen.add(c.repo_path);
      return true;
    });
  };

  const displayed = () => {
    let list = commits();
    const f = filterRepo();
    if (f !== 'all') list = list.filter(c => c.repo_path === f);
    if (sortBy() === 'repo') list = [...list].sort((a, b) => a.repo_name.localeCompare(b.repo_name) || b.commit.date - a.commit.date);
    return list;
  };

  return (
    <div style={{ display: 'flex', "flex-direction": 'column', height: '100%', background: 'var(--bg)', "min-height": 0 }}>
      {/* Toolbar */}
      <div style={{ display: 'flex', "align-items": 'center', gap: '8px', padding: '6px 12px', background: 'var(--bg-2)', "border-bottom": '1px solid var(--border-strong)', "flex-shrink": 0 }}>
        <span style={{ "font-size": '10px', "font-weight": 600, "letter-spacing": '0.08em', "text-transform": 'uppercase', color: 'var(--fg-4)' }}>
          {activeWorkspace()?.name ?? 'Workspace'}
        </span>

        <div style={{ "margin-left": '8px' }}>
          <select
            class="select"
            style={{ padding: '2px 6px', "font-size": '11.5px' }}
            value={filterRepo()}
            onChange={e => setFilterRepo(e.currentTarget.value)}
          >
            <option value="all">All repos</option>
            <For each={repoList()}>{(c) => (
              <option value={c.repo_path}>{c.repo_name}</option>
            )}</For>
          </select>
        </div>

        <div class="seg">
          <button class={sortBy() === 'date' ? 'on' : ''} onClick={() => setSortBy('date')}>Date</button>
          <button class={sortBy() === 'repo' ? 'on' : ''} onClick={() => setSortBy('repo')}>Repo</button>
        </div>

        <span style={{ "margin-left": 'auto', "font-family": 'var(--font-mono)', "font-size": '11px', color: 'var(--fg-3)' }}>
          {displayed().length} commits
        </span>
      </div>

      {/* Commit list */}
      <div style={{ flex: 1, "overflow-y": 'auto', "min-height": 0 }}>
        <Show when={loading()}>
          <div style={{ padding: '24px', color: 'var(--fg-4)', "font-size": '12px', "text-align": 'center' }}>
            Loading commits…
          </div>
        </Show>

        <Show when={!loading() && displayed().length === 0}>
          <div style={{ padding: '40px', color: 'var(--fg-4)', "font-size": '12px', "text-align": 'center' }}>
            <Show when={(activeWorkspace()?.repos.length ?? 0) === 0} fallback="No commits found">
              No repos in this workspace yet — open the Workspace manager to add some
            </Show>
          </div>
        </Show>

        <For each={displayed()}>{(item) => (
          <div
            style={{
              display: 'grid',
              "grid-template-columns": '3px 80px 1fr 130px 76px',
              "align-items": 'center',
              height: 'var(--row-h)',
              "border-bottom": '1px solid oklch(0.22 0.005 60 / 0.5)',
              cursor: 'default',
              background: 'var(--bg)',
            }}
            onClick={() => props.onRepoSelect?.(item.repo_path)}
            class="graph-row"
          >
            {/* Color stripe */}
            <div style={{ height: '100%', background: item.repo_color, opacity: 0.8 }}/>

            {/* Repo badge */}
            <div style={{ padding: '0 8px', overflow: 'hidden' }}>
              <span style={{
                display: 'inline-flex', "align-items": 'center',
                "font-family": 'var(--font-mono)', "font-size": '10px', "font-weight": 600,
                background: 'var(--bg-2)', border: '1px solid var(--border-strong)',
                "border-radius": '3px', padding: '1px 5px', color: 'var(--fg-2)',
                overflow: 'hidden', "text-overflow": 'ellipsis', "white-space": 'nowrap',
                "max-width": '100%',
              }}>
                {item.repo_name}
              </span>
            </div>

            {/* Message */}
            <div style={{ padding: '0 8px', overflow: 'hidden', "text-overflow": 'ellipsis', "white-space": 'nowrap', "font-size": '12.5px', color: 'var(--fg)', "font-weight": 450 }}>
              {item.commit.message_short}
            </div>

            {/* Author */}
            <div style={{ padding: '0 8px', overflow: 'hidden', "text-overflow": 'ellipsis', "white-space": 'nowrap', "font-size": '11.5px', color: 'var(--fg-3)' }}>
              {item.commit.author}
            </div>

            {/* Date */}
            <div style={{ padding: '0 8px', "font-family": 'var(--font-mono)', "font-size": '11px', color: 'var(--fg-4)', "text-align": 'right' }}>
              {relativeTime(item.commit.date)}
            </div>
          </div>
        )}</For>
      </div>
    </div>
  );
}
