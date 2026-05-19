import { Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { getActiveRepo, bisect } from '../stores/repoStore';
import { recentAction, terminalOpen, setTerminalOpen } from '../stores/appStore';

function formatLastFetch(ts: number | null | undefined): string {
  if (!ts) return '—';
  const diff = Math.floor(Date.now() / 1000 - ts);
  if (diff < 60)    return 'just now';
  if (diff < 3600)  return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export function StatusBar(): JSX.Element {
  const repo   = () => getActiveRepo();
  const ahead  = () => repo()?.ahead  ?? 0;
  const behind = () => repo()?.behind ?? 0;
  const synced = () => ahead() === 0 && behind() === 0;

  return (
    <div class="statusbar">
      <Show when={repo()} fallback={
        <span class="sb-mono sb-muted">No repository open</span>
      }>
        <>
          <span class="sb-dot" classList={{ dirty: !!repo()?.is_dirty }} />
          <span class="sb-mono" style="color:var(--fg-2)">{repo()?.branch}</span>
          <span class="sb-sep">·</span>
          <span class="sb-mono" style={ahead() > 0 ? 'color:var(--accent)' : 'color:var(--fg-4)'}>↑{ahead()}</span>
          <span class="sb-mono" style={behind() > 0 ? 'color:var(--fix)' : 'color:var(--fg-4)'}>↓{behind()}</span>
          <Show when={repo()?.is_dirty}>
            <>
              <span class="sb-sep">·</span>
              <span class="sb-mono" style="color:var(--fix)">
                {repo()!.staged_count > 0 ? `${repo()!.staged_count} staged` : ''}
                {repo()!.staged_count > 0 && repo()!.unstaged_count > 0 ? ', ' : ''}
                {repo()!.unstaged_count > 0 ? `${repo()!.unstaged_count} modified` : ''}
              </span>
            </>
          </Show>
          <Show when={bisect().active}>
            <>
              <span class="sb-sep">·</span>
              <span class="sb-mono" style="color:var(--accent-2)">bisecting</span>
            </>
          </Show>
        </>
      </Show>

      <div class="sb-spacer" />

      <Show when={recentAction()}>
        <span class="sb-toast">
          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="var(--accent-2)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 8l4 4 6-7"/>
          </svg>
          {recentAction()}
        </span>
        <span class="sb-sep">·</span>
      </Show>

      <span class="sb-mono sb-muted">last fetch · {formatLastFetch(repo()?.last_fetch)}</span>

      <span class="sb-sep">·</span>
      <span class="sb-mono sb-muted" style="display:inline-flex;align-items:center;gap:5px">
        <span style={`width:7px;height:7px;border-radius:50%;background:${synced() ? 'var(--feat)' : 'var(--fix)'};display:inline-block;flex-shrink:0`} />
        {synced() ? 'synced' : behind() > 0 ? `${behind()} to pull` : `${ahead()} to push`}
      </span>

      <button
        class="sb-terminal-toggle"
        classList={{ active: terminalOpen() }}
        onClick={() => setTerminalOpen(v => !v)}
        title="Toggle terminal (⌘`)"
      >
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <rect x="2" y="3" width="12" height="10" rx="1" stroke="currentColor"/>
          <path d="m5 7 2 1.5L5 10M9 10.5h2.5"/>
        </svg>
        terminal
      </button>
    </div>
  );
}
