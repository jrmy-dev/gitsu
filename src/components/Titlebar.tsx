import { For } from 'solid-js';
import type { JSX } from 'solid-js';
import { openRepos, activeRepoId, closeRepo, switchRepo, openRepo } from '../stores/repoStore';
import { openModal } from '../stores/appStore';
import { showToast } from './Toast';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';

export function Titlebar(): JSX.Element {
  async function handleNewTab() {
    try {
      const path = await dialogOpen({ directory: true });
      if (typeof path === 'string') await openRepo(path);
    } catch (e: any) {
      showToast(e?.message ?? 'Could not open repository', 'error');
    }
  }

  return (
    <div class="titlebar" data-tauri-drag-region>
      {/* Repo tabs */}
      <div class="titlebar-tabs">
        <For each={openRepos()}>
          {(repo) => (
            <button
              class="repo-tab"
              classList={{ active: repo.id === activeRepoId() }}
              onClick={() => switchRepo(repo.id)}
            >
              <span
                class="repo-tab-dot"
                classList={{ dirty: repo.is_dirty }}
              />
              <span class="repo-tab-name">{repo.name}</span>
              <span
                class="repo-tab-close"
                role="button"
                tabIndex={0}
                onClick={(e) => { e.stopPropagation(); closeRepo(repo.id); }}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); closeRepo(repo.id); } }}
                aria-label="Close tab"
              >×</span>
            </button>
          )}
        </For>
        <button class="repo-tab-new" onClick={handleNewTab} title="Open repo (⌘O)">+</button>
      </div>

      {/* Right cluster */}
      <div class="titlebar-right">
        <button class="titlebar-btn" title="Notifications">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 11h8l-1-1.5V7a3 3 0 0 0-6 0v2.5L4 11Z"/>
            <path d="M6.5 13a1.5 1.5 0 0 0 3 0"/>
          </svg>
        </button>
        <button class="titlebar-btn" onClick={() => openModal('settings')} title="Settings (⌘,)">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="8" cy="8" r="2"/>
            <path d="M8 1.5v2M8 12.5v2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M1.5 8h2M12.5 8h2M3.5 12.5l1.4-1.4M11.1 4.9l1.4-1.4"/>
          </svg>
        </button>
      </div>
    </div>
  );
}
