import { createResource, createSignal, For, Show } from 'solid-js';
import { getVersion } from '@tauri-apps/api/app';
import { ModalFrame } from './modals/ModalFrame';
import { closeModal, openModal, activeModal, appSettings, updateAppSettings, resetAppSettings } from '../stores/appStore';
import { confirm } from './ConfirmDialog';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import type { AppSettings } from '../stores/appStore';
import { ProviderSettings } from './ProviderSettings';
import { GitProfileManager } from './GitProfileManager';
import { getActiveRepo } from '../stores/repoStore';
import { shortcutRows } from '../shortcuts';
import { validateRefName } from '../utils/refNames';

type Tab = 'appearance' | 'general' | 'git' | 'ai' | 'accounts' | 'shortcuts' | 'about';

const TABS: { id: Tab; label: string }[] = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'general',    label: 'General' },
  { id: 'git',        label: 'Git' },
  { id: 'ai',         label: 'AI' },
  { id: 'accounts',   label: 'Accounts' },
  { id: 'shortcuts',  label: 'Shortcuts' },
  { id: 'about',      label: 'About' },
];

const THEMES: { id: AppSettings['theme']; label: string }[] = [
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
  { id: 'system', label: 'System' },
];

const DENSITIES: AppSettings['density'][] = ['compact', 'regular', 'comfy'];

export function SettingsPanel() {
  const initial = activeModal()?.props;
  const [activeTab, setActiveTab] = createSignal<Tab>(
    TABS.some(t => t.id === initial) ? (initial as Tab) : 'appearance',
  );
  const s = appSettings;
  const [version] = createResource(() => getVersion().catch(() => null));
  const [fetchDraft, setFetchDraft] = createSignal<string | null>(null);

  const fetchError = () => {
    const v = fetchDraft();
    if (v === null) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) return 'Enter a whole number of seconds';
    if (n > 0 && n < 30) return 'Minimum is 30 seconds (or 0 to disable)';
    return null;
  };

  const commitFetch = () => {
    const v = fetchDraft();
    if (v === null || fetchError()) return;
    updateAppSettings({ auto_fetch_interval_secs: Number(v) });
    setFetchDraft(null);
  };

  const branchError = () => validateRefName(s().default_branch || '', 'branch');

  async function resetAll() {
    const ok = await confirm({
      title: 'Reset all settings?',
      message: 'Theme, density, identity, auto-fetch, terminal and confirmation preferences go back to their defaults. Accounts, AI keys and Git profiles are kept.',
      confirmLabel: 'Reset settings',
      dangerConfirm: true,
    });
    if (!ok) return;
    try {
      await resetAppSettings();
      setFetchDraft(null);
      showToast('Settings reset to defaults', 'success');
    } catch (e) {
      toastError(e, 'Could not reset settings');
    }
  }

  return (
    <ModalFrame title="Settings" width="820px" footer={
      <>
        <button class="btn-secondary settings-reset-btn" onClick={resetAll}>Reset to defaults</button>
        <button class="btn-primary" onClick={() => { commitFetch(); closeModal(); }}>Done</button>
      </>
    }>
      <div class="settings-layout">
        <nav class="settings-nav" role="tablist">
          <For each={TABS}>
            {(tab) => (
              <button
                class="settings-nav-item"
                role="tab"
                aria-selected={activeTab() === tab.id}
                classList={{ active: activeTab() === tab.id }}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            )}
          </For>
        </nav>

        <div class="settings-content">

          <Show when={activeTab() === 'appearance'}>
            <div class="settings-section" style="padding-top:8px">
              <h3 class="settings-section-title">Theme</h3>
              <div class="theme-cards">
                <For each={THEMES}>
                  {(t) => (
                    <button
                      class="theme-card"
                      data-theme-option={t.id}
                      aria-pressed={s().theme === t.id}
                      classList={{ active: s().theme === t.id }}
                      onClick={() => updateAppSettings({ theme: t.id })}
                    >
                      <div class="theme-card-preview" data-theme={t.id} />
                      <span>{t.label}</span>
                    </button>
                  )}
                </For>
              </div>
              <Show when={s().theme === 'system'}>
                <p class="settings-hint">Follows your operating system's light / dark mode, live.</p>
              </Show>

              <h3 class="settings-section-title" style="margin-top:20px">Density</h3>
              <div class="filter-scope">
                <For each={DENSITIES}>
                  {(d) => (
                    <button
                      class="scope-btn"
                      data-density-option={d}
                      aria-pressed={s().density === d}
                      classList={{ active: s().density === d }}
                      onClick={() => updateAppSettings({ density: d })}
                    >{d}</button>
                  )}
                </For>
              </div>
            </div>
          </Show>

          <Show when={activeTab() === 'general'}>
            <div class="settings-section modal-form" style="padding-top:8px">
              <label class="form-label" for="settings-autofetch">Auto-fetch interval (seconds)</label>
              <input
                id="settings-autofetch"
                class="form-input"
                type="number"
                style="width:120px"
                min="0" max="86400" step="30"
                value={fetchDraft() ?? String(s().auto_fetch_interval_secs)}
                onInput={e => setFetchDraft(e.currentTarget.value)}
                onBlur={commitFetch}
                onKeyDown={e => { if (e.key === 'Enter') commitFetch(); }}
              />
              <Show when={fetchError()} fallback={
                <p class="settings-hint">
                  {s().auto_fetch_interval_secs > 0
                    ? `Fetches the active repository every ${s().auto_fetch_interval_secs}s. 0 disables auto-fetch.`
                    : 'Auto-fetch is disabled.'}
                </p>
              }>
                <p class="settings-hint error">{fetchError()}</p>
              </Show>

              <label class="form-checkbox" style="margin-top:12px">
                <input
                  type="checkbox"
                  checked={s().confirm_destructive_ops}
                  onChange={e => updateAppSettings({ confirm_destructive_ops: e.currentTarget.checked })}
                />
                Ask for confirmation before destructive operations (delete branch/tag, drop stash…)
              </label>

              <label class="form-label" style="margin-top:16px" for="settings-shell">Terminal shell</label>
              <input
                id="settings-shell"
                class="form-input mono"
                placeholder="Automatic (pwsh → powershell → cmd)"
                value={s().terminal_shell}
                onInput={e => updateAppSettings({ terminal_shell: e.currentTarget.value })}
              />
              <p class="settings-hint">Path or command of the shell used by the integrated terminal, e.g. <code>bash</code> or <code>C:\Program Files\Git\bin\bash.exe</code>. Applies to newly opened terminals.</p>
            </div>
          </Show>

          <Show when={activeTab() === 'git'}>
            <div class="settings-section modal-form" style="padding-top:8px">
              <p class="settings-hint">Used for commits when the repository has no <code>user.name</code> / <code>user.email</code> in its Git config.</p>
              <label class="form-label">Author name</label>
              <input
                class="form-input"
                value={s().author_name}
                placeholder="Your Name"
                onInput={e => updateAppSettings({ author_name: e.currentTarget.value })}
              />
              <label class="form-label" style="margin-top:12px">Author email</label>
              <input
                class="form-input"
                type="email"
                value={s().author_email}
                placeholder="you@example.com"
                onInput={e => updateAppSettings({ author_email: e.currentTarget.value })}
              />
              <label class="form-label" style="margin-top:12px">Default base branch</label>
              <input
                class="form-input mono"
                style="width:200px"
                value={s().default_branch}
                placeholder="main"
                onInput={e => updateAppSettings({ default_branch: e.currentTarget.value.trim() })}
              />
              <Show when={s().default_branch && branchError()} fallback={
                <p class="settings-hint">Proposed as the pull request base when the remote does not advertise its default branch.</p>
              }>
                <p class="settings-hint error">{branchError()}</p>
              </Show>
              <label class="form-checkbox" style="margin-top:12px">
                <input
                  type="checkbox"
                  checked={s().gpg_sign_commits}
                  onChange={e => updateAppSettings({ gpg_sign_commits: e.currentTarget.checked })}
                />
                Sign commits with GPG
              </label>
            </div>
          </Show>

          <Show when={activeTab() === 'ai'}>
            <div class="settings-section" style="padding-top:8px">
              <p class="settings-hint">
                Provider, model and API key used for AI commit messages, pull request descriptions, tag release notes and semantic search.
                Keys are stored in the OS keychain.
              </p>
              <div>
                <button class="btn-secondary" onClick={() => openModal('ai-settings')}>Configure AI provider…</button>
              </div>
            </div>
          </Show>

          <Show when={activeTab() === 'accounts'}>
            <div class="settings-accounts">
              <ProviderSettings />
              <Show when={getActiveRepo()?.id} keyed fallback={<p class="settings-hint">Open a repository to apply a Git profile to it.</p>}>
                {(id) => (
                  <>
                    <div class="settings-divider" />
                    <GitProfileManager repoId={id} />
                  </>
                )}
              </Show>
            </div>
          </Show>

          <Show when={activeTab() === 'shortcuts'}>
            <div class="shortcuts-grid" style="padding-top:8px">
              <For each={[...shortcutRows(), { action: 'Close dialog / panel', kbd: 'Esc' }]}>
                {(item) => (
                  <div class="shortcut-row">
                    <span class="shortcut-action">{item.action}</span>
                    <kbd class="shortcut-kbd">{item.kbd}</kbd>
                  </div>
                )}
              </For>
            </div>
          </Show>

          <Show when={activeTab() === 'about'}>
            <div class="settings-section" style="padding-top:8px">
              <h3 class="settings-section-title">Gitsu</h3>
              <p class="settings-hint">Version <code>{version() ?? '—'}</code></p>
              <p class="settings-hint">A fast, AI-augmented Git client built with Tauri and SolidJS.</p>
            </div>
          </Show>

        </div>
      </div>
    </ModalFrame>
  );
}
