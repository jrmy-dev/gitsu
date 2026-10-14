import { For, Show, createSignal } from 'solid-js';
import { openModal } from '../stores/appStore';
import { setManagementOpen } from '../stores/repoLibrary';
import { loadRecentRepos, openRepo } from '../stores/repoStore';
import { toastError } from '../utils/errorHandler';
import { middleTruncatePath } from '../utils/shellUtils';
import { shortcutHint } from '../shortcuts';
import { Icon, GitsuMark } from '../icons';

const MAX_RECENT = 6;

/** Center empty state (first run or every tab closed): open / clone, recent repositories, drop zone. */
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
    { keys: `${shortcutHint('fetch')} · ${shortcutHint('pull')} · ${shortcutHint('push')}`, text: 'Fetch · pull · push' },
    { keys: shortcutHint('terminal'), text: 'Toggle the terminal' },
    { keys: shortcutHint('settings'), text: 'Settings' },
  ];

  return (
    <div class="welcome">
      <div class="welcome-inner">
        <header class="welcome-head">
          <span class="welcome-mark" aria-hidden="true"><GitsuMark size={44} /></span>
          <h1 class="welcome-title">Welcome to Gitsu</h1>
          <p class="welcome-sub">Open a repository to see its history, branches and working tree.</p>
        </header>

        <div class="welcome-actions">
          <button class="welcome-action" onClick={() => openModal('repo-picker')}>
            <span class="welcome-action-icon" aria-hidden="true">{Icon.folder(18)}</span>
            <span class="welcome-action-text">
              <span class="welcome-action-title">Open repository…</span>
              <span class="welcome-action-sub">A folder on this computer · {shortcutHint('openRepo')}</span>
            </span>
          </button>
          <button class="welcome-action" onClick={() => openModal('repo-picker', 'clone')}>
            <span class="welcome-action-icon" aria-hidden="true">{Icon.cloud(18)}</span>
            <span class="welcome-action-text">
              <span class="welcome-action-title">Clone repository…</span>
              <span class="welcome-action-sub">From GitHub, GitLab, Bitbucket or any URL</span>
            </span>
          </button>
          <button class="welcome-action" onClick={() => openModal('init-repo')}>
            <span class="welcome-action-icon" aria-hidden="true">{Icon.plus(18)}</span>
            <span class="welcome-action-text">
              <span class="welcome-action-title">New repository…</span>
              <span class="welcome-action-sub">.gitignore, license, README, optional GitHub or GitLab remote</span>
            </span>
          </button>
          <button class="welcome-action" onClick={() => setManagementOpen(true)}>
            <span class="welcome-action-icon" aria-hidden="true">{Icon.worktree(18)}</span>
            <span class="welcome-action-text">
              <span class="welcome-action-title">Manage repositories…</span>
              <span class="welcome-action-sub">Favorites, project folders, workspaces, fetch or pull all</span>
            </span>
          </button>
        </div>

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

        <div class="welcome-drop" aria-hidden="true">
          {Icon.folder(14)} Drop a repository folder anywhere on the window to open it
        </div>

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
