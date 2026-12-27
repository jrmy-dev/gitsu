import { Show, createMemo, createResource, createSignal, onCleanup, onMount } from 'solid-js';
import { branchLabel, isDetachedBranch } from '../utils/refNames';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { getActiveRepo, bisect, repoVersion, unreadableRepoId } from '../stores/repoStore';
import { recentAction, terminalOpen, setTerminalOpen, openModal } from '../stores/appStore';
import { formatRelativeSecs, repoStateLabel } from '../utils/shellUtils';
import { shortcutHint } from '../shortcuts';
import { busyOp, runPull, runPush } from '../gitActions';
import { TaskIndicator } from './TaskIndicator';
import { DEFAULT_ZOOM, effectiveScale, interfaceScale, resetZoom, zoom } from '../stores/zoomStore';
import { activityOpen, setActivityOpen } from '../stores/activityStore';
import { ConflictPredictionIndicator } from './ConflictPredictionIndicator';
import { launchItems, launchState, startLaunchSummary } from '../hosting/launchpad';
import { launchCounts, launchCountsLabel } from '../utils/launchpadExtras';
import { changeSummary } from './graph/graphModel';
import { headUpstream } from '../stores/headStore';
import { activeRemotes } from '../stores/remotesStore';
import { Icon } from '../icons';

export function StatusBar(): JSX.Element {
  const repo   = () => getActiveRepo();
  const ahead  = () => repo()?.ahead  ?? 0;
  const behind = () => repo()?.behind ?? 0;
  const synced = () => ahead() === 0 && behind() === 0;

  // ↑/↓ and "Up to date" only mean something when HEAD tracks a remote branch.
  /** undefined while unknown (loading, failed or another repo's answer), null without an upstream. */
  const upstream = headUpstream;
  // Without a remote, "No upstream" and "Never fetched" describe nothing that can be fixed by pushing or fetching.
  const noRemote = () => activeRemotes()?.length === 0;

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
  const sentence = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}`;

  // Uncommitted changes are a normal state (neutral colour); only conflicts are alarming.
  const changes = () => {
    const r = repo();
    if (!r) return '';
    return changeSummary({ staged: r.staged_count, unstaged: r.unstaged_count, untracked: r.untracked_count });
  };
  const conflicted = () => repo()?.conflicted_count ?? 0;
  const syncBusy = () => busyOp() !== null;
  // A repository Gitsu cannot read has no working tree, counts or fetch time to report: those were stale or zero.
  const unreadable = () => !!repo() && unreadableRepoId() === repo()!.id;
  const [version] = createResource(() => getVersion().catch(() => null));

  return (
    <div class="statusbar">
      <Show when={repo()?.missing ? undefined : repo()} fallback={
        // Empty with no repository or a missing folder: the welcome screen, or the tab pill and the main view, already say so.
        <span class="sb-mono sb-muted" />
      }>
        {(r) => (
          <>
            <span class="sb-mono sb-branch" title="Current branch">{branchLabel(r().branch, stateLabel())}</span>
            <Show when={!unreadable()}>
            <Show when={!noRemote()} fallback={
              <>
                <span class="sb-sep">·</span>
                <span class="sb-muted sb-no-upstream" title="Add a remote to push and fetch">No remote</span>
              </>
            }>
              {/* A detached HEAD has no branch to track: "No upstream" would ask for a fix that does not apply. */}
              <Show when={upstream() !== null || isDetachedBranch(r().branch)} fallback={
                <>
                  <span class="sb-sep">·</span>
                  <span class="sb-muted sb-no-upstream" title="This branch does not track a remote branch">No upstream</span>
                </>
              }>
                {/* Only a count to act on is shown: "Up to date" on the right covers zero. */}
                <Show when={ahead() > 0 || behind() > 0}><span class="sb-sep">·</span></Show>
                <Show when={ahead() > 0}>
                  <button
                    class="sb-mono sb-sync-btn sb-ahead"
                    title={`Push ${ahead()} commit${ahead() === 1 ? '' : 's'}`}
                    aria-label={`Push ${ahead()} commit${ahead() === 1 ? '' : 's'}`}
                    disabled={syncBusy()}
                    onClick={() => { void runPush(); }}
                  >↑{ahead()}</button>
                </Show>
                <Show when={behind() > 0}>
                  <button
                    class="sb-mono sb-sync-btn sb-behind"
                    title={`Pull ${behind()} commit${behind() === 1 ? '' : 's'}`}
                    aria-label={`Pull ${behind()} commit${behind() === 1 ? '' : 's'}`}
                    disabled={syncBusy()}
                    onClick={() => { void runPull(); }}
                  >↓{behind()}</button>
                </Show>
              </Show>
            </Show>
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
                  <span class="sb-mono sb-state">{sentence(label())}</span>
                </>
              )}
            </Show>
            <ConflictPredictionIndicator />
            </Show>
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

      <Show when={repo() && !repo()!.missing && !noRemote() && !unreadable()}>
        <span class="sb-mono sb-muted" title="Last fetch from remote">{repo()?.last_fetch ? `Fetched ${formatRelativeSecs(repo()?.last_fetch, now())}` : 'Never fetched'}</span>
        {/* The ↑/↓ buttons already carry the counts: the right side only says when there is nothing to do,
            and only once a fetch could tell (before it, the upstream may well be ahead). */}
        <Show when={upstream() && synced() && repo()?.last_fetch}>
          <span class="sb-sep">·</span>
          <span class="sb-mono sb-muted sb-sync">Up to date</span>
        </Show>
      </Show>

      {/* What the user sees is scale × zoom; the click resets the Ctrl zoom, or opens the scale setting when only that is set. */}
      <Show when={effectiveScale() !== 100}>
        <button
          class="sb-terminal-toggle sb-zoom"
          onClick={() => zoom() !== DEFAULT_ZOOM ? resetZoom() : openModal('settings', 'appearance')}
          title={zoom() !== DEFAULT_ZOOM
            ? `Interface scale ${interfaceScale()}% × zoom ${zoom()}%: click to reset the zoom (${shortcutHint('zoomReset')})`
            : `Interface scale ${interfaceScale()}%: click to change it in Settings`}
          aria-label={zoom() !== DEFAULT_ZOOM
            ? `Scale ${effectiveScale()} percent, reset the zoom to 100`
            : `Interface scale ${interfaceScale()} percent, open Appearance settings`}
        >{effectiveScale()}%</button>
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
        {Icon.activity(11)}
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
            title={`Gitsu ${v()}: what's new`}
            aria-label={`Gitsu version ${v()}, show what's new`}
          >v{v()}</button>
        )}
      </Show>
    </div>
  );
}
