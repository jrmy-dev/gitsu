import type { JSX } from 'solid-js';
import { createSignal, For, Show } from 'solid-js';
import { GitsuMark, Icon } from '../icons';
import { openRepos, activeRepoId, switchRepo, closeRepo } from '../stores/repoStore';
import { RepoManager } from './RepoManager';

interface TitlebarProps {
  onSettings?: () => void;
}

export function Titlebar(props: TitlebarProps): JSX.Element {
  const [showManager, setShowManager] = createSignal(false);

  return (
    <>
      <div class="titlebar">
        <div class="app-icon"><GitsuMark size={18}/></div>
        <div class="tabs">
          <For each={openRepos()}>
            {(repo) => {
              const isActive = () => activeRepoId() === repo.id;
              return (
                <div
                  class={`tab${isActive() ? ' active' : ''}`}
                  title={repo.path}
                  onClick={() => switchRepo(repo.id)}
                >
                  {isActive() && <span class="ico-dot"/>}
                  <span class="name">{repo.name}</span>
                  {repo.is_dirty && (
                    <span style={{ width: '5px', height: '5px', "border-radius": '50%', background: 'var(--accent)', "flex-shrink": 0, "margin-right": '-2px' }} />
                  )}
                  <span
                    class="x"
                    onClick={(e) => { e.stopPropagation(); closeRepo(repo.id); }}
                  >
                    {Icon.cross(10)}
                  </span>
                </div>
              );
            }}
          </For>
          <button class="tab-add" title="Open repository" onClick={() => setShowManager(true)}>
            {Icon.plus(13)}
          </button>
        </div>
        <div class="right-cluster">
          <button class="icon-btn" title="Notifications">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 12V8a5 5 0 0110 0v4l1 1.5H2L3 12zM6 14a2 2 0 004 0"/>
            </svg>
            <span class="badge"/>
          </button>
          <button class="icon-btn" title="Settings" onClick={props.onSettings}>{Icon.settings(14)}</button>
        </div>
      </div>

      <Show when={showManager()}>
        <RepoManager onClose={() => setShowManager(false)} />
      </Show>
    </>
  );
}
