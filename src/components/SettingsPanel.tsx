import { createEffect, createResource, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { GitConfigEditor } from './GitConfigEditor';
import { SigningSettings } from './SigningSettings';
import { SyncSettings } from './SyncSettings';
import { HostingHostsSettings } from './HostingHostsSettings';
import { UiPreferences } from './UiPreferences';
import { sendNotification } from '../utils/notifications';
import { forgetSavedCredentials, setBackgroundNotifications } from '../actions/settingsActions';
import { checkForUpdates } from '../stores/updateStore';
import { getVersion } from '@tauri-apps/api/app';
import { ModalFrame } from './modals/ModalFrame';
import { closeModal, openModal, activeModal, setModalGuard, appSettings, updateAppSettings, resetAppSettings, paletteAttr, THEME_CHOICES } from '../stores/appStore';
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
import { openExternal } from '../utils/external';
import { fetchIntervalError } from '../utils/settingsValidation';
import { nextIndex } from '../utils/a11y';
import { AISettingsForm, aiFormActions, aiFormDirty } from './modals/AISettings';
import { PathCode } from './primitives';

type Tab = 'appearance' | 'editor' | 'graph' | 'terminal' | 'agents' | 'general' | 'git' | 'gitconfig' | 'signing' | 'tools' | 'ssh' | 'ai' | 'accounts' | 'shortcuts' | 'about';

// Fifteen flat items scrolled at 1024x640; three headed groups fit, and About (no heading) sits at the bottom.
// Grouped by what a setting applies to: the app itself, the repositories (fetch and pull live in Git), and outside services.
const NAV: { group: string | null; tabs: { id: Tab; label: string }[] }[] = [
  { group: 'App', tabs: [
    { id: 'general',    label: 'General' },
    { id: 'appearance', label: 'Appearance' },
    { id: 'editor',     label: 'Editor' },
    { id: 'graph',      label: 'Graph' },
    { id: 'terminal',   label: 'Terminal' },
    { id: 'shortcuts',  label: 'Shortcuts' },
  ] },
  { group: 'Repositories', tabs: [
    { id: 'git',        label: 'Git' },
    { id: 'gitconfig',  label: 'Git config' },
    { id: 'signing',    label: 'Signing' },
    { id: 'tools',      label: 'Tools' },
  ] },
  { group: 'Connections', tabs: [
    { id: 'ssh',        label: 'Authentication' },
    { id: 'accounts',   label: 'Accounts' },
    { id: 'ai',         label: 'AI' },
    { id: 'agents',     label: 'Agents' },
  ] },
  { group: null, tabs: [{ id: 'about', label: 'About' }] },
];
const TABS = NAV.flatMap(g => g.tabs);


const DENSITIES: AppSettings['density'][] = ['compact', 'regular', 'comfy'];

/** Arrow keys, Home and End move between the tabs of a tablist and select the one focused. */
function onTabsKey(e: KeyboardEvent & { currentTarget: HTMLElement }) {
  const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const key = e.key === 'ArrowLeft' ? 'ArrowUp' : e.key === 'ArrowRight' ? 'ArrowDown' : e.key;
  const i = nextIndex(tabs.indexOf(document.activeElement as HTMLElement), tabs.length, key);
  if (i < 0) return;
  e.preventDefault();
  tabs[i]!.focus();
  tabs[i]!.click();
}

/** `tab` or `tab:anchor` (e.g. `ai:styles`): the anchor names a section of the tab to scroll to. */
function parseTarget(props: unknown): { tab: Tab | null; anchor: string | null } {
  const [tab, anchor] = String(props ?? '').split(':');
  return { tab: TABS.some(t => t.id === tab) ? (tab as Tab) : null, anchor: anchor || null };
}

const ANCHORS: Record<string, string> = { styles: 'ai-styles-title' };

export function SettingsPanel() {
  const initial = parseTarget(activeModal()?.props);
  const [activeTab, setActiveTab] = createSignal<Tab>(initial.tab ?? 'appearance');
  const [anchor, setAnchor] = createSignal<string | null>(initial.anchor);
  const [aiFormKey, setAiFormKey] = createSignal(0);

  // Leaving the AI tab drops its unsaved form: asked first, Cancel stays on the tab.
  const confirmDiscardAi = async () => !aiFormDirty() || confirm({
    title: 'Discard the AI changes?',
    message: 'Your changes to the AI settings are not saved.',
    confirmLabel: 'Discard changes',
    focusCancel: true,
  });
  // Another modal opened from inside Settings (What's new, logs, a palette command) would drop the AI form too.
  onMount(() => setModalGuard(() => () => (activeTab() !== 'ai' ? Promise.resolve(true) : confirmDiscardAi())));
  onCleanup(() => setModalGuard(null));
  async function selectTab(tab: Tab) {
    if (activeTab() === 'ai' && tab !== 'ai' && !(await confirmDiscardAi())) return;
    setActiveTab(tab);
  }
  async function done() {
    if (activeTab() === 'ai' && !(await confirmDiscardAi())) return;
    commitFetch();
    closeModal();
  }

  // A cross-link opens another tab with openModal('settings', tab) while Settings is open: the panel stays mounted.
  createEffect(on(activeModal, (m) => {
    if (m?.name !== 'settings') return;
    const t = parseTarget(m.props);
    if (!t.tab) return;
    setAnchor(t.anchor);
    void selectTab(t.tab);
  }, { defer: true }));
  const s = appSettings;
  const [version] = createResource(() => getVersion().catch(() => null));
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
  // Declared after it so it runs after it: a deep link (`ai:styles`) then lands on its section, not back at the top.
  createEffect(() => { activeTab(); contentRef?.scrollTo({ top: 0 }); });
  createEffect(() => {
    const id = ANCHORS[anchor() ?? ''];
    if (!id || activeTab() !== 'ai') return;
    // The AI form mounts with the tab: wait a frame so the heading exists.
    requestAnimationFrame(() => {
      document.getElementById(id)?.scrollIntoView({ block: 'start' });
      setAnchor(null);
    });
  });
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
      message: 'Theme, density, editor, terminal, identity, auto-fetch, shortcuts and confirmations go back to their defaults. AI settings and keys, accounts, Git profiles, workspaces, repository settings and your Git config files are kept.',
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
    <ModalFrame title="Settings" width="820px" beforeClose={() => activeTab() !== 'ai' || confirmDiscardAi()} footer={
      <>
        {/* Reset all leaves AI alone, so the AI tab shows its own Save and Discard in its place. */}
        {/* Keyed on the tab only: Discard re-mounts the form, and the buttons stay in place (disabled) meanwhile. */}
        <Show when={activeTab() === 'ai'} fallback={
          <button class="btn-secondary settings-reset-btn" data-tip="Resets every setting except AI; accounts, Git profiles, repository settings and Git config are kept" onClick={resetAll}>Reset all settings…</button>
        }>
          {/* The reason in view: a disabled button's tooltip never reaches the keyboard or a screen reader. */}
          <Show when={aiFormActions()?.why}>{(why) => <span class="modal-why" id="ai-save-why">{why()}</span>}</Show>
          <button class="btn-secondary" disabled={!aiFormDirty() || !!aiFormActions()?.saving} onClick={() => setAiFormKey(k => k + 1)}>Discard</button>
          <button class="btn-primary" disabled={aiFormActions()?.disabled ?? true} aria-describedby={aiFormActions()?.why ? 'ai-save-why' : undefined} onClick={() => aiFormActions()?.save()}>
            {aiFormActions()?.saving ? 'Saving…' : 'Save'}
          </button>
        </Show>
        <button class="btn-secondary" onClick={() => void done()}>Done</button>
      </>
    }>
      <div class="settings-layout">
        <nav class="settings-nav" role="tablist" aria-label="Settings sections" aria-orientation="vertical" onKeyDown={onTabsKey}>
          <For each={NAV}>
            {(group) => <>
              {/* Presentation, not a tab: the arrow keys walk one flat list of tabs; each tab names its group through aria-describedby. */}
              <Show when={group.group}><div class="settings-nav-heading" role="presentation" id={`settings-group-${group.group}`}>{group.group}</div></Show>
              <For each={group.tabs}>
            {(tab, i) => (
              <button
                class="settings-nav-item"
                classList={{ active: activeTab() === tab.id, 'settings-nav-end': !group.group && i() === 0 }}
                role="tab"
                id={`settings-tab-${tab.id}`}
                aria-controls="settings-panel"
                aria-describedby={group.group ? `settings-group-${group.group}` : undefined}
                tabIndex={activeTab() === tab.id ? 0 : -1}
                // Opening starts on the active section, not on a field halfway down the page.
                autofocus={activeTab() === tab.id}
                aria-selected={activeTab() === tab.id}
                ref={el => createEffect(() => { if (activeTab() === tab.id) el.scrollIntoView({ block: 'nearest' }); })}
                onClick={() => void selectTab(tab.id)}
              >
                {tab.label}
              </button>
            )}
              </For>
            </>}
          </For>
        </nav>

        <div class="settings-content" ref={contentRef} id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${activeTab()}`}>
          <h2 class="settings-tab-title">{tabLabel()}</h2>

          <Show when={activeTab() === 'appearance'}>
            <div class="settings-section">
              <h3 class="settings-section-title" id="settings-theme-title">Theme</h3>
              <div class="theme-cards" role="group" aria-labelledby="settings-theme-title">
                <For each={THEME_CHOICES}>
                  {(t) => (
                    <button
                      class="theme-card"
                      data-theme-option={t.id}
                      aria-pressed={s().theme === t.id}
                      classList={{ active: s().theme === t.id }}
                      onClick={() => updateAppSettings({ theme: t.id })}
                    >
                      <div class="theme-card-preview" data-theme={paletteAttr(t.id) ? undefined : t.id} data-palette={paletteAttr(t.id) ?? undefined} />
                      <span>{t.label}</span>
                    </button>
                  )}
                </For>
              </div>
              <Show when={s().theme === 'system'}>
                <p class="settings-hint">Follows your operating system's light / dark mode, live.</p>
              </Show>

              <h3 class="settings-section-title">Layout</h3>
              <span class="form-label" id="settings-density-title">Density</span>
              <div class="filter-scope" role="group" aria-labelledby="settings-density-title">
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
            <div class="settings-section modal-form">
              <label class="form-checkbox">
                <input
                  type="checkbox"
                  checked={s().confirm_destructive_ops}
                  onChange={e => updateAppSettings({ confirm_destructive_ops: e.currentTarget.checked })}
                />
                Ask for confirmation before destructive operations
              </label>
              <p class="settings-hint">For example deleting a branch or a tag, or dropping a stash.</p>

              <label class="form-checkbox">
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

              <label class="form-checkbox">
                <input
                  type="checkbox"
                  checked={s().group_worktree_tabs}
                  onChange={e => updateAppSettings({ group_worktree_tabs: e.currentTarget.checked })}
                />
                Group worktree tabs
              </label>
              <p class="settings-hint">Keeps the worktrees of one repository next to each other.</p>
            </div>
          </Show>

          <Show when={activeTab() === 'git'}>
            <div class="settings-section modal-form">
              <h3 class="settings-section-title">Fetch and pull</h3>
              <label class="form-label" for="settings-autofetch">Auto-fetch interval</label>
              <div class="lc-row">
                <input
                  id="settings-autofetch"
                  class="form-input w-num"
                  classList={{ invalid: !!fetchError() }}
                  aria-invalid={!!fetchError()}
                  aria-describedby="settings-autofetch-hint"
                  inputmode="numeric"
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
                <p class="settings-hint" id="settings-autofetch-hint">
                  {s().auto_fetch_interval_secs > 0
                    ? `Fetches the active repository every ${s().auto_fetch_interval_secs.toLocaleString('en')} seconds. 0 disables auto-fetch.`
                    : 'Auto-fetch is disabled.'}
                </p>
              }>
                <p class="settings-hint error" id="settings-autofetch-hint" role="alert">{fetchError()}. The previous value ({s().auto_fetch_interval_secs.toLocaleString('en')} seconds) stays in effect.</p>
              </Show>

              <SyncSettings />

              <h3 class="settings-section-title">Author</h3>
              <p class="settings-hint">Used for commits when the repository has no <code>user.name</code> / <code>user.email</code> in its Git config.</p>
              <label class="form-label" for="settings-author-name">Author name</label>
              <input
                id="settings-author-name"
                class="form-input w-lg"
                value={s().author_name}
                placeholder="Your name"
                onInput={e => updateAppSettings({ author_name: e.currentTarget.value })}
              />
              <label class="form-label" for="settings-author-email">Author email</label>
              <input
                id="settings-author-email"
                class="form-input w-lg"
                type="email"
                value={s().author_email}
                placeholder="you@example.com"
                onInput={e => updateAppSettings({ author_email: e.currentTarget.value })}
              />
              <h3 class="settings-section-title">Commits</h3>
              <p class="settings-hint">Signing is configured in the <button class="link-btn" type="button" onClick={() => setActiveTab('signing')}>Signing</button> tab.</p>
              <label class="form-checkbox">
                <input
                  type="checkbox"
                  checked={s().skip_hooks_by_default}
                  onChange={e => updateAppSettings({ skip_hooks_by_default: e.currentTarget.checked })}
                />
                Skip hooks by default
              </label>
              <p class="settings-hint">Runs <code>git commit --no-verify</code>: pre-commit and commit-msg hooks are skipped. Pushes always run pre-push.</p>
              <label class="form-checkbox">
                <input
                  type="checkbox"
                  checked={s().strip_comment_lines}
                  onChange={e => updateAppSettings({ strip_comment_lines: e.currentTarget.checked })}
                />
                Strip comment lines from commit messages when the repository has a commit template
              </label>
              <h3 class="settings-section-title">Branches</h3>
              <label class="form-label" for="settings-default-branch">Default base branch</label>
              <input
                id="settings-default-branch"
                class="form-input mono w-sm"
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
              <label class="form-checkbox">
                <input
                  type="checkbox"
                  checked={s().conflict_prediction}
                  onChange={e => updateAppSettings({ conflict_prediction: e.currentTarget.checked })}
                />
                Predict conflicts with the upstream and target branches
              </label>
              <label class="form-label" for="settings-conflict-targets">Target branches</label>
              <input
                id="settings-conflict-targets"
                class="form-input mono w-lg"
                placeholder="Default branch of the remote (main, master or develop)"
                disabled={!s().conflict_prediction}
                value={s().conflict_prediction_targets}
                onChange={e => updateAppSettings({ conflict_prediction_targets: e.currentTarget.value })}
              />
              <p class="settings-hint">Comma-separated, e.g. “main, develop” (the remote branch is used when it exists). The check merges in memory, without touching your files, and shows a warning in the status bar when the current branch would conflict.</p>
            </div>
            <SubmoduleGlobalSettings title="Submodules" />
          </Show>

          <Show when={activeTab() === 'gitconfig'}>
            <GitConfigEditor />
          </Show>

          <Show when={activeTab() === 'signing'}>
            <SigningSettings />
          </Show>

          <Show when={activeTab() === 'ssh'}>
            <div class="settings-section modal-form">
              <p class="settings-hint">How Gitsu signs in to remotes. Tokens for GitHub, GitLab and Bitbucket are in the <button class="link-btn" type="button" onClick={() => setActiveTab('accounts')}>Accounts</button> tab.</p>
              <label class="form-label" for="settings-ssh-key">SSH private key</label>
              <input
                id="settings-ssh-key"
                class="form-input mono w-lg"
                placeholder="Optional, e.g. ~/.ssh/id_work"
                value={s().ssh_private_key}
                onInput={e => updateAppSettings({ ssh_private_key: e.currentTarget.value })}
              />
              <p class="settings-hint">
                Tried first for SSH remotes, before the agent and <PathCode path="~/.ssh/id_ed25519" />, <code>id_ecdsa</code>, <code>id_rsa</code>.
                <Show when={s().ssh_private_key.trim()}>{' '}Public key: <PathCode path={`${s().ssh_private_key.trim()}.pub`} /> (when present).</Show>
                {' '}Encrypted keys ask for their passphrase, kept in memory until Gitsu quits.
              </p>
              <label class="form-checkbox">
                <input
                  type="checkbox"
                  checked={s().use_ssh_agent}
                  onChange={e => updateAppSettings({ use_ssh_agent: e.currentTarget.checked })}
                />
                Use the local SSH agent
              </label>
              <p class="settings-hint">OpenSSH agent, Pageant or ssh-agent.</p>
              <label class="form-checkbox">
                <input
                  type="checkbox"
                  checked={s().use_credential_helper}
                  onChange={e => updateAppSettings({ use_credential_helper: e.currentTarget.checked })}
                />
                Use the Git credential helper for HTTPS remotes
              </label>
              <label class="form-checkbox">
                <input
                  type="checkbox"
                  checked={s().use_integrated_auth}
                  onChange={e => updateAppSettings({ use_integrated_auth: e.currentTarget.checked })}
                />
                Use Windows integrated authentication
              </label>
              <p class="settings-hint">
                NTLM or Kerberos. Signs in to HTTPS servers that ask for it with your Windows account, as on a corporate network. Off by default:
                any server you fetch from could request it.
              </p>
              <p class="settings-hint settings-hint-group">
                When automatic authentication fails, the fetch, pull, push or clone you started asks for a username and password or
                token; “Remember in the Git credential helper” keeps them for next time.
              </p>
              <details class="lc-details">
                <summary>When Gitsu asks</summary>
                <p class="settings-hint">
                  Unknown SSH hosts and untrusted certificates are shown for confirmation. Auto-fetch never asks. Worktree, submodule
                  and Git LFS commands run by the Git CLI cannot prompt.
                </p>
              </details>
              <h3 class="settings-section-title">Saved credentials</h3>
              <p class="settings-hint">Logins remembered by Gitsu and connected account tokens. AI provider keys and SSH keys are kept.</p>
              <div class="lc-row">
                <button class="btn-secondary" onClick={() => void forgetSavedCredentials()}>Forget saved credentials…</button>
              </div>
            </div>
          </Show>

          <Show when={activeTab() === 'ai'}>
            <p class="settings-hint">
              Optional. Provider, model and API key for the AI features (commit and stash messages, Explain, Compose, pull request
              descriptions, release notes, conflict resolution). Keys are stored in the OS keychain.
            </p>
            {/* Discard re-mounts the form, which reloads the saved settings and styles. */}
            <Show when={aiFormKey() + 1} keyed><AISettingsForm /></Show>
          </Show>

          <Show when={activeTab() === 'accounts'}>
            <div class="settings-accounts">
              <ProviderSettings />
              <HostingHostsSettings />
              <Show when={getActiveRepo()?.id} keyed fallback={<p class="settings-hint">Open a repository to apply a Git profile to it.</p>}>
                {(id) => <GitProfileManager repoId={id} />}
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
              <p class="settings-hint">Desktop Git client with optional AI features. Free and open source, no account required.</p>
              <div class="about-links">
                <span class="settings-hint">License: MIT</span>
                <button class="link-btn" type="button" onClick={() => void openExternal('https://github.com/jrmy-dev/gitsu')}>Source code on GitHub</button>
              </div>
              <div class="lc-row">
                <button class="btn-secondary" onClick={() => openModal('whats-new')}>What's new</button>
                <button class="btn-secondary" onClick={() => openModal('logs')}>View logs</button>
                <button class="btn-secondary" disabled={checking()} onClick={() => void checkNow()}>{checking() ? 'Checking…' : 'Check for updates'}</button>
              </div>
              {/* Always rendered: a live region inserted together with its text is often not announced. */}
              <p class="settings-hint notice" role="status">{checkResult() ?? ''}</p>
              <label class="form-checkbox">
                <input type="checkbox" checked={s().check_for_updates} onChange={e => updateAppSettings({ check_for_updates: e.currentTarget.checked })} />
                Check for updates automatically
              </label>
              <p class="settings-hint">Shortly after startup, then every 6 hours. Gitsu asks GitHub for its latest release. Builds that can update themselves download, verify and install it from the banner; other builds link to the release page.</p>
            </div>
          </Show>

        </div>
      </div>
    </ModalFrame>
  );
}
