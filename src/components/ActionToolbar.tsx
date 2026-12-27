import { createSignal, For, Show, onCleanup, onMount } from 'solid-js';
import { MenuShell, MenuItem, MenuNote, MenuSep } from './graph/GraphMenu';
import type { JSX } from 'solid-js';
import { getActiveRepo, activeRepoId, unreadableRepoId } from '../stores/repoStore';
import { redoPlan, undoPlan } from '../stores/historyStore';
import { openModal, terminalOpen, setTerminalOpen, prPanelOpen, setPrPanelOpen, type PullMode } from '../stores/appStore';
import { busyOp, cancelSyncOp, MISSING_FOLDER, PULL_MODE_LABELS, redoButtonState, runFetch, runFetchAll, runPull, runPush, runRedo, runUndo, undoBlockedReason, type SyncOp } from '../gitActions';
import { registerGlobalShortcuts, shortcutHint } from '../shortcuts';
import { BranchSwitcher } from './BranchSwitcher';
import { effectiveSettings } from '../stores/repoSettings';
import { openPushDialog, pushToAllRemotes } from '../utils/refActions';
import { agentsPanelOpen, setAgentsPanelOpen } from '../stores/agentStore';
import { activeRemotes } from '../stores/remotesStore';
import { hasCommits } from '../stores/headStore';
import { activeOperationLabel, stashBlockedReason } from '../stores/operationState';
import { isDetachedBranch } from '../utils/refNames';

const PULL_MODES: PullMode[] = ['ff-only', 'merge', 'rebase'];
const NO_REMOTE = 'This repository has no remote';
/** The backend refuses to pull or push a detached HEAD (same words as the palette's onBranch). */
const DETACHED = 'HEAD is detached: check out a branch first';
import { Icon } from '../icons';

interface ToolbarBtnProps {
  icon: JSX.Element;
  label: string;
  kbd?: string;
  active?: boolean;
  onClick?: () => void;
  /** Short caption shown under the icon on wide windows. */
  caption?: string;
  /** Small count badge (e.g. conflicted files). */
  badge?: number;
  /** An operation of this button is running (announced through aria-busy). */
  busy?: boolean;
  /** Unavailable, but kept focusable (aria-disabled): focus is not dropped mid-operation, and a keyboard user reaches the reason in the tooltip. */
  softDisabled?: boolean;
  /** Opens and closes a panel: `active` is exposed as aria-pressed. */
  toggle?: boolean;
  /** Why the action cannot run: a second tooltip line and the aria-description, while the name stays the action. */
  reason?: string;
}

const ARIA_MAC_MODS: Record<string, string> = { '⌘': 'Meta', '⇧': 'Shift', '⌥': 'Alt', '⌃': 'Control' };

/** A displayed shortcut ("Ctrl+Shift+P", "⌘⇧P") in the aria-keyshortcuts form ("Control+Shift+P"). */
export function ariaKeyShortcut(kbd: string): string {
  if (kbd.includes('+')) return kbd.split('+').map(k => (k === 'Ctrl' ? 'Control' : k)).join('+');
  const mods: string[] = [];
  let i = 0;
  while (i < kbd.length && ARIA_MAC_MODS[kbd[i]]) mods.push(ARIA_MAC_MODS[kbd[i++]]);
  return [...mods, kbd.slice(i)].join('+');
}

function ToolbarBtn(props: ToolbarBtnProps) {
  return (
    // The app tooltip reads the wrapper: an aria-disabled button has pointer-events:none, so the hit-test lands here.
    // A shortcut that does nothing right now is not advertised (the menus drop it on a disabled row too).
    <div
      class="toolbar-btn-wrap"
      style="position:relative"
      data-tip={props.reason ? `${props.label}\n${props.reason}` : props.label}
      data-tip-kbd={props.kbd && !props.reason ? props.kbd : undefined}
    >
      <button
        class="toolbar-btn"
        classList={{ active: !!props.active, disabled: !!props.softDisabled, 'has-caption': !!props.caption }}
        data-active={props.active ? 'true' : undefined}
        aria-disabled={props.softDisabled ? 'true' : undefined}
        aria-busy={props.busy ? 'true' : undefined}
        aria-pressed={props.toggle ? !!props.active : undefined}
        onClick={() => { if (props.softDisabled) return; props.onClick?.(); }}
        aria-label={props.label}
        aria-description={props.reason}
        aria-keyshortcuts={props.kbd && !props.reason ? ariaKeyShortcut(props.kbd) : undefined}
      >
        {props.icon}
        <Show when={props.caption}><span class="toolbar-btn-caption" aria-hidden="true">{props.caption}</span></Show>
        <Show when={(props.badge ?? 0) > 0}><span class="toolbar-btn-badge" aria-hidden="true">{props.badge}</span></Show>
      </button>
    </div>
  );
}

function ToolbarDivider() {
  return <div class="toolbar-divider" />;
}

export function ActionToolbar() {
  const noRepo = () => !getActiveRepo();
  const conflicts = () => getActiveRepo()?.conflicted_count ?? 0;
  const missing = () => !!getActiveRepo()?.missing;
  // The graph failed to read it: every action would fail the same way, so the bar takes the missing-folder state.
  const unreadable = () => { const r = getActiveRepo(); return !!r && unreadableRepoId() === r.id; };
  const repoDisabled = () => noRepo() || missing() || unreadable();
  const syncBusy = () => busyOp() !== null;
  /** Why the buttons are off without a usable repository (in that order: none open, folder gone, unreadable). */
  const repoReason = () => (noRepo() ? 'Open a repository first' : missing() ? MISSING_FOLDER : unreadable() ? 'This repository cannot be read' : undefined);
  /** Another button's operation is running; the running button names itself ("Fetching…") instead. */
  const busyReason = (own?: SyncOp) => (syncBusy() && busyOp() !== own ? 'Another operation is in progress' : undefined);
  const [syncMenu, setSyncMenu] = createSignal<{ x: number; y: number } | null>(null);

  /** Null while unknown (loading or failed): the buttons then stay enabled. */
  const noRemote = () => activeRemotes()?.length === 0;
  const fewRemotes = () => { const r = activeRemotes(); return !!r && r.length < 2; };
  const syncBlocked = () => repoDisabled() || noRemote();
  /** Why a sync button is disabled. */
  const syncReason = () => repoReason() ?? (noRemote() ? NO_REMOTE : undefined);
  // An unborn branch has no commit to branch from, merge into, pick onto, tag or bisect.
  const unborn = () => hasCommits() === false;
  const historyBlocked = () => repoDisabled() || unborn();
  const historyReason = () => repoReason() ?? (unborn() ? 'Create the first commit first' : undefined);
  const noChanges = () => { const r = getActiveRepo(); return !!r && r.staged_count + r.unstaged_count + (r.untracked_count ?? 0) === 0; };
  // The backend refuses pull, merge, rebase, cherry-pick and bisect while a merge, rebase, cherry-pick, revert or bisect
  // is in progress (as the palette's notMidOperation). Fetch and push are not guarded.
  const midOp = () => (repoDisabled() ? null : activeOperationLabel());
  /** The operation in progress, as a reason; callers put the button's own reason first. */
  const midOpReason = () => { const op = midOp(); return op ? `Not available while ${op}` : undefined; };
  const detached = () => !repoDisabled() && isDetachedBranch(getActiveRepo()?.branch);
  const detachedReason = () => (detached() ? DETACHED : undefined);
  /** Why the sync menu's pull rows are blocked, said once above them. */
  const pullBlock = () => { const op = midOp(); return op ? `Not available while ${op}` : detached() ? DETACHED : null; };

  // What Undo would do now; Undo is disabled when the backend says nothing can be undone.
  const undoBlocked = () => {
    const p = undoPlan.latest;
    return !!p && !p.can_undo;
  };
  const undoLabel = () => {
    const p = undoPlan.latest;
    return p?.can_undo ? (p.description || 'Undo last operation') : 'Undo last operation';
  };
  const undoReason = () => {
    const repo = repoReason();
    if (repo) return repo;
    const op = midOp();
    if (op) return `Not available while ${op}`;
    return undoBlockedReason(undoPlan.latest) ?? busyReason('undo');
  };
  const redo = () => redoButtonState(redoPlan.latest);
  // The name stays "Redo" while blocked; the "Nothing to redo: …" sentence becomes the reason.
  const redoReason = () => repoReason() ?? (redo().blocked ? (redoPlan.latest ? redo().label : 'Nothing to redo') : busyReason('redo'));
  const cancellable = () => busyOp() === 'fetch' || busyOp() === 'pull' || busyOp() === 'push';

  onMount(() => {
    const dispose = registerGlobalShortcuts();
    onCleanup(dispose);
  });

  const busyIcon = (op: SyncOp, icon: JSX.Element) => (
    <Show when={busyOp() === op} fallback={icon}>
      <span class="spinner toolbar-spinner" aria-hidden="true" />
    </Show>
  );

  // A group, not role="toolbar": that role promises one tab stop with arrow-key moves, which this row does not do.
  return (
    <div class="toolbar" role="group" aria-label="Repository actions">
      {/* No repository, or its folder is gone: the main view holds the next step, not a row of dead buttons. */}
      <Show when={!repoDisabled()}>
      {/* Group 1: Branch pill */}
      <BranchSwitcher />

      {/* Each group brings its leading divider, so a hidden group never leaves two dividers side by side. */}
      {/* Group 2: History — Undo, and Redo of the last Undo. Before the first commit there is no history to step through. */}
      {/* Every action carries a caption (shown per the "Toolbar labels" setting), so no button reads as a group title. */}
      <Show when={!unborn()}>
      <ToolbarDivider />
      <ToolbarBtn icon={busyIcon('undo', <IconUndo />)} label={undoLabel()} reason={undoReason()} kbd={shortcutHint('undo')} caption="Undo" busy={busyOp() === 'undo'}
        softDisabled={repoDisabled() || undoBlocked() || syncBusy()} onClick={() => { void runUndo(); }} />
      <ToolbarBtn icon={busyIcon('redo', <IconRedo />)} label={redo().blocked ? 'Redo' : redo().label} reason={redoReason()} kbd={shortcutHint('redo')} caption="Redo" busy={busyOp() === 'redo'}
        softDisabled={repoDisabled() || redo().blocked || syncBusy()} onClick={() => { void runRedo(); }} />
      </Show>

      {/* Group 3: Sync. Without a remote there is nothing to sync with (a lasting state; "Add remote…" is in the sidebar). */}
      <Show when={!noRemote()}>
      <ToolbarDivider />
      <ToolbarBtn icon={busyIcon('fetch', <IconFetch />)} label={busyOp() === 'fetch' ? 'Fetching…' : 'Fetch'} reason={busyOp() === 'fetch' ? undefined : syncReason() ?? busyReason('fetch')} kbd={shortcutHint('fetch')} caption="Fetch" busy={busyOp() === 'fetch'}
        softDisabled={syncBlocked() || syncBusy()} onClick={() => { void runFetch(); }} />
      <ToolbarBtn icon={busyIcon('pull', <IconPull />)} label={busyOp() === 'pull' ? 'Pulling…' : 'Pull'} reason={busyOp() === 'pull' ? undefined : syncReason() ?? midOpReason() ?? detachedReason() ?? busyReason('pull')} kbd={shortcutHint('pull')} caption="Pull" busy={busyOp() === 'pull'}
        softDisabled={syncBlocked() || syncBusy() || !!midOp() || detached()} onClick={() => { void runPull(); }} />
      <ToolbarBtn icon={busyIcon('push', <IconPush />)} label={busyOp() === 'push' ? 'Pushing…' : 'Push'} reason={busyOp() === 'push' ? undefined : syncReason() ?? detachedReason() ?? busyReason('push')} kbd={shortcutHint('push')} caption="Push" busy={busyOp() === 'push'}
        softDisabled={syncBlocked() || syncBusy() || detached()} onClick={() => { void runPush(); }} />
      {/* The tail widens to hold the Cancel pill only while a sync runs: no width reserved at rest, no control painted over. */}
      <span class="toolbar-sync-tail">
      <Show
        when={cancellable()}
        fallback={
          <button
            class="toolbar-more-btn"
            aria-disabled={syncBlocked() || syncBusy() ? 'true' : undefined}
            data-tip={syncReason() ?? busyReason() ?? 'More sync options'}
            aria-label="More sync options"
            aria-description={syncReason() ?? busyReason()}
            aria-haspopup="menu"
            aria-expanded={syncMenu() !== null}
            onClick={(e) => { if (syncBlocked() || syncBusy()) return; const r = e.currentTarget.getBoundingClientRect(); setSyncMenu({ x: r.left, y: r.bottom + 4 }); }}
          >{ico(<path d="m4 6 4 4 4-4"/>)}</button>
        }
      >
        <button class="toolbar-cancel-btn" title={`Cancel ${busyOp()}`} onClick={() => { void cancelSyncOp(); }}>Cancel</button>
      </Show>
      </span>
      </Show>
      <Show when={syncMenu()} keyed>
        {(m) => (
          <MenuShell x={m.x} y={m.y} label="More sync options" onClose={() => setSyncMenu(null)}>
            {/* Four groups: pull modes, fetch, push, then the force push apart from the rows next to it. */}
            {/* The three pull rows are blocked for the same reason (an operation in progress, a detached HEAD): said once above them. */}
            <Show when={pullBlock()}>{(why) => <MenuNote text={why()} />}</Show>
            <For each={PULL_MODES}>
              {(m) => (
                <MenuItem
                  label={`Pull (${PULL_MODE_LABELS[m]})`}
                  hint={effectiveSettings(activeRepoId()).pull_mode === m ? 'default' : undefined}
                  disabled={!!pullBlock()}
                  title={pullBlock() ?? undefined}
                  hideReason
                  onClick={() => { setSyncMenu(null); void runPull({ mode: m }); }}
                />
              )}
            </For>
            {/* The "all remotes" rows only exist with several remotes: with one they would repeat Fetch and Push. */}
            <Show when={!fewRemotes()}>
              <MenuSep />
              <MenuItem label="Fetch all remotes" onClick={() => { setSyncMenu(null); void runFetchAll(); }} />
            </Show>
            <MenuSep />
            <MenuItem label="Push to…" disabled={detached()} title={detached() ? DETACHED : 'Choose the remote and the branch name'} onClick={() => { setSyncMenu(null); openPushDialog(); }} />
            <Show when={!fewRemotes()}>
              <MenuItem label="Push to all remotes" disabled={detached()} title={detached() ? DETACHED : undefined} onClick={() => { setSyncMenu(null); const id = activeRepoId(); if (id) void pushToAllRemotes(id); }} />
            </Show>
            <MenuSep />
            <MenuItem label="Force push…" disabled={detached()} title={detached() ? DETACHED : 'With lease: refused if the remote branch moved since your last fetch'} danger onClick={() => { setSyncMenu(null); void runPush(getActiveRepo(), { force: true }); }} />
          </MenuShell>
        )}
      </Show>

      {/* Group 4: Branch ops. Before the first commit there is nothing to branch from, merge, rebase, pick, tag or bisect: those buttons wait for it. */}
      <Show when={!unborn()}>
      <ToolbarDivider />
      <ToolbarBtn icon={<IconBranch />}  label="New branch" reason={historyReason()} kbd={shortcutHint('newBranch')} caption="Branch" softDisabled={historyBlocked()} onClick={() => openModal('new-branch')} />
      <ToolbarBtn icon={<IconMerge />}   label="Merge" reason={historyReason() ?? midOpReason()} caption="Merge" softDisabled={historyBlocked() || !!midOp()} onClick={() => openModal('merge')} />
      <ToolbarBtn icon={<IconRebase />}  label="Interactive rebase" reason={historyReason() ?? midOpReason()} caption="Rebase" softDisabled={historyBlocked() || !!midOp()} onClick={() => openModal('rebase')} />
      <ToolbarBtn icon={<IconCherry />}  label="Cherry-pick" reason={historyReason() ?? midOpReason()} caption="Cherry-pick" softDisabled={historyBlocked() || !!midOp()} onClick={() => openModal('cherry-pick')} />
      </Show>

      {/* Group 5: Working tree. An empty repository has nothing to stash onto: no lone Stash before the first commit. */}
      {/* Stash is refused only while a merge, cherry-pick or revert waits (a rebase may stash): it then says the bar's one "Not available while …" sentence. */}
      <Show when={!unborn()}>
      <ToolbarDivider />
      <ToolbarBtn icon={Icon.stashBox(16)} label="Stash" reason={(stashBlockedReason() ? midOpReason() ?? stashBlockedReason() : undefined) ?? (conflicts() > 0 ? 'Resolve the conflicted files first' : noChanges() ? 'Nothing to stash' : historyReason())} caption="Stash" softDisabled={historyBlocked() || noChanges() || conflicts() > 0 || !!stashBlockedReason()} onClick={() => openModal('stash')} />
      <ToolbarBtn icon={<IconTag />}       label="New tag" reason={historyReason()} caption="Tag" softDisabled={historyBlocked()} onClick={() => openModal('new-tag')} />
      <ToolbarBtn icon={Icon.bisect(16)}   label="Bisect" reason={historyReason() ?? midOpReason()}  caption="Bisect" softDisabled={historyBlocked() || !!midOp()} onClick={() => openModal('bisect')} />
      </Show>
      </Show>

      {/* Group 6: Conflicts, only while there are some (a dimmed warning at rest reads as a problem). */}
      <Show when={!repoDisabled() && conflicts() > 0}>
        <ToolbarDivider />
        <ToolbarBtn
          icon={<IconConflict />}
          label={`Resolve ${conflicts()} conflicted file${conflicts() === 1 ? '' : 's'}`}
          caption="Resolve"
          badge={conflicts()}
          onClick={() => openModal('conflicts')}
        />
      </Show>

      {/* Spacer */}
      <div style="flex:1" />

      {/* Group 7: Right cluster */}
      {/* Without a repository there is no history to search and no pull request to list: no dead control beside the live toggles. */}
      <Show when={!repoDisabled()}>
        <ToolbarBtn icon={Icon.search(16)}         label="Search history"     kbd={shortcutHint('search')}   onClick={() => openModal('search')} />
        <ToolbarBtn icon={Icon.pullRequest(16)}    label="Pull requests"      toggle active={prPanelOpen()} onClick={() => setPrPanelOpen(v => !v)} />
      </Show>
      <ToolbarBtn icon={<IconAgents />}          label="Agents"             toggle active={agentsPanelOpen()} onClick={() => setAgentsPanelOpen(v => !v)} />
      <ToolbarBtn icon={<IconTerminal />}        label="Terminal"           kbd={shortcutHint('terminal')} toggle active={terminalOpen()} onClick={() => setTerminalOpen(v => !v)} />
      <ToolbarBtn icon={<IconFolder />}          label="Open repository…"   kbd={shortcutHint('openRepo')} onClick={() => openModal('repo-picker')} />
    </div>
  );
}

// ── Icon helpers — exact paths from design handoff icons.jsx ──────────────
// All icons: 16×16 viewBox, stroke-width 1.6, round caps+joins

const ico = (paths: JSX.Element) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
    stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
    {paths}
  </svg>
);

const IconUndo     = () => ico(<path d="M4 7h6.5a3 3 0 0 1 0 6H5M4 7l3-3M4 7l3 3"/>);
const IconRedo     = () => ico(<path d="M12 7H5.5a3 3 0 0 0 0 6H11M12 7L9 4M12 7l-3 3"/>);
const IconFetch    = () => ico(<><circle cx="8" cy="8" r="5"/><path d="m6.5 7.5 1.5 1.5 1.5-1.5M8 5v4"/></>);
const IconPull     = () => ico(<><path d="M8 2v8M5 7l3 3 3-3M3 13h10"/></>);
const IconPush     = () => ico(<><path d="M8 14V6M5 9l3-3 3 3M3 3h10"/></>);
const IconBranch   = () => ico(<><circle cx="4" cy="3.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><circle cx="12" cy="3.5" r="1.5"/><path d="M4 5v6M4 9c0-3 8-2 8-4"/></>);
const IconMerge    = () => ico(<><circle cx="4" cy="3.5" r="1.5"/><circle cx="12" cy="12.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><path d="M4 5v6M4 7c0 3 5 1 7 4"/></>);
const IconRebase   = () => ico(<><circle cx="4" cy="3" r="1.3"/><circle cx="4" cy="8" r="1.3"/><circle cx="4" cy="13" r="1.3"/><circle cx="12" cy="8" r="1.3"/><path d="M4 4.3v2.4M4 9.3v2.4M5.3 8H10.7"/></>);
const IconCherry   = () => ico(<><circle cx="5.5" cy="11" r="2.5"/><circle cx="11.5" cy="11" r="2.5"/><path d="M5.5 8.5C5.5 5 8 4 10 2.5M11.5 8.5C11.5 5 9 4 7 2.5"/></>);
const IconTag      = () => ico(<path d="M2 8.5V3a1 1 0 0 1 1-1h5.5L14 7.5l-5.5 5.5L2 8.5Z M6 6a1 1 0 1 0-2 0 1 1 0 0 0 2 0Z"/>);
const IconConflict = () => ico(<><path d="M8 2 14 13H2L8 2Z"/><path d="M8 6.5v3M8 11.5v.1"/></>);
const IconTerminal = () => ico(<><rect x="2" y="3" width="12" height="10" rx="1" stroke="currentColor"/><path d="m5 7 2 1.5L5 10M9 10.5h2.5"/></>);
const IconAgents = () => ico(<><rect x="3" y="5" width="10" height="8" rx="2" stroke="currentColor"/><path d="M8 5V2.5M6 9h.01M10 9h.01M1.5 9v1.5M14.5 9v1.5"/></>);
const IconFolder   = () => ico(<path d="M2 5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5Z"/>);
