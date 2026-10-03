import { For, Show, createMemo } from 'solid-js';
import type { JSX } from 'solid-js';
import { openRepos, activeRepoId, closeRepo, switchRepo } from '../stores/repoStore';
import type { ManagedRepo } from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import { toastError } from '../utils/errorHandler';
import { shortcutHint } from '../shortcuts';
import { disambiguateRepoNames } from '../utils/shellUtils';

function tabTitle(repo: ManagedRepo): string {
  if (repo.missing) return `${repo.path}\nFolder not found — open the tab to locate or remove it`;
  const changes = repo.staged_count + repo.unstaged_count + (repo.untracked_count ?? 0) + (repo.conflicted_count ?? 0);
  return `${repo.path}\n${repo.branch}${changes ? ` · ${changes} changed file${changes === 1 ? '' : 's'}` : ''}`;
}

export function Titlebar(): JSX.Element {
  const hints = createMemo(() => disambiguateRepoNames(openRepos()));

  async function close(repoId: string) {
    try {
      await closeRepo(repoId);
    } catch (e) {
      toastError(e, 'Could not close repository');
    }
  }

  return (
    <div class="titlebar" data-tauri-drag-region>
      <div class="titlebar-tabs" role="tablist" data-tauri-drag-region>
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
                title="Close tab"
              >×</button>
            </div>
          )}
        </For>
        <button
          class="repo-tab-new"
          onClick={() => openModal('repo-picker')}
          title={`Open or clone a repository (${shortcutHint('openRepo')})`}
          aria-label="Open repository"
        >+</button>
      </div>

      <div class="titlebar-right">
        <button class="titlebar-btn" onClick={() => openModal('settings')} title={`Settings (${shortcutHint('settings')})`} aria-label="Settings">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="8" cy="8" r="2"/>
            <path d="M8 1.5v2M8 12.5v2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M1.5 8h2M12.5 8h2M3.5 12.5l1.4-1.4M11.1 4.9l1.4-1.4"/>
          </svg>
        </button>
      </div>
    </div>
  );
}
