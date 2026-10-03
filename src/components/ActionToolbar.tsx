import { createResource, createSignal, Show, onCleanup, onMount } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { MenuShell, MenuItem } from './graph/GraphMenu';
import type { UndoPlan } from '../types';
import type { JSX } from 'solid-js';
import { getActiveRepo, activeRepoId, repoVersion } from '../stores/repoStore';
import { openModal, terminalOpen, setTerminalOpen, prPanelOpen, setPrPanelOpen } from '../stores/appStore';
import { busyOp, cancelSyncOp, runFetch, runPull, runPush, runUndo, type SyncOp } from '../gitActions';
import { registerGlobalShortcuts, shortcutHint } from '../shortcuts';
import { BranchSwitcher } from './BranchSwitcher';
import { Icon } from '../icons';

interface ToolbarBtnProps {
  icon: JSX.Element;
  label: string;
  kbd?: string;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  /** Short caption shown under the icon on wide windows. */
  caption?: string;
  /** Small count badge (e.g. conflicted files). */
  badge?: number;
  /** Right-cluster buttons anchor their tooltip to the right edge so it stays on screen. */
  tipAlign?: 'right';
}

function ToolbarBtn(props: ToolbarBtnProps) {
  const [showTip, setShowTip] = createSignal(false);
  let timer: ReturnType<typeof setTimeout>;

  onCleanup(() => clearTimeout(timer));

  return (
    // Hover is tracked on the wrapper: a disabled button has pointer-events:none and
    // would never fire mouseleave, leaving the tooltip stuck while an op is running.
    <div
      class="toolbar-btn-wrap"
      style="position:relative"
      onMouseEnter={() => { timer = setTimeout(() => setShowTip(true), 400); }}
      onMouseLeave={() => { clearTimeout(timer); setShowTip(false); }}
      onFocusIn={(e) => { if ((e.target as HTMLElement).matches(':focus-visible')) setShowTip(true); }}
      onFocusOut={() => { clearTimeout(timer); setShowTip(false); }}
    >
      <button
        class="toolbar-btn"
        classList={{ active: !!props.active, disabled: !!props.disabled, 'has-caption': !!props.caption }}
        data-active={props.active ? 'true' : undefined}
        disabled={props.disabled}
        onClick={() => { clearTimeout(timer); setShowTip(false); props.onClick?.(); }}
        aria-label={props.kbd ? `${props.label} (${props.kbd})` : props.label}
      >
        {props.icon}
        <Show when={props.caption}><span class="toolbar-btn-caption" aria-hidden="true">{props.caption}</span></Show>
        <Show when={(props.badge ?? 0) > 0}><span class="toolbar-btn-badge" aria-hidden="true">{props.badge}</span></Show>
      </button>
      <Show when={showTip()}>
        <div class="toolbar-tooltip" classList={{ 'align-right': props.tipAlign === 'right' }} role="tooltip">
          <span>{props.label}</span>
          <Show when={props.kbd}>
            <span class="tooltip-kbd">{props.kbd}</span>
          </Show>
        </div>
      </Show>
    </div>
  );
}

function ToolbarDivider() {
  return <div class="toolbar-divider" />;
}

export function ActionToolbar() {
  const noRepo = () => !getActiveRepo();
  const conflicts = () => getActiveRepo()?.conflicted_count ?? 0;
  const syncDisabled = () => noRepo() || busyOp() !== null;
  const [syncMenu, setSyncMenu] = createSignal<{ x: number; y: number } | null>(null);

  // What Undo would do now; Undo is disabled when the backend says nothing can be undone.
  const [undoPlan] = createResource(
    () => { const id = activeRepoId(); return id ? { id, v: repoVersion() } : undefined; },
    ({ id }) => invoke<UndoPlan>('cmd_describe_undo', { repoId: id }).catch(() => null),
  );
  const undoBlocked = () => {
    const p = undoPlan.latest;
    return !!p && !p.can_undo;
  };
  const undoLabel = () => {
    const p = undoPlan.latest;
    if (!p) return 'Undo last operation';
    return p.can_undo ? (p.description || 'Undo last operation') : `Nothing to undo${p.description ? ` — ${p.description}` : ''}`;
  };
  const cancellable = () => busyOp() === 'fetch' || busyOp() === 'pull' || busyOp() === 'push';

  onMount(() => {
    const dispose = registerGlobalShortcuts();
    onCleanup(dispose);
  });

  const busyIcon = (op: SyncOp, icon: JSX.Element) => (
    <Show when={busyOp() === op} fallback={icon}>
      <span class="spinner toolbar-spinner" />
    </Show>
  );

  return (
    <div class="toolbar">
      {/* Group 1: Branch pill */}
      <BranchSwitcher />

      <ToolbarDivider />

      {/* Group 2: History — no redo: the backend has no way to replay an undone operation. */}
      <ToolbarBtn icon={busyIcon('undo', <IconUndo />)} label={undoLabel()} kbd={shortcutHint('undo')}
        disabled={syncDisabled() || undoBlocked()} onClick={() => { void runUndo(); }} />

      <ToolbarDivider />

      {/* Group 3: Sync */}
      <ToolbarBtn icon={busyIcon('fetch', <IconFetch />)} label={busyOp() === 'fetch' ? 'Fetching…' : 'Fetch'} kbd={shortcutHint('fetch')} caption="Fetch"
        disabled={syncDisabled()} onClick={() => { void runFetch(); }} />
      <ToolbarBtn icon={busyIcon('pull', <IconPull />)} label={busyOp() === 'pull' ? 'Pulling…' : 'Pull'} kbd={shortcutHint('pull')} caption="Pull"
        disabled={syncDisabled()} onClick={() => { void runPull(); }} />
      <ToolbarBtn icon={busyIcon('push', <IconPush />)} label={busyOp() === 'push' ? 'Pushing…' : 'Push'} kbd={shortcutHint('push')} caption="Push"
        disabled={syncDisabled()} onClick={() => { void runPush(); }} />
      <Show
        when={cancellable()}
        fallback={
          <button
            class="toolbar-more-btn"
            disabled={syncDisabled()}
            title="More sync options"
            aria-label="More sync options"
            aria-haspopup="menu"
            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setSyncMenu({ x: r.left, y: r.bottom + 4 }); }}
          >{ico(<path d="m4 6 4 4 4-4"/>)}</button>
        }
      >
        <button class="toolbar-cancel-btn" title={`Cancel ${busyOp()}`} onClick={() => { void cancelSyncOp(); }}>Cancel</button>
      </Show>
      <Show when={syncMenu()} keyed>
        {(m) => (
          <MenuShell x={m.x} y={m.y} onClose={() => setSyncMenu(null)}>
            <MenuItem label="Pull (rebase)" hint="rebase local commits" onClick={() => { setSyncMenu(null); void runPull({ rebase: true }); }} />
            <MenuItem label="Force push…" hint="with lease" danger onClick={() => { setSyncMenu(null); void runPush(getActiveRepo(), { force: true }); }} />
          </MenuShell>
        )}
      </Show>

      <ToolbarDivider />

      {/* Group 4: Branch ops */}
      <ToolbarBtn icon={<IconBranch />}  label="New branch"         kbd={shortcutHint('newBranch')} caption="Branch" disabled={noRepo()} onClick={() => openModal('new-branch')} />
      <ToolbarBtn icon={<IconMerge />}   label="Merge"              disabled={noRepo()} onClick={() => openModal('merge')} />
      <ToolbarBtn icon={<IconRebase />}  label="Interactive rebase" disabled={noRepo()} onClick={() => openModal('rebase')} />
      <ToolbarBtn icon={<IconCherry />}  label="Cherry-pick"        disabled={noRepo()} onClick={() => openModal('cherry-pick')} />

      <ToolbarDivider />

      {/* Group 5: Working tree */}
      <ToolbarBtn icon={Icon.stashBox(16)} label="Stash"   caption="Stash" disabled={noRepo()} onClick={() => openModal('stash')} />
      <ToolbarBtn icon={<IconTag />}       label="New tag" disabled={noRepo()} onClick={() => openModal('new-tag')} />
      <ToolbarBtn icon={Icon.bisect(16)}   label="Bisect"  disabled={noRepo()} onClick={() => openModal('bisect')} />

      <ToolbarDivider />

      {/* Group 6: Conflicts */}
      <ToolbarBtn
        icon={<IconConflict />}
        label={conflicts() > 0 ? `Resolve ${conflicts()} conflicted file${conflicts() === 1 ? '' : 's'}` : 'Resolve conflicts (none)'}
        badge={conflicts()}
        disabled={noRepo() || conflicts() === 0}
        onClick={() => openModal('conflicts')}
      />

      {/* Spacer */}
      <div style="flex:1" />

      {/* Group 7: Right cluster */}
      <ToolbarBtn icon={Icon.search(16)}         label="Search history"     kbd={shortcutHint('search')}   tipAlign="right" disabled={noRepo()} onClick={() => openModal('search')} />
      <ToolbarBtn icon={Icon.pullRequest(16)}    label="Pull requests"      tipAlign="right" active={prPanelOpen()} onClick={() => setPrPanelOpen(v => !v)} />
      <ToolbarBtn icon={<IconTerminal />}        label="Terminal"           kbd={shortcutHint('terminal')} tipAlign="right" active={terminalOpen()} onClick={() => setTerminalOpen(v => !v)} />
      <ToolbarBtn icon={<IconFolder />}          label="Open repository…"   kbd={shortcutHint('openRepo')} tipAlign="right" onClick={() => openModal('repo-picker')} />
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
const IconFolder   = () => ico(<path d="M2 5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5Z"/>);
