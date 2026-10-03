import { createSignal, createEffect, For, Show, onCleanup, onMount } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { registerDropTarget, useDraggable } from '../dnd';
import type { DropInfo } from '../dnd';
import { dragging, dragSource } from '../stores/dragStore';
import {
  repoVersion, selectedCommitSha, selectedFilePath,
} from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import {
  fetchWorkdirStatus, fetchWorkdirDiff, selectWorkdirFile, selectedFileSide, WIP_SHA,
} from '../stores/workdirStore';
import type { WorkdirEntry, WorkdirSnapshot } from '../stores/workdirStore';
import type { FileDiff } from '../utils/diffParser';
import { splitPath } from '../utils/diffParser';
import { statusCode, statusClass, statusTitle } from '../utils/fileStatus';
import { toastError, errorMessage } from '../utils/errorHandler';
import { useConfirm } from './ConfirmDialog';
import { Composer } from './Composer';
import { exclusive } from '../gitActions';
import { focusFirstMenuItem, handleMenuKey, isContextMenuKey, menuPointFor } from '../utils/a11y';

interface StagingProps { repoId: string | null }

const EMPTY: WorkdirSnapshot = { staged: [], unstaged: [], conflicted: [] };

interface MenuState { x: number; y: number; entry: WorkdirEntry }

export function Staging(props: StagingProps) {
  const { confirm } = useConfirm();
  const [snap,    setSnap]    = createSignal<WorkdirSnapshot>(EMPTY);
  const [stats,   setStats]   = createSignal<Map<string, FileDiff>>(new Map());
  const [loadErr, setLoadErr] = createSignal<string | null>(null);
  const [busy,    setBusy]    = createSignal(false);
  const [menu,    setMenu]    = createSignal<MenuState | null>(null);
  let stagedEl!: HTMLDivElement;
  let unstagedEl!: HTMLDivElement;

  let shownRepo: string | null = null;
  createEffect(() => {
    const id = props.repoId;
    const version = repoVersion();
    // Clear on repo switch (but not on refreshes, to avoid flicker).
    if (id !== shownRepo) { shownRepo = id; setSnap(EMPTY); setStats(new Map()); setLoadErr(null); }
    if (!id) return;
    fetchWorkdirStatus(id, version).then(
      s => {
        if (props.repoId !== id || repoVersion() !== version) return;
        setSnap(s); setLoadErr(null);
      },
      e => {
        if (props.repoId !== id) return;
        setLoadErr(errorMessage(e, 'Failed to read status'));
      },
    );
    // Line counts are cosmetic: a failed workdir diff only hides them.
    fetchWorkdirDiff(id, version).then(
      m => { if (props.repoId === id && repoVersion() === version) setStats(m); },
      () => { if (props.repoId === id) setStats(new Map()); },
    );
  });

  const changesCount = () => snap().unstaged.length;
  const stagedCount  = () => snap().staged.length;

  async function run(action: () => Promise<unknown>, errorTitle: string) {
    const id = props.repoId;
    if (!id || busy()) return;
    setBusy(true);
    try {
      await exclusive(id, 'staging', async () => {
        try { await action(); } catch (e) { toastError(e, errorTitle); }
      });
    } finally {
      setBusy(false);
    }
  }

  const stageFile   = (path: string) => run(() => invoke('cmd_stage_file',   { repoId: props.repoId, path }), `Failed to stage ${path}`);
  const unstageFile = (path: string) => run(() => invoke('cmd_unstage_file', { repoId: props.repoId, path }), `Failed to unstage ${path}`);
  const stageAll    = () => run(() => invoke('cmd_stage_all',   { repoId: props.repoId }), 'Failed to stage all');
  const unstageAll  = () => run(() => invoke('cmd_unstage_all', { repoId: props.repoId }), 'Failed to unstage all');

  async function discardFile(entry: WorkdirEntry) {
    if (entry.side === 'conflicted') return;
    const untracked = entry.status === 'Untracked';
    // Staged side: restore the file to HEAD in both the index and the working tree.
    const includeStaged = entry.side === 'staged';
    const ok = await confirm({
      title: untracked ? 'Delete untracked file?' : includeStaged ? 'Discard all changes?' : 'Discard changes?',
      message: untracked
        ? `${entry.path} is not tracked by Git and will be deleted. This cannot be undone.`
        : includeStaged
          ? `Staged and unstaged changes to ${entry.path} will be lost; the file goes back to its last committed state. This cannot be undone.`
          : `Unstaged changes to ${entry.path} will be lost. This cannot be undone.`,
      confirmLabel: untracked ? 'Delete' : 'Discard',
      dangerConfirm: true,
    });
    if (!ok) return;
    await run(
      () => invoke('cmd_discard_changes', { repoId: props.repoId, path: entry.path, includeStaged }),
      `Failed to discard ${entry.path}`,
    );
  }

  async function discardAll() {
    const tracked = snap().unstaged.filter(e => e.status !== 'Untracked');
    if (!tracked.length) return;
    const ok = await confirm({
      title: 'Discard all unstaged changes?',
      message: `Unstaged changes in ${tracked.length} tracked file${tracked.length > 1 ? 's' : ''} will be lost. Untracked files are kept. This cannot be undone.`,
      confirmLabel: 'Discard all',
      dangerConfirm: true,
    });
    if (!ok) return;
    await run(async () => {
      for (const e of tracked) await invoke('cmd_discard_changes', { repoId: props.repoId, path: e.path });
    }, 'Failed to discard changes');
  }

  createEffect(() => {
    if (!stagedEl || !unstagedEl) return;
    const sideOf = (info: DropInfo) => (info.sourcePayload as WorkdirEntry | undefined)?.side;
    const cleanStaged = registerDropTarget(
      stagedEl, { kind: 'stage', id: 'staged-panel' }, ['file'],
      (info: DropInfo) => { if (sideOf(info) === 'unstaged') stageFile(info.sourceId); }
    );
    const cleanUnstaged = registerDropTarget(
      unstagedEl, { kind: 'unstage', id: 'unstaged-panel' }, ['file'],
      (info: DropInfo) => { if (sideOf(info) === 'staged') unstageFile(info.sourceId); }
    );
    onCleanup(() => { cleanStaged(); cleanUnstaged(); });
  });

  // Context menu dismissal: any outside click, Escape, or scroll closes it.
  createEffect(() => {
    if (!menu()) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    onCleanup(() => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
    });
  });

  // Counts come from the combined HEAD→workdir diff: misleading when a file is split across both lists.
  const isPartial = (path: string) =>
    snap().staged.some(e => e.path === path) && snap().unstaged.some(e => e.path === path);

  const isAccepting = () => !!dragging() && dragSource()?.kind === 'file';
  const isSelected = (e: WorkdirEntry) =>
    selectedCommitSha() === WIP_SHA && selectedFilePath() === e.path && selectedFileSide() === e.side;

  // Explicit attributes (not a spread) so Solid keeps selected/disabled/stat reactive.
  const renderRow = (e: WorkdirEntry, extra: Pick<FileRowProps, 'onToggle' | 'onDiscard'> & { onSelect?: () => void }) => (
    <FileRow
      entry={e}
      stat={isPartial(e.path) ? undefined : stats().get(e.path)}
      selected={isSelected(e)}
      disabled={busy()}
      onSelect={extra.onSelect ?? (() => selectWorkdirFile(e.path, e.side))}
      onContextMenu={(ev: MouseEvent) => { ev.preventDefault(); setMenu({ x: ev.clientX, y: ev.clientY, entry: e }); }}
      onMenuKey={(el: HTMLElement) => setMenu({ ...menuPointFor(el), entry: e })}
      onToggle={extra.onToggle}
      onDiscard={extra.onDiscard}
    />
  );

  return (
    <div class="staging-panel" classList={{ 'is-busy': busy() }}>
      <Show when={loadErr()}>
        <div class="wt-error" title={loadErr()!}>Could not read status: {loadErr()}</div>
      </Show>

      <Show when={snap().conflicted.length > 0}>
        <div class="staging-section wt-conflicts">
          <div class="staging-section-header">
            <span class="staging-label wt-label-conflict">CONFLICTS</span>
            <span class="staging-count">{snap().conflicted.length}</span>
            <button class="staging-action-btn accent" onClick={() => openModal('conflicts')}>Resolve…</button>
          </div>
          <div class="staging-body">
            <For each={snap().conflicted}>
              {(e) => renderRow(e, { onSelect: () => openModal('conflicts') })}
            </For>
          </div>
        </div>
      </Show>

      <div
        class="staging-section wt-staged"
        ref={el => stagedEl = el}
        classList={{ 'gitsu-drop-target-accept': isAccepting() }}
      >
        <div class="staging-section-header">
          <span class="staging-label">STAGED</span>
          <span class="staging-count">{stagedCount()}</span>
          <Show when={stagedCount() > 0}>
            <button class="staging-action-btn" disabled={busy()} onClick={unstageAll}>Unstage all</button>
          </Show>
        </div>
        <div class="staging-body" classList={{ empty: stagedCount() === 0 }}>
          <Show when={stagedCount() === 0}>
            <p class="staging-empty-hint">No staged files. Tick a file below or drag it here.</p>
          </Show>
          <For each={snap().staged}>
            {(e) => renderRow(e, { onToggle: () => unstageFile(e.path) })}
          </For>
        </div>
      </div>

      <div
        class="staging-section staging-changes"
        ref={el => unstagedEl = el}
        classList={{ 'gitsu-drop-target-accept': isAccepting() }}
      >
        <div class="staging-section-header">
          <span class="staging-label">UNSTAGED</span>
          <span class="staging-count">{changesCount()}</span>
          <Show when={snap().unstaged.some(e => e.status !== 'Untracked')}>
            <button class="staging-action-btn wt-danger" disabled={busy()} onClick={discardAll} title="Discard all unstaged changes to tracked files">Discard all</button>
          </Show>
          <Show when={changesCount() > 0}>
            <button class="staging-action-btn accent" disabled={busy()} onClick={stageAll}>Stage all</button>
          </Show>
        </div>
        <div class="staging-body">
          <Show when={changesCount() === 0 && stagedCount() === 0 && !loadErr()}>
            <p class="staging-empty-hint">Working tree clean.</p>
          </Show>
          <For each={snap().unstaged}>
            {(e) => renderRow(e, {
              onToggle: () => stageFile(e.path),
              onDiscard: () => discardFile(e),
            })}
          </For>
        </div>
      </div>

      <Composer repoId={props.repoId} stagedCount={stagedCount()} changesCount={changesCount()} />

      {/* Keyed: the item handlers run after onClose() has cleared the menu. */}
      <Show when={menu()} keyed>
        {(m) => (
          <FileContextMenu
            state={m}
            onClose={() => setMenu(null)}
            onOpen={() => selectWorkdirFile(m.entry.path, m.entry.side)}
            onStage={() => stageFile(m.entry.path)}
            onUnstage={() => unstageFile(m.entry.path)}
            onDiscard={() => discardFile(m.entry)}
            onResolve={() => openModal('conflicts')}
          />
        )}
      </Show>
    </div>
  );
}

// ── File row ─────────────────────────────────────────────────────────────────

interface FileRowProps {
  entry:          WorkdirEntry;
  stat?:          FileDiff;
  selected:       boolean;
  disabled:       boolean;
  onSelect:       () => void;
  onContextMenu:  (e: MouseEvent) => void;
  onMenuKey:      (row: HTMLElement) => void;
  onToggle?:      () => void;
  onDiscard?:     () => void;
}

function FileRow(props: FileRowProps) {
  const dnd = useDraggable({ kind: 'file', id: props.entry.path, payload: props.entry, ghost: () => null as any });
  const parts = () => splitPath(props.entry.path);
  const isStaged = () => props.entry.side === 'staged';
  const name = () => props.entry.path;

  // Arrow keys move between rows of the same list, keeping focus on the same kind of control.
  const onKeyDown = (e: KeyboardEvent) => {
    const row = e.currentTarget as HTMLElement;
    if (isContextMenuKey(e)) { e.preventDefault(); props.onMenuKey(row); return; }
    if (e.key === 'Enter' && !(e.target as HTMLElement).closest('button')) { e.preventDefault(); props.onSelect(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const sibling = (e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling) as HTMLElement | null;
    if (!sibling?.classList.contains('wt-row')) return;
    e.preventDefault();
    const target = sibling.querySelector<HTMLElement>('.file-row-check') ?? sibling;
    target.focus();
  };

  return (
    <div
      class="file-row wt-row"
      classList={{ selected: props.selected }}
      tabIndex={props.onToggle ? -1 : 0}
      aria-label={`${name()}, ${statusTitle(props.entry.status)}`}
      onMouseDown={dnd.onMouseDown}
      onClick={() => props.onSelect()}
      onKeyDown={onKeyDown}
      onContextMenu={props.onContextMenu}
      title={`${props.entry.path} — ${statusTitle(props.entry.status)}`}
      data-path={props.entry.path}
      data-side={props.entry.side}
    >
      <Show when={props.onToggle} fallback={<span class="wt-check-spacer" />}>
        <input
          type="checkbox"
          class="file-row-check"
          checked={isStaged()}
          disabled={props.disabled}
          title={isStaged() ? 'Unstage file' : 'Stage file'}
          aria-label={`${isStaged() ? 'Unstage' : 'Stage'} ${name()}`}
          onMouseDown={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
          onChange={e => { e.currentTarget.checked = isStaged(); props.onToggle?.(); }}
        />
      </Show>
      <span class={`file-status-badge wt-stat-${statusClass(props.entry.status)}`}>{statusCode(props.entry.status)}</span>
      <span class="file-path">
        <span class="wt-name">{parts().name}</span>
        <Show when={parts().dir}><span class="wt-dir"> {parts().dir}</span></Show>
      </span>
      <Show when={props.stat && (props.stat.additions > 0 || props.stat.deletions > 0)}>
        <span class="wt-lines">
          <Show when={props.stat!.additions > 0}><span class="add">+{props.stat!.additions}</span></Show>
          <Show when={props.stat!.deletions > 0}><span class="rem">−{props.stat!.deletions}</span></Show>
        </span>
      </Show>
      <span class="wt-row-actions" onMouseDown={e => e.stopPropagation()}>
        <Show when={props.onDiscard}>
          <button
            class="wt-icon-btn wt-danger"
            title="Discard changes"
            aria-label={`Discard changes to ${name()}`}
            disabled={props.disabled}
            onClick={e => { e.stopPropagation(); props.onDiscard?.(); }}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M3 4.5h6M5 2.5h2M4 4.5l.4 5h3.2l.4-5" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
        </Show>
      </span>
    </div>
  );
}

// ── Context menu ─────────────────────────────────────────────────────────────

interface FileContextMenuProps {
  state:     MenuState;
  onClose:   () => void;
  onOpen:    () => void;
  onStage:   () => void;
  onUnstage: () => void;
  onDiscard: () => void;
  onResolve: () => void;
}

function FileContextMenu(props: FileContextMenuProps) {
  const e = () => props.state.entry;
  // Read the handler before closing: props are not safe to read once the menu is gone.
  const pick = (fn: () => void) => () => { props.onClose(); fn(); };
  const path = props.state.entry.path;
  const copyPath = () => navigator.clipboard.writeText(path).catch(err => toastError(err, 'Copy failed'));
  // Keep the menu inside the viewport when opened near the bottom/right edge.
  const left = () => Math.min(props.state.x, window.innerWidth - 200);
  const top  = () => Math.min(props.state.y, window.innerHeight - 180);
  let menuEl!: HTMLDivElement;
  const opener = document.activeElement as HTMLElement | null;
  onMount(() => focusFirstMenuItem(menuEl));
  onCleanup(() => { if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body || menuEl.contains(document.activeElement))) opener.focus({ preventScroll: true }); });

  return (
    <div
      ref={menuEl}
      role="menu"
      class="wt-menu"
      onKeyDown={ev => { if (ev.key === 'Tab') { ev.preventDefault(); props.onClose(); } else handleMenuKey(ev, menuEl); }}
      style={{ left: `${left()}px`, top: `${top()}px` }}
      onMouseDown={ev => ev.stopPropagation()}
      onContextMenu={ev => ev.preventDefault()}
    >
      <Show when={e().side !== 'conflicted'}>
        <button role="menuitem" class="wt-menu-item" onClick={pick(props.onOpen)}>Show diff</button>
      </Show>
      <Show when={e().side === 'unstaged'}>
        <button role="menuitem" class="wt-menu-item" onClick={pick(props.onStage)}>Stage file</button>
      </Show>
      <Show when={e().side === 'staged'}>
        <button role="menuitem" class="wt-menu-item" onClick={pick(props.onUnstage)}>Unstage file</button>
        <button role="menuitem" class="wt-menu-item wt-danger" onClick={pick(props.onDiscard)}>Discard all changes…</button>
      </Show>
      <Show when={e().side === 'conflicted'}>
        <button role="menuitem" class="wt-menu-item" onClick={pick(props.onResolve)}>Resolve conflicts…</button>
      </Show>
      <Show when={e().side === 'unstaged'}>
        <button role="menuitem" class="wt-menu-item wt-danger" onClick={pick(props.onDiscard)}>
          {e().status === 'Untracked' ? 'Delete file…' : 'Discard changes…'}
        </button>
      </Show>
      <div class="wt-menu-sep" />
      <button role="menuitem" class="wt-menu-item" onClick={pick(copyPath)}>Copy path</button>
    </div>
  );
}
