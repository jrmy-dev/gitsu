import { createEffect, createResource, createSignal, For, Show } from 'solid-js';
import { GitConfigEditor } from './GitConfigEditor';
import { SigningSettings } from './SigningSettings';
import { SyncSettings } from './SyncSettings';
import { HostingHostsSettings } from './HostingHostsSettings';
import { UiPreferences } from './UiPreferences';
import { sendNotification } from '../utils/notifications';
import { forgetSavedCredentials, setBackgroundNotifications } from '../actions/settingsActions';
import { checkForUpdates } from '../stores/updateStore';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from './modals/ModalFrame';
import { closeModal, openModal, activeModal, appSettings, updateAppSettings, resetAppSettings } from '../stores/appStore';
import { confirm } from './ConfirmDialog';
import { showToast } from './Toast';
import { toastError } from '../utils/errorHandler';
import type { AppSettings } from '../stores/appStore';
import { ProviderSettings } from './ProviderSettings';
import { GitProfileManager } from './GitProfileManager';
import { getActiveRepo } from '../stores/repoStore';
import { ShortcutSettings } from './ShortcutSettings';
import { EditorSettings } from './EditorSettings';
import { ToolsSettings } from './ToolsSettings';
import { GraphSettings } from './GraphSettings';
import { TerminalSettings } from './TerminalSettings';
import { AgentSettings } from './AgentSettings';
import { SubmoduleGlobalSettings } from './repoTools/SubmoduleDialogs';
import { validateRefName } from '../utils/refNames';
import { AUTO_MODEL } from '../utils/aiModels';
import { openExternal } from '../utils/external';
import { fetchIntervalError } from '../utils/settingsValidation';

type Tab = 'appearance' | 'editor' | 'graph' | 'terminal' | 'agents' | 'general' | 'git' | 'gitconfig' | 'signing' | 'tools' | 'ssh' | 'ai' | 'accounts' | 'shortcuts' | 'about';

const TABS: { id: Tab; label: string }[] = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'editor',     label: 'Editor' },
  { id: 'graph',      label: 'Graph' },
  { id: 'terminal',   label: 'Terminal' },
  { id: 'agents',     label: 'Agents' },
  { id: 'general',    label: 'General' },
  { id: 'git',        label: 'Git' },
  { id: 'gitconfig',  label: 'Git config' },
  { id: 'signing',    label: 'Signing' },
  { id: 'tools',      label: 'Tools' },
  { id: 'ssh',        label: 'Authentication' },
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
  const [aiStatus] = createResource(() => invoke<{ provider: string; model: string; has_key: boolean }>('cmd_get_ai_settings')
    .then(d => ({ provider: d.provider, model: d.model === AUTO_MODEL ? 'auto' : d.model, ready: d.has_key || d.provider === 'ollama' }))
    .catch(() => null));
  const [fetchDraft, setFetchDraft] = createSignal<string | null>(null);

  const fetchError = () => {
    const v = fetchDraft();
    return v === null ? null : fetchIntervalError(v);
  };

  const commitFetch = () => {
    const v = fetchDraft();
    if (v === null || fetchError()) return;
    updateAppSettings({ auto_fetch_interval_secs: Number(v) });
    setFetchDraft(null);
  };

  const branchError = () => validateRefName(s().default_branch || '', 'branch');

  let contentRef: HTMLDivElement | undefined;
  // Each tab starts at the top; a stale offset left the previous tab's scroll position (blank pane).
  createEffect(() => { activeTab(); contentRef?.scrollTo({ top: 0 }); });
  const tabLabel = () => TABS.find(t => t.id === activeTab())?.label ?? '';

  const [checking, setChecking] = createSignal(false);
  const [checkResult, setCheckResult] = createSignal<string | null>(null);
  async function checkNow() {
    setChecking(true);
    setCheckResult(null);
    try {
      const found = await checkForUpdates(true);
      setCheckResult(found ? `Gitsu ${found.version} is available (see the bar at the bottom of the window).` : 'Gitsu is up to date.');
    } catch (e) {
      setCheckResult(null);
      toastError(e, 'Could not check for updates');
    } finally {
      setChecking(false);
    }
  }

  async function testNotification() {
    try {
      await sendNotification('Gitsu notifications work', 'Long operations that end while Gitsu is in the background are reported like this.');
    } catch (e) {
      toastError(e, 'Could not show a notification');
    }
  }

  async function resetAll() {
    const ok = await confirm({
      title: 'Reset all settings?',
      message: 'Every Gitsu setting (theme, density, editor, terminal, identity, auto-fetch, key bindings, confirmations…) goes back to its default. Your Git config files, accounts, AI keys and Git profiles are not changed.',
      confirmLabel: 'Reset all settings',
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
        <button class="btn-secondary settings-reset-btn" title="Resets every Gitsu setting; Git config, accounts and AI keys are kept" onClick={resetAll}>Reset all settings…</button>
        <button class="btn-secondary" onClick={() => { commitFetch(); closeModal(); }}>Done</button>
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
                ref={el => createEffect(() => { if (activeTab() === tab.id) el.scrollIntoView({ block: 'nearest' }); })}
                classList={{ active: activeTab() === tab.id }}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            )}
          </For>
        </nav>

        <div class="settings-content" ref={contentRef}>
          <h2 class="settings-tab-title">{tabLabel()}</h2>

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

              <UiPreferences />
            </div>
          </Show>

          <Show when={activeTab() === 'editor'}>
            <EditorSettings />
          </Show>

          <Show when={activeTab() === 'tools'}>
            <ToolsSettings />
          </Show>

          <Show when={activeTab() === 'graph'}>
            <GraphSettings />
          </Show>

          <Show when={activeTab() === 'terminal'}>
            <TerminalSettings />
          </Show>

          <Show when={activeTab() === 'agents'}>
            <AgentSettings />
          </Show>

          <Show when={activeTab() === 'general'}>
            <div class="settings-section modal-form" style="padding-top:8px">
              <label class="form-label" for="settings-autofetch">Auto-fetch interval</label>
              <div class="lc-row">
                <input
                  id="settings-autofetch"
                  class="form-input"
                  classList={{ invalid: !!fetchError() }}
                  aria-invalid={!!fetchError()}
                  inputmode="numeric"
                  style="width:120px"
                  value={fetchDraft() ?? String(s().auto_fetch_interval_secs)}
                  onInput={e => setFetchDraft(e.currentTarget.value)}
                  onBlur={commitFetch}
                  onKeyDown={e => { if (e.key === 'Enter') commitFetch(); }}
                />
                <span class="settings-hint">seconds</span>
                <Show when={fetchError()}>
                  <button class="link-btn" type="button" onClick={() => setFetchDraft(null)}>Revert to {s().auto_fetch_interval_secs}</button>
                </Show>
              </div>
              <Show when={fetchError()} fallback={
                <p class="settings-hint">
                  {s().auto_fetch_interval_secs > 0
                    ? `Fetches the active repository every ${s().auto_fetch_interval_secs}s. 0 disables auto-fetch.`
                    : 'Auto-fetch is disabled.'}
                </p>
              }>
                <p class="settings-hint error" role="alert">{fetchError()}. The previous value ({s().auto_fetch_interval_secs}s) stays in effect.</p>
              </Show>

              <SyncSettings />

              <label class="form-checkbox" style="margin-top:12px">
                <input
                  type="checkbox"
                  checked={s().confirm_destructive_ops}
                  onChange={e => updateAppSettings({ confirm_destructive_ops: e.currentTarget.checked })}
                />
                Ask for confirmation before destructive operations (delete branch/tag, drop stash…)
              </label>

              <label class="form-checkbox" style="margin-top:12px">
                <input
                  type="checkbox"
                  checked={s().notify_background_ops}
                  onChange={e => void setBackgroundNotifications(e.currentTarget.checked)}
                />
                Desktop notifications when a long operation ends in the background
              </label>
              <p class="settings-hint">
                Fetch, pull, push, clone, rebase and Git LFS operations that take more than 2 seconds and end while Gitsu is not the active window.
                If nothing appears, allow notifications for Gitsu in the system settings.{' '}
                <button class="link-btn" type="button" onClick={() => void testNotification()}>Send a test notification</button>
              </p>

              <label class="form-checkbox" style="margin-top:12px">
                <input
                  type="checkbox"
                  checked={s().group_worktree_tabs}
                  onChange={e => updateAppSettings({ group_worktree_tabs: e.currentTarget.checked })}
                />
                Group worktree tabs (keep worktrees of the same repository next to each other)
              </label>

</div>
          </Show>

          <Show when={activeTab() === 'git'}>
            <div class="settings-section modal-form" style="padding-top:8px">
              <p class="settings-hint">Used for commits when the repository has no <code>user.name</code> / <code>user.email</code> in its Git config.</p>
              <label class="form-label" for="settings-author-name">Author name</label>
              <input
                id="settings-author-name"
                class="form-input"
                value={s().author_name}
                placeholder="Your Name"
                onInput={e => updateAppSettings({ author_name: e.currentTarget.value })}
              />
              <label class="form-label" for="settings-author-email" style="margin-top:12px">Author email</label>
              <input
                id="settings-author-email"
                class="form-input"
                type="email"
                value={s().author_email}
                placeholder="you@example.com"
                onInput={e => updateAppSettings({ author_email: e.currentTarget.value })}
              />
              <label class="form-label" for="settings-default-branch" style="margin-top:12px">Default base branch</label>
              <input
                id="settings-default-branch"
                class="form-input mono"
                style="width:200px"
                value={s().default_branch}
                placeholder="main"
                classList={{ invalid: !!(s().default_branch && branchError()) }}
                aria-invalid={!!(s().default_branch && branchError())}
                aria-describedby="settings-default-branch-hint"
                onInput={e => updateAppSettings({ default_branch: e.currentTarget.value.trim() })}
              />
              <Show when={s().default_branch && branchError()} fallback={
                <p class="settings-hint" id="settings-default-branch-hint">Proposed as the pull request base when the remote does not advertise its default branch.</p>
              }>
                <p class="settings-hint error" id="settings-default-branch-hint" role="alert">{branchError()}</p>
              </Show>
              <p class="settings-hint" style="margin-top:12px">Commit and tag signing is configured in the <button class="link-btn" type="button" onClick={() => setActiveTab('signing')}>Signing</button> tab.</p>
              <label class="form-checkbox" style="margin-top:12px">
                <input
                  type="checkbox"
                  checked={s().skip_hooks_by_default}
                  onChange={e => updateAppSettings({ skip_hooks_by_default: e.currentTarget.checked })}
                />
                Skip the pre-commit, commit-msg and pre-merge-commit hooks by default (--no-verify)
              </label>
              <p class="settings-hint">Gitsu runs the repository's hooks (pre-commit, commit-msg, pre-push…) like the Git CLI, which needs Git 2.36 or later. This only sets the initial state of the composer's “Skip hooks” option; pushes always run pre-push.</p>
              <label class="form-checkbox" style="margin-top:12px">
                <input
                  type="checkbox"
                  checked={s().strip_comment_lines}
                  onChange={e => updateAppSettings({ strip_comment_lines: e.currentTarget.checked })}
                />
                Strip comment lines from commit messages when the repository has a commit template
              </label>
              <label class="form-checkbox" style="margin-top:16px">
                <input
                  type="checkbox"
                  checked={s().conflict_prediction}
                  onChange={e => updateAppSettings({ conflict_prediction: e.currentTarget.checked })}
                />
                Predict conflicts with the upstream and target branches
              </label>
              <label class="form-label" for="settings-conflict-targets" style="margin-top:8px">Target branches</label>
              <input
                id="settings-conflict-targets"
                class="form-input mono"
                placeholder="Default branch of the remote (main, master or develop)"
                disabled={!s().conflict_prediction}
                value={s().conflict_prediction_targets}
                onChange={e => updateAppSettings({ conflict_prediction_targets: e.currentTarget.value })}
              />
              <p class="settings-hint">Comma-separated, e.g. "main, develop" (the remote branch is used when it exists). The check merges in memory, without touching your files, and shows a warning in the status bar when the current branch would conflict.</p>
            </div>
            <SubmoduleGlobalSettings />
          </Show>

          <Show when={activeTab() === 'gitconfig'}>
            <GitConfigEditor />
          </Show>

          <Show when={activeTab() === 'signing'}>
            <SigningSettings />
          </Show>

          <Show when={activeTab() === 'ssh'}>
            <div class="settings-section modal-form" style="padding-top:8px">
              <p class="settings-hint">How Gitsu signs in to remotes. Tokens for GitHub, GitLab and Bitbucket are in the <button class="link-btn" type="button" onClick={() => setActiveTab('accounts')}>Accounts</button> tab.</p>
              <label class="form-label" for="settings-ssh-key">SSH private key</label>
              <input
                id="settings-ssh-key"
                class="form-input mono"
                placeholder="Optional, e.g. ~/.ssh/id_work"
                value={s().ssh_private_key}
                onInput={e => updateAppSettings({ ssh_private_key: e.currentTarget.value })}
              />
              <p class="settings-hint">
                Tried first for SSH remotes, before the agent and <code>~/.ssh/id_ed25519</code>, <code>id_ecdsa</code>, <code>id_rsa</code>.
                <Show when={s().ssh_private_key.trim()}>{' '}Public key: <code>{s().ssh_private_key.trim()}.pub</code> (when present).</Show>
                {' '}Encrypted keys ask for their passphrase, kept in memory until Gitsu quits.
              </p>
              <label class="form-checkbox" style="margin-top:12px">
                <input
                  type="checkbox"
                  checked={s().use_ssh_agent}
                  onChange={e => updateAppSettings({ use_ssh_agent: e.currentTarget.checked })}
                />
                Use the local SSH agent (OpenSSH agent, Pageant, ssh-agent)
              </label>
              <label class="form-checkbox" style="margin-top:12px">
                <input
                  type="checkbox"
                  checked={s().use_credential_helper}
                  onChange={e => updateAppSettings({ use_credential_helper: e.currentTarget.checked })}
                />
                Use the Git credential helper for HTTPS remotes
              </label>
              <label class="form-checkbox" style="margin-top:12px">
                <input
                  type="checkbox"
                  checked={s().use_integrated_auth}
                  onChange={e => updateAppSettings({ use_integrated_auth: e.currentTarget.checked })}
                />
                Use Windows integrated authentication (NTLM/Kerberos)
              </label>
              <p class="settings-hint">
                Signs in to HTTPS servers that ask for it with your Windows account, as on a corporate network. Off by default:
                any server you fetch from could request it.
              </p>
              <p class="settings-hint">
                When automatic authentication fails, fetch, pull, push and clone started by you ask for a username and password or token;
                "Remember" stores them through the credential helper. Unknown SSH hosts and untrusted certificates are shown for confirmation.
                Auto-fetch never asks. Worktree, submodule and Git LFS commands run by the Git CLI cannot prompt.
              </p>
              <div class="lc-row" style="margin-top:12px">
                <button class="btn-secondary" onClick={() => void forgetSavedCredentials()}>Forget saved credentials…</button>
                <span class="lc-dim">Logins remembered by Gitsu and connected account tokens. SSH keys and AI keys are kept.</span>
              </div>
            </div>
          </Show>

          <Show when={activeTab() === 'ai'}>
            <div class="settings-section">
              <p class="settings-hint">
                Optional. Provider, model and API key used for AI commit messages, pull request descriptions and tag release notes.
                Keys are stored in the OS keychain.
              </p>
              <p class="settings-hint notice">
                <Show when={aiStatus()} fallback="Provider: checking…">
                  {(st) => <>Provider: <strong>{st().provider}</strong>{st().model ? <> · model <code>{st().model}</code></> : null} · {st().ready ? 'ready' : 'API key missing'}</>}
                </Show>
              </p>
              <div>
                <button class="btn-secondary" onClick={() => openModal('ai-settings')}>Configure AI provider…</button>
              </div>
            </div>
          </Show>

          <Show when={activeTab() === 'accounts'}>
            <div class="settings-accounts">
              <ProviderSettings />
              <div class="settings-divider" />
              <HostingHostsSettings />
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
            <ShortcutSettings />
          </Show>

          <Show when={activeTab() === 'about'}>
            <div class="settings-section">
              <div class="about-head">
                <img src="/favicon.svg" alt="" />
                <div>
                  <div class="about-name">Gitsu</div>
                  <div class="about-version">Version {version() ?? '—'}</div>
                </div>
              </div>
              <p class="settings-hint">A fast, full-featured desktop Git client with optional AI assistance. Free and open source, no account required.</p>
              <div class="about-links">
                <span class="settings-hint">License: MIT</span>
                <button class="link-btn" type="button" onClick={() => void openExternal('https://github.com/jrmy-dev/gitsu')}>Source code on GitHub</button>
              </div>
              <div class="lc-row" style="margin-top:8px">
                <button class="btn-secondary" onClick={() => openModal('whats-new')}>What's new</button>
                <button class="btn-secondary" onClick={() => openModal('logs')}>View logs</button>
                <button class="btn-secondary" disabled={checking()} onClick={() => void checkNow()}>{checking() ? 'Checking…' : 'Check for updates'}</button>
              </div>
              <Show when={checkResult()}><p class="settings-hint notice" role="status">{checkResult()}</p></Show>
              <label class="form-checkbox" style="margin-top:12px">
                <input type="checkbox" checked={s().check_for_updates} onChange={e => updateAppSettings({ check_for_updates: e.currentTarget.checked })} />
                Check for updates automatically (shortly after startup, then every 6 hours)
              </label>
              <p class="settings-hint">Gitsu asks GitHub for its latest release. Builds signed for updates download, verify and install it; other builds link to the release page.</p>
            </div>
          </Show>

        </div>
      </div>
    </ModalFrame>
  );
}
