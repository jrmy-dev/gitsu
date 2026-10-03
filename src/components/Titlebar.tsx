import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import type { JSX } from 'solid-js';
import { openRepos, activeRepoId, closeRepo, switchRepo } from '../stores/repoStore';
import type { ManagedRepo } from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import { toastError } from '../utils/errorHandler';
import { shortcutHint } from '../shortcuts';
import { disambiguateRepoNames } from '../utils/shellUtils';
import { Icon } from '../icons';
import { MenuShell, MenuItem } from './graph/GraphMenu';

function tabTitle(repo: ManagedRepo): string {
  if (repo.missing) return `${repo.path}\nFolder not found — open the tab to locate or remove it`;
  const changes = repo.staged_count + repo.unstaged_count + (repo.untracked_count ?? 0) + (repo.conflicted_count ?? 0);
  return `${repo.path}\n${repo.branch}${changes ? ` · ${changes} changed file${changes === 1 ? '' : 's'}` : ''}`;
}

export function Titlebar(): JSX.Element {
  const hints = createMemo(() => disambiguateRepoNames(openRepos()));
  let tabsEl!: HTMLDivElement;
  const [overflowing, setOverflowing] = createSignal(false);
  const [listMenu, setListMenu] = createSignal<{ x: number; y: number } | null>(null);

  const measure = () => { if (tabsEl) setOverflowing(tabsEl.scrollWidth > tabsEl.clientWidth + 1); };
  onMount(() => {
    const ro = new ResizeObserver(measure);
    ro.observe(tabsEl);
    onCleanup(() => ro.disconnect());
  });
  // Re-measure when tabs change and keep the active tab scrolled into view.
  createEffect(() => {
    openRepos(); hints();
    const id = activeRepoId();
    queueMicrotask(() => {
      measure();
      if (id) tabsEl?.querySelector<HTMLElement>('.repo-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  });

  async function close(repoId: string) {
    try {
      await closeRepo(repoId);
    } catch (e) {
      toastError(e, 'Could not close repository');
    }
  }

  return (
    <div class="titlebar" data-tauri-drag-region>
      <div class="titlebar-tabs" role="tablist" aria-label="Open repositories" ref={tabsEl} data-tauri-drag-region>
        <For each={openRepos()}>
          {(repo) => (
            <div
              class="repo-tab"
              role="tab"
              tabIndex={0}
              aria-selected={repo.id === activeRepoId()}
              classList={{ active: repo.id === activeRepoId(), missing: !!repo.missing }}
              title={tabTitle(repo)}
              onClick={() => { if (repo.id !== activeRepoId()) switchRepo(repo.id); }}
              // Middle-click closes a tab, as in browsers and GitKraken.
              onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); void close(repo.id); } }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchRepo(repo.id); }
                else if (e.key === 'Delete') { e.preventDefault(); void close(repo.id); }
              }}
            >
              <span
                class="repo-tab-dot"
                classList={{ dirty: repo.is_dirty }}
                title={repo.is_dirty ? 'Uncommitted changes' : 'Clean'}
              />
              <span class="repo-tab-name">{repo.name}</span>
              <Show when={hints()[repo.id]}>
                <span class="repo-tab-hint">{hints()[repo.id]}</span>
              </Show>
              <Show when={repo.branch}>
                <span class="repo-tab-branch">{repo.branch}</span>
              </Show>
              <button
                class="repo-tab-close"
                tabIndex={-1}
                onClick={(e) => { e.stopPropagation(); void close(repo.id); }}
                aria-label={`Close ${repo.name}`}
                title="Close tab (Delete)"
              >×</button>
            </div>
          )}
        </For>
      </div>
      <Show when={overflowing()}>
        <button
          class="titlebar-btn repo-tab-overflow"
          title="All open repositories"
          aria-label="All open repositories"
          aria-haspopup="menu"
          onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setListMenu({ x: r.left, y: r.bottom + 4 }); }}
        >{Icon.chev(12)}</button>
      </Show>
      <button
        class="repo-tab-new"
        onClick={() => openModal('repo-picker')}
        title={`Open or clone a repository (${shortcutHint('openRepo')})`}
        aria-label="Open repository…"
      >+</button>
      <Show when={listMenu()} keyed>
        {(m) => (
          <MenuShell x={m.x} y={m.y} onClose={() => setListMenu(null)}>
            <For each={openRepos()}>
              {(repo) => (
                <MenuItem
                  label={`${repo.id === activeRepoId() ? '✓ ' : ''}${repo.name}${hints()[repo.id] ? ` (${hints()[repo.id]})` : ''}`}
                  hint={repo.branch}
                  onClick={() => { setListMenu(null); if (repo.id !== activeRepoId()) switchRepo(repo.id); }}
                />
              )}
            </For>
          </MenuShell>
        )}
      </Show>

      <div class="titlebar-right">
        <button class="titlebar-btn" onClick={() => openModal('settings')} title={`Settings (${shortcutHint('settings')})`} aria-label="Settings">
          {Icon.gear(14)}
        </button>
      </div>
    </div>
  );
}
