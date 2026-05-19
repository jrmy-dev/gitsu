import type { JSX } from 'solid-js';
import { For, createSignal } from 'solid-js';
import { Icon } from '../icons';
import { openRepos, activeRepoId, switchRepo, closeRepo } from '../stores/repoStore';
import { RepoManager } from './RepoManager';

export function RepoTabs(): JSX.Element {
  const [showManager, setShowManager] = createSignal(false);

  return (
    <>
      <div
        style={{
          display: 'flex',
          "align-items": 'center',
          height: '36px',
          "min-height": '36px',
          "max-height": '36px',
          background: 'var(--bg-2)',
          "border-bottom": '1px solid var(--border-strong)',
          "overflow-x": 'auto',
          "overflow-y": 'hidden',
          "flex-shrink": 0,
          gap: '1px',
          padding: '0 4px',
        }}
      >
        <For each={openRepos()}>
          {(repo) => {
            const isActive = () => activeRepoId() === repo.id;
            return (
              <div
                title={repo.path}
                onClick={() => switchRepo(repo.id)}
                style={{
                  display: 'flex',
                  "align-items": 'center',
                  gap: '5px',
                  height: '28px',
                  padding: '0 8px 0 10px',
                  "border-radius": '5px',
                  cursor: 'pointer',
                  "flex-shrink": 0,
                  "max-width": '180px',
                  "user-select": 'none',
                  background: isActive() ? 'var(--accent-soft)' : 'transparent',
                  "border-left": isActive() ? '2px solid var(--accent)' : '2px solid transparent',
                  color: isActive() ? 'var(--fg)' : 'var(--fg-3)',
                  transition: 'background 0.12s, color 0.12s',
                }}
              >
                {/* dirty indicator */}
                {repo.is_dirty && (
                  <span
                    style={{
                      width: '6px',
                      height: '6px',
                      "border-radius": '50%',
                      background: 'var(--accent)',
                      "flex-shrink": 0,
                    }}
                  />
                )}

                <span
                  style={{
                    "font-size": '12px',
                    "font-weight": isActive() ? 600 : 400,
                    overflow: 'hidden',
                    "text-overflow": 'ellipsis',
                    "white-space": 'nowrap',
                    flex: 1,
                    "min-width": 0,
                  }}
                >
                  {repo.name}
                </span>

                <button
                  title="Close"
                  onClick={(e) => { e.stopPropagation(); closeRepo(repo.id); }}
                  style={{
                    display: 'flex',
                    "align-items": 'center',
                    "justify-content": 'center',
                    width: '16px',
                    height: '16px',
                    "border-radius": '3px',
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--fg-4)',
                    cursor: 'pointer',
                    padding: 0,
                    "flex-shrink": 0,
                  }}
                  onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--rem-soft, oklch(0.3 0.05 20))'; (e.currentTarget as HTMLButtonElement).style.color = 'var(--rem)'; }}
                  onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent'; (e.currentTarget as HTMLButtonElement).style.color = 'var(--fg-4)'; }}
                >
                  {Icon.cross(9)}
                </button>
              </div>
            );
          }}
        </For>

        {/* Open new repo */}
        <button
          title="Open repository"
          onClick={() => setShowManager(true)}
          style={{
            display: 'flex',
            "align-items": 'center',
            "justify-content": 'center',
            width: '26px',
            height: '26px',
            "border-radius": '5px',
            border: 'none',
            background: 'transparent',
            color: 'var(--fg-4)',
            cursor: 'pointer',
            "flex-shrink": 0,
            "margin-left": '2px',
          }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'var(--bg-2)'; (e.currentTarget as HTMLButtonElement).style.color = 'var(--fg-2)'; }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent'; (e.currentTarget as HTMLButtonElement).style.color = 'var(--fg-4)'; }}
        >
          {Icon.plus(13)}
        </button>
      </div>

      {showManager() && <RepoManager onClose={() => setShowManager(false)} />}
    </>
  );
}
