import { For, Show, createSignal } from 'solid-js';
import { openModal } from '../stores/appStore';
import { setManagementOpen } from '../stores/repoLibrary';
import { loadRecentRepos, openRepo } from '../stores/repoStore';
import { toastError } from '../utils/errorHandler';
import { middleTruncatePath } from '../utils/shellUtils';
import { shortcutHint } from '../shortcuts';
import { Icon, GitsuMark } from '../icons';

const MAX_RECENT = 6;

/** Center empty state (first run or every tab closed): open / clone, recent repositories, keyboard tips. */
export function WelcomeScreen() {
  const recent = () => loadRecentRepos().slice(0, MAX_RECENT);
  const [busy, setBusy] = createSignal<string | null>(null);

  async function openRecent(path: string) {
    if (busy()) return;
    setBusy(path);
    try {
      await openRepo(path);
    } catch (e) {
      toastError(e, 'Could not open repository');
    } finally {
      setBusy(null);
    }
  }

  const tips = () => [
    { keys: shortcutHint('palette'), text: 'Command palette' },
    { keys: shortcutHint('openRepo'), text: 'Open a repository' },
    { keys: shortcutHint('search'), text: 'Search history' },
    { keys: shortcutHint('fetch'), text: 'Fetch' },
    { keys: shortcutHint('pull'), text: 'Pull' },
    { keys: shortcutHint('push'), text: 'Push' },
    { keys: shortcutHint('terminal'), text: 'Terminal' },
    { keys: shortcutHint('settings'), text: 'Settings' },
  ].filter((t) => t.keys);

  // Sub-lines live in the tooltip so the list reads as one column of commands.
  const actions = () => [
    { id: 'cloneRepo', label: 'Clone repository…', title: 'From GitHub, GitLab, Bitbucket or any URL', icon: Icon.cloud(16), run: () => openModal('repo-picker', 'clone') },
    { id: 'initRepo', label: 'New repository…', title: '.gitignore, license, README, optional GitHub, GitLab or Bitbucket remote', icon: Icon.plus(16), run: () => openModal('init-repo') },
    { id: 'repoManagement', label: 'Manage repositories…', title: 'Favorites, project folders, workspaces, fetch or pull all', icon: Icon.worktree(16), run: () => setManagementOpen(true) },
  ];

  return (
    <div class="welcome">
      <div class="welcome-inner">
        <header class="welcome-head">
          <span class="welcome-mark" aria-hidden="true"><GitsuMark size={32} accent="var(--fg-3)" /></span>
          <h1 class="welcome-title">Welcome to Gitsu</h1>
          <p class="welcome-sub">Open a repository to see its history, branches and working tree.</p>
        </header>

        <div class="welcome-primary">
          <button
            class="btn-primary"
            data-tip="Open a repository on this computer"
            data-tip-kbd={shortcutHint('openRepo') || undefined}
            onClick={() => openModal('repo-picker')}
          >Open repository…</button>
        </div>

        <ul class="welcome-actions">
          <For each={actions()}>
            {(a) => (
              <li>
                <button class="welcome-action" title={a.title} onClick={a.run}>
                  <span class="welcome-action-icon" aria-hidden="true">{a.icon}</span>
                  <span class="welcome-action-title">{a.label}</span>
                  <Show when={shortcutHint(a.id)}>
                    {(k) => <kbd class="welcome-action-kbd">{k()}</kbd>}
                  </Show>
                </button>
              </li>
            )}
          </For>
        </ul>
        <p class="welcome-drop-hint">or drop a folder on the window</p>

        <Show when={recent().length > 0}>
          <section class="welcome-section" aria-labelledby="welcome-recent">
            <h2 class="welcome-section-title" id="welcome-recent">Recent</h2>
            <ul class="welcome-recent">
              <For each={recent()}>
                {(r) => (
                  <li>
                    <button
                      class="welcome-recent-row"
                      classList={{ busy: busy() === r.path }}
                      title={r.path}
                      onClick={() => void openRecent(r.path)}
                    >
                      <span class="welcome-recent-tile" aria-hidden="true">{r.name.slice(0, 1).toUpperCase()}</span>
                      <span class="welcome-recent-name">{r.name}</span>
                      <span class="welcome-recent-path">{middleTruncatePath(r.path, 64)}</span>
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </section>
        </Show>

        <details class="welcome-tips">
          <summary>Keyboard shortcuts</summary>
          <dl class="welcome-tips-list">
            <For each={tips()}>
              {(t) => (
                <>
                  <dt><kbd>{t.keys}</kbd></dt>
                  <dd>{t.text}</dd>
                </>
              )}
            </For>
          </dl>
        </details>
      </div>
    </div>
  );
}
