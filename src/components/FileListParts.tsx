// Pieces of the file list views: the filter / view / sort bar and the folder row of the tree.
import { For, Show, createSignal, onCleanup, onMount } from 'solid-js';
import type { JSX } from 'solid-js';
import { treeIndent, type FileListPrefs, type FileSort, type TreeFolder } from '../utils/fileTree';
import { focusFirstMenuItem, handleMenuKey, isContextMenuKey } from '../utils/a11y';
import { fitMenu } from '../utils/menuPlacement';
import { Icon } from '../icons';

export function FileListBar(props: {
  prefs: FileListPrefs;
  onPrefs: (p: FileListPrefs) => void;
  filter: string;
  onFilter: (text: string) => void;
}): JSX.Element {
  return (
    <div class="file-list-bar">
      <input
        class="file-list-filter"
        type="search"
        placeholder="Filter files"
        aria-label="Filter files"
        value={props.filter}
        onInput={e => props.onFilter(e.currentTarget.value)}
        onKeyDown={e => { if (e.key === 'Escape' && props.filter) { e.preventDefault(); e.stopPropagation(); props.onFilter(''); } }}
      />
      <div class="diff-seg" role="group" aria-label="File list view">
        <button class="diff-seg-btn" classList={{ active: props.prefs.mode === 'list' }} aria-pressed={props.prefs.mode === 'list'}
          title="Path list" onClick={() => props.onPrefs({ ...props.prefs, mode: 'list' })}>List</button>
        <button class="diff-seg-btn" classList={{ active: props.prefs.mode === 'tree' }} aria-pressed={props.prefs.mode === 'tree'}
          title="Folder tree" onClick={() => props.onPrefs({ ...props.prefs, mode: 'tree' })}>Tree</button>
      </div>
      <select class="file-list-sort" aria-label="Sort files" value={props.prefs.sort}
        onChange={e => props.onPrefs({ ...props.prefs, sort: e.currentTarget.value as FileSort })}>
        <option value="path">Path</option>
        <option value="name">Name</option>
        <option value="status">Status</option>
      </select>
    </div>
  );
}

/** A folder of the tree view: click or Enter / ← / → fold it; the menu key opens its menu. */
export function FolderRow<T>(props: {
  folder: TreeFolder<T>;
  depth: number;
  collapsed: boolean;
  onToggle: (collapse?: boolean) => void;
  onMenu: (x: number, y: number) => void;
  /** Stage / unstage button for the whole folder. */
  action?: { label: string; title: string; run: () => void };
  disabled: boolean;
}): JSX.Element {
  const onKeyDown = (e: KeyboardEvent) => {
    const row = e.currentTarget as HTMLElement;
    if (isContextMenuKey(e)) {
      e.preventDefault();
      const r = row.getBoundingClientRect();
      props.onMenu(r.left + 24, r.bottom);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onToggle(); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); props.onToggle(true); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); props.onToggle(false); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const sibling = (e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling) as HTMLElement | null;
    if (!sibling?.classList.contains('wt-row')) return;
    e.preventDefault();
    (sibling.querySelector<HTMLElement>('.file-row-check') ?? sibling).focus();
  };
  return (
    <div
      class="file-row wt-row wt-folder-row"
      tabIndex={0}
      role="treeitem"
      aria-level={props.depth + 1}
      aria-expanded={!props.collapsed}
      aria-label={`Folder ${props.folder.path}, ${props.folder.count} file${props.folder.count === 1 ? '' : 's'}`}
      style={{ 'padding-left': treeIndent(props.depth) }}
      title={props.folder.path}
      onClick={() => props.onToggle()}
      onKeyDown={onKeyDown}
      onContextMenu={e => { e.preventDefault(); props.onMenu(e.clientX, e.clientY); }}
    >
      <span class="wt-folder-chevron" classList={{ collapsed: props.collapsed }} aria-hidden="true">{Icon.chev(10)}</span>
      <span class="wt-folder-name">{props.folder.name}/</span>
      <span class="staging-count">{props.folder.count}</span>
      <Show when={props.action}>
        {(a) => (
          <span class="wt-row-actions" onMouseDown={e => e.stopPropagation()}>
            <button class="wt-icon-btn" title={a().title} aria-label={a().title} disabled={props.disabled}
              onClick={e => { e.stopPropagation(); a().run(); }}>{a().label}</button>
          </span>
        )}
      </Show>
    </div>
  );
}

/** A context menu entry; `'-'` is a separator. */
export type ActionMenuItem = '-' | { label: string; run: () => void; danger?: boolean };

/** Drops leading, trailing and doubled separators, and moves destructive entries to a last group. */
export function tidyMenuItems(items: ActionMenuItem[]): ActionMenuItem[] {
  const danger = items.filter(i => i !== '-' && i.danger);
  const rest = items.filter(i => i === '-' || !i.danger);
  const all = danger.length ? [...rest, '-' as const, ...danger] : rest;
  const out: ActionMenuItem[] = [];
  for (const it of all) {
    if (it === '-' && (out.length === 0 || out[out.length - 1] === '-')) continue;
    out.push(it);
  }
  if (out[out.length - 1] === '-') out.pop();
  return out;
}

/** Context menu at a point, closed by the caller (outside click, Escape); items close it first. */
export function ActionMenu(props: { x: number; y: number; items: ActionMenuItem[]; onClose: () => void }): JSX.Element {
  let el!: HTMLDivElement;
  const opener = document.activeElement as HTMLElement | null;
  onMount(() => { fitMenu(el, props.x, props.y); focusFirstMenuItem(el); });
  onCleanup(() => { if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body || el.contains(document.activeElement))) opener.focus({ preventScroll: true }); });
  return (
    <div
      ref={el}
      role="menu"
      class="wt-menu"
      style={{ left: `${props.x}px`, top: `${props.y}px` }}
      onKeyDown={ev => { if (ev.key === 'Tab') { ev.preventDefault(); props.onClose(); } else handleMenuKey(ev, el); }}
      onMouseDown={ev => ev.stopPropagation()}
      onContextMenu={ev => ev.preventDefault()}
    >
      <For each={tidyMenuItems(props.items)}>
        {(item) => item === '-'
          ? <div class="wt-menu-sep" />
          : (
            <button role="menuitem" class="wt-menu-item" classList={{ 'wt-danger': !!item.danger }}
              onClick={() => { const run = item.run; props.onClose(); run(); }}>{item.label}</button>
          )}
      </For>
    </div>
  );
}
