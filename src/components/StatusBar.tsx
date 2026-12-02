import { Show, createMemo, createResource, createSignal, onCleanup, onMount } from 'solid-js';
import { branchLabel, isDetachedBranch } from '../utils/refNames';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { getActiveRepo, bisect, repoVersion } from '../stores/repoStore';
import { recentAction, terminalOpen, setTerminalOpen, openModal } from '../stores/appStore';
import { formatRelativeSecs, repoStateLabel } from '../utils/shellUtils';
import { shortcutHint } from '../shortcuts';
import { busyOp, runPull, runPush } from '../gitActions';
import { TaskIndicator } from './TaskIndicator';
import { DEFAULT_ZOOM, resetZoom, zoom } from '../stores/zoomStore';
import { activityOpen, setActivityOpen } from '../stores/activityStore';
import { ConflictPredictionIndicator } from './ConflictPredictionIndicator';
import { launchItems, launchState, startLaunchSummary } from '../hosting/launchpad';
import { launchCounts, launchCountsLabel } from '../utils/launchpadExtras';
import { changeSummary } from './graph/graphModel';

export function StatusBar(): JSX.Element {
  const repo   = () => getActiveRepo();
  const ahead  = () => repo()?.ahead  ?? 0;
  const behind = () => repo()?.behind ?? 0;
  const synced = () => ahead() === 0 && behind() === 0;

  // Re-render "x minutes ago" without waiting for a repo change.
  const [now, setNow] = createSignal(Date.now() / 1000);
  const tick = setInterval(() => setNow(Date.now() / 1000), 30_000);
  onMount(startLaunchSummary);
  const launchLabel = createMemo(() => launchCountsLabel(launchCounts(launchItems() ?? [], launchState(), now())));
  onCleanup(() => clearInterval(tick));

  // Re-read on every repo change so merge / rebase / cherry-pick / bisect in progress show up.
  const [opState] = createResource(
    () => {
      const r = repo();
      return r ? { id: r.id, v: repoVersion(), branch: r.branch, dirty: r.is_dirty } : undefined;
    },
    ({ id }) => invoke<string>('cmd_get_operation_state', { repoId: id }).catch(() => null),
  );

  const stateLabel = (): string | null => {
    const r = repo();
    if (!r) return null;
    const label = repoStateLabel(opState.latest);
    if (label) return label;
    return bisect().active ? 'bisecting' : null;
  };

  // Uncommitted changes are a normal state (neutral colour); only conflicts are alarming.
  const changes = () => {
    const r = repo();
    if (!r) return '';
    return changeSummary({ staged: r.staged_count, unstaged: r.unstaged_count, untracked: r.untracked_count });
  };
  const conflicted = () => repo()?.conflicted_count ?? 0;
  const syncBusy = () => busyOp() !== null;
  const [version] = createResource(() => getVersion().catch(() => null));

  return (
    <div class="statusbar">
      <Show when={repo()?.missing ? undefined : repo()} fallback={
        <span class="sb-mono sb-muted">{repo()?.missing ? `${repo()!.name} — folder not found` : 'No repository open'}</span>
      }>
        {(r) => (
          <>
            <span class="sb-dot" classList={{ dirty: r().is_dirty }} title={r().is_dirty ? 'Uncommitted changes' : 'Working tree clean'} />
            <span class="sb-mono sb-branch" title="Current branch">{branchLabel(r().branch, stateLabel())}</span>
            <span class="sb-sep">·</span>
            <button
              class="sb-mono sb-sync-btn"
              classList={{ 'sb-ahead': ahead() > 0, 'sb-muted': ahead() === 0 }}
              title={ahead() > 0 ? `Push ${ahead()} commit${ahead() === 1 ? '' : 's'}` : 'Nothing to push'}
              aria-label={ahead() > 0 ? `Push ${ahead()} commit${ahead() === 1 ? '' : 's'}` : 'Nothing to push'}
              disabled={ahead() === 0 || syncBusy()}
              onClick={() => { void runPush(); }}
            >↑{ahead()}</button>
            <button
              class="sb-mono sb-sync-btn"
              classList={{ 'sb-behind': behind() > 0, 'sb-muted': behind() === 0 }}
              title={behind() > 0 ? `Pull ${behind()} commit${behind() === 1 ? '' : 's'}` : 'Nothing to pull'}
              aria-label={behind() > 0 ? `Pull ${behind()} commit${behind() === 1 ? '' : 's'}` : 'Nothing to pull'}
              disabled={behind() === 0 || syncBusy()}
              onClick={() => { void runPull(); }}
            >↓{behind()}</button>
            <Show when={changes()}>
              <span class="sb-sep">·</span>
              <span class="sb-mono sb-changes">{changes()}</span>
            </Show>
            <Show when={conflicted() > 0}>
              <span class="sb-sep">·</span>
              <span class="sb-mono sb-conflicted">{conflicted()} conflicted</span>
            </Show>
            <Show when={isDetachedBranch(r().branch) ? null : stateLabel()}>
              {(label) => (
                <>
                  <span class="sb-sep">·</span>
                  <span class="sb-mono sb-state">{label()}</span>
                </>
              )}
            </Show>
            <ConflictPredictionIndicator />
          </>
        )}
      </Show>

      <div class="sb-spacer" />

      <TaskIndicator />

      <Show when={recentAction()}>
        <span class="sb-toast">
          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="var(--accent-2)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 8l4 4 6-7"/>
          </svg>
          {recentAction()}
        </span>
        <span class="sb-sep">·</span>
      </Show>

      <Show when={repo() && !repo()!.missing}>
        <span class="sb-mono sb-muted" title="Last fetch from remote">last fetch · {formatRelativeSecs(repo()?.last_fetch, now())}</span>
        <span class="sb-sep">·</span>
        <span class="sb-mono sb-muted sb-sync">
          <span class="sb-sync-dot" classList={{ synced: synced() }} />
          {synced() ? 'synced' : [behind() > 0 ? `${behind()} to pull` : '', ahead() > 0 ? `${ahead()} to push` : ''].filter(Boolean).join(', ')}
        </span>
      </Show>

      <Show when={zoom() !== DEFAULT_ZOOM}>
        <button
          class="sb-terminal-toggle sb-zoom"
          onClick={resetZoom}
          title={`Zoom ${zoom()}% — click to reset (${shortcutHint('zoomReset')})`}
          aria-label={`Zoom ${zoom()} percent, reset to 100`}
        >{zoom()}%</button>
      </Show>
      <Show when={launchLabel()}>
        {(label) => (
          <button class="sb-terminal-toggle" onClick={() => openModal('launchpad')} title="Open Launchpad" aria-label={`Launchpad: ${label()}`}>
            {label()}
          </button>
        )}
      </Show>
      <button
        class="sb-terminal-toggle"
        classList={{ active: activityOpen() }}
        aria-pressed={activityOpen()}
        onClick={() => setActivityOpen(v => !v)}
        title={`Activity log: operations, Git commands and hooks${shortcutHint('activityLog') ? ` (${shortcutHint('activityLog')})` : ''}`}
      >
        Activity
      </button>
      <button
        class="sb-terminal-toggle"
        classList={{ active: terminalOpen() }}
        aria-pressed={terminalOpen()}
        onClick={() => setTerminalOpen(v => !v)}
        title={`Toggle terminal (${shortcutHint('terminal')})`}
      >
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <rect x="2" y="3" width="12" height="10" rx="1" stroke="currentColor"/>
          <path d="m5 7 2 1.5L5 10M9 10.5h2.5"/>
        </svg>
        Terminal
      </button>
      <Show when={version()}>
        {(v) => (
          <button
            class="sb-version"
            onClick={() => openModal('whats-new')}
            title={`Gitsu ${v()} — what's new`}
            aria-label={`Gitsu version ${v()}, show what's new`}
          >v{v()}</button>
        )}
      </Show>
    </div>
  );
}
