import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import type { JSX } from 'solid-js';
import { openRepos, activeRepoId, switchRepo } from '../stores/repoStore';
import type { ManagedRepo } from '../stores/repoStore';
import { appSettings, openModal } from '../stores/appStore';
import { managementOpen, setManagementOpen } from '../stores/repoLibrary';
import {
  closeTab, closeTabs, copyGitsuLink, copyRepoPath, recentlyClosed, renameTab, reopenClosedTab, setRepoAlias, tabLabel, tabLayout,
} from '../stores/tabStore';
import { shortcutHint } from '../shortcuts';
import { disambiguateRepoNames } from '../utils/shellUtils';
import { tabsToClose, type TabGroup } from '../utils/tabs';
import { branchLabel } from '../utils/refNames';
import { activeOperationLabel } from '../stores/operationState';
import { isContextMenuKey, menuPointFor } from '../utils/a11y';
import { Icon } from '../icons';
import { MenuShell, MenuItem, MenuSep } from './graph/GraphMenu';

function tabTitle(repo: ManagedRepo, group?: TabGroup): string {
  // The first tab of a group is the main worktree: "Worktree of itself (1 of 3)" named it after itself.
  const groupLine = !group ? '' : group.index === 0 ? `\nMain worktree · ${group.size} worktrees` : `\nWorktree of ${group.label}`;
  if (repo.missing) return `${repo.path}\nFolder not found: open the tab to locate or remove it${groupLine}`;
  const changes = repo.staged_count + repo.unstaged_count + (repo.untracked_count ?? 0) + (repo.conflicted_count ?? 0);
  return `${repo.path}\n${repo.branch}${changes ? ` · ${changes} changed file${changes === 1 ? '' : 's'}` : ''}${groupLine}`;
}

interface TabMenuState { x: number; y: number; repoId: string }

/** The default branch says nothing on an inactive tab, so it is only shown when the tab is on another branch. */
function isDefaultBranch(branch: string): boolean {
  return branch === (appSettings().default_branch || 'main') || branch === 'main' || branch === 'master';
}

export function Titlebar(): JSX.Element {
  const layout = createMemo(() => tabLayout());
  const order = () => layout().order;
  const hints = createMemo(() => disambiguateRepoNames(openRepos()));
  let tabsEl!: HTMLDivElement;
  const [listMenu, setListMenu] = createSignal<{ x: number; y: number } | null>(null);
  const [tabMenu, setTabMenu] = createSignal<TabMenuState | null>(null);

  // Keep the active tab scrolled into view when tabs change.
  createEffect(() => {
    order(); hints();
    const id = activeRepoId();
    queueMicrotask(() => {
      if (id) tabsEl?.querySelector<HTMLElement>('.repo-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  });

  const ids = () => order().map(r => r.id);
  const hintFor = (repo: ManagedRepo) => (repo.alias ? '' : hints()[repo.id]);

  const menuRepo = () => openRepos().find(r => r.id === tabMenu()?.repoId) ?? null;

  return (
    <div class="titlebar" data-tauri-drag-region>
      <div class="titlebar-tabs" role="tablist" aria-label="Open repositories" ref={tabsEl} data-tauri-drag-region>
        <For each={order()}>
          {(repo) => {
            const group = () => layout().groups[repo.id];
            return (
              <div
                class="repo-tab"
                role="tab"
                // Roving tabindex: Tab reaches the tab strip once, the arrows move inside it.
                tabIndex={repo.id === activeRepoId() || (!activeRepoId() && repo.id === ids()[0]) ? 0 : -1}
                aria-selected={repo.id === activeRepoId()}
                classList={{
                  active: repo.id === activeRepoId(),
                  missing: !!repo.missing,
                  grouped: !!group(),
                  'group-start': group()?.index === 0,
                  'group-end': !!group() && group()!.index === group()!.size - 1,
                }}
                style={group() ? { '--tab-group-hue': String(group()!.hue) } : undefined}
                data-group={group()?.label}
                title={tabTitle(repo, group())}
                onClick={() => { if (repo.id !== activeRepoId()) switchRepo(repo.id); }}
                // Middle-click closes a tab, as in browsers.
                onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); void closeTab(repo.id); } }}
                onContextMenu={(e) => { e.preventDefault(); setTabMenu({ x: e.clientX, y: e.clientY, repoId: repo.id }); }}
                onKeyDown={(e) => {
                  if (isContextMenuKey(e)) { e.preventDefault(); setTabMenu({ ...menuPointFor(e.currentTarget), repoId: repo.id }); }
                  else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchRepo(repo.id); }
                  else if (e.key === 'Delete') { e.preventDefault(); void closeTab(repo.id); }
                  else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
                    e.preventDefault();
                    const tabs = [...tabsEl.querySelectorAll<HTMLElement>('.repo-tab')];
                    const i = tabs.indexOf(e.currentTarget);
                    const n = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
                    tabs[n]?.focus();
                  }
                }}
              >
                <span
                  class="repo-tab-dot"
                  classList={{ dirty: repo.is_dirty }}
                  title={repo.is_dirty ? 'Uncommitted changes' : 'Clean'}
                />
                <span class="repo-tab-name">{tabLabel(repo)}</span>
                {/* The dot's state is only a title, which a screen reader inside the tab does not read. */}
                <Show when={repo.is_dirty}><span class="sr-only">, uncommitted changes</span></Show>
                <Show when={hintFor(repo)}>
                  <span class="repo-tab-hint">{hintFor(repo)}</span>
                </Show>
                {/* The active tab's branch is the pill right under it (and in the tooltip): not repeated here. */}
                <Show when={repo.missing} fallback={
                  <Show when={repo.branch && repo.id !== activeRepoId() && !isDefaultBranch(repo.branch)}>
                    <span class="repo-tab-branch">{branchLabel(repo.branch, null)}</span>
                  </Show>
                }>
                  <span class="repo-tab-missing">missing</span>
                </Show>
                <button
                  class="repo-tab-close"
                  tabIndex={-1}
                  onClick={(e) => { e.stopPropagation(); void closeTab(repo.id); }}
                  aria-label={`Close ${tabLabel(repo)}`}
                  title={`Close tab (${shortcutHint('closeTab') || 'Delete'})`}
                >{Icon.cross(12)}</button>
              </div>
            );
          }}
        </For>
      </div>
      {/* No open and no recently closed tab: the menu would be empty. */}
      <Show when={order().length > 0 || recentlyClosed().length > 0}>
        <button
          class="titlebar-btn repo-tab-overflow"
          title="Open and recently closed tabs"
          aria-label="Tab list"
          aria-haspopup="menu"
          onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setListMenu({ x: r.left, y: r.bottom + 4 }); }}
        >{Icon.chev(12)}</button>
      </Show>
      <button
        class="repo-tab-new"
        classList={{ active: managementOpen() }}
        onClick={() => setManagementOpen(!managementOpen())}
        title="Repository management: favorites, project folders, workspaces"
        aria-label="Repository management"
        aria-pressed={managementOpen()}
      >{Icon.worktree(12)}</button>
      <button
        class="repo-tab-new"
        onClick={() => openModal('repo-picker')}
        data-tip="Open or clone a repository"
        data-tip-kbd={shortcutHint('openRepo') || undefined}
        aria-label="Open or clone a repository…"
      >{Icon.plus(12)}</button>
      <Show when={listMenu()} keyed>
        {(m) => (
          <MenuShell x={m.x} y={m.y} label="Tab list" onClose={() => setListMenu(null)}>
            <div class="gmenu-section" role="presentation">Open tabs</div>
            <For each={order()}>
              {(repo) => (
                <MenuItem
                  label={`${tabLabel(repo)}${hintFor(repo) ? ` (${hintFor(repo)})` : ''}`}
                  checked={repo.id === activeRepoId()}
                  // One rule for every row: a branch other than the default, or the active tab's operation ("rebasing").
                  // A moved folder says "missing" with the tab strip's pill.
                  hint={repo.missing ? 'missing'
                    : repo.branch && (!isDefaultBranch(repo.branch) || (repo.id === activeRepoId() && activeOperationLabel()))
                      ? branchLabel(repo.branch, repo.id === activeRepoId() ? activeOperationLabel() : null) : undefined}
                  hintClass={repo.missing ? 'repo-tab-missing' : undefined}
                  onClick={() => { setListMenu(null); if (repo.id !== activeRepoId()) switchRepo(repo.id); }}
                />
              )}
            </For>
            <Show when={recentlyClosed().length > 0}>
              <MenuSep />
              <div class="gmenu-section" role="presentation">Recently closed</div>
              <For each={recentlyClosed()}>
                {(entry, i) => (
                  <MenuItem
                    label={entry.alias || entry.name}
                    hint={i() === 0 ? shortcutHint('reopenTab') : undefined}
                    onClick={() => { setListMenu(null); void reopenClosedTab(entry.path); }}
                  />
                )}
              </For>
            </Show>
          </MenuShell>
        )}
      </Show>
      <Show when={tabMenu() && menuRepo()} keyed>
        {(repo) => {
          // Item handlers run after the menu closed: capture everything now.
          const id = repo.id;
          const others = tabsToClose(ids(), id, 'others');
          const right = tabsToClose(ids(), id, 'right');
          const pick = (fn: () => void) => () => { setTabMenu(null); fn(); };
          return (
            <MenuShell x={tabMenu()!.x} y={tabMenu()!.y} label={`Tab ${tabLabel(repo)}`} onClose={() => setTabMenu(null)}>
              <MenuItem label="Close" hint={id === activeRepoId() ? shortcutHint('closeTab') : undefined} onClick={pick(() => { void closeTab(id); })} />
              <MenuItem label="Close other tabs" disabled={!others.length} onClick={pick(() => { void closeTabs(others); })} />
              <MenuItem label="Close tabs to the right" disabled={!right.length} onClick={pick(() => { void closeTabs(right); })} />
              <MenuSep />
              <MenuItem label="Rename…" onClick={pick(() => { void renameTab(id); })} />
              <Show when={repo.alias}>
                <MenuItem label="Reset name" hint={repo.name} onClick={pick(() => { void setRepoAlias(id, null); })} />
              </Show>
              <MenuItem label="Copy path" onClick={pick(() => copyRepoPath(id))} />
              <MenuItem label="Copy Gitsu link" onClick={pick(() => copyGitsuLink(id))} />
              <MenuItem label="Find in repository list" onClick={pick(() => openModal('repo-picker', { filter: repo.name }))} />
              <MenuSep />
              <MenuItem label="Repository settings…" onClick={pick(() => openModal('repo-settings', id))} />
            </MenuShell>
          );
        }}
      </Show>

      <div class="titlebar-right">
        <button class="titlebar-btn" onClick={() => openModal('settings')} title={`Settings (${shortcutHint('settings')})`} aria-label="Settings">
          {Icon.gear(14)}
        </button>
      </div>
    </div>
  );
}
