import { createSignal, For, Show } from 'solid-js';
import { ModalFrame } from './modals/ModalFrame';
import { closeModal, appSettings, updateAppSettings } from '../stores/appStore';
import type { AppSettings } from '../stores/appStore';
import { ProviderSettings } from './ProviderSettings';
import { GitProfileManager } from './GitProfileManager';
import { getActiveRepo } from '../stores/repoStore';

type Tab = 'general' | 'appearance' | 'git' | 'accounts' | 'shortcuts';

const TABS: { id: Tab; label: string }[] = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'general',    label: 'General' },
  { id: 'git',        label: 'Git' },
  { id: 'accounts',   label: 'Accounts' },
  { id: 'shortcuts',  label: 'Shortcuts' },
];

const SHORTCUTS = [
  { action: 'Open repo',       kbd: 'Ctrl+O' },
  { action: 'New branch',      kbd: 'Ctrl+B' },
  { action: 'Fetch',           kbd: 'Ctrl+Shift+F' },
  { action: 'Pull',            kbd: 'Ctrl+Shift+P' },
  { action: 'Push',            kbd: 'Ctrl+Shift+U' },
  { action: 'Toggle terminal', kbd: 'Ctrl+`' },
  { action: 'Search / Ask AI', kbd: 'Ctrl+P' },
  { action: 'Settings',        kbd: 'Ctrl+,' },
  { action: 'Stage all',       kbd: 'Ctrl+S' },
  { action: 'Commit',          kbd: 'Ctrl+Shift+C' },
];

export function SettingsPanel() {
  const [activeTab, setActiveTab] = createSignal<Tab>('appearance');
  const s = appSettings;

  return (
    <ModalFrame title="Settings" width="820px" footer={
      <button class="btn-primary" onClick={closeModal}>Done</button>
    }>
      <div class="settings-layout">
        <nav class="settings-nav">
          <For each={TABS}>
            {(tab) => (
              <button
                class="settings-nav-item"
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
                {(['dark', 'light', 'system'] as AppSettings['theme'][]).map(t => (
                  <button
                    class="theme-card"
                    classList={{ active: s()?.theme === t }}
                    onClick={() => updateAppSettings({ theme: t })}
                  >
                    <div class="theme-card-preview" data-theme={t} />
                    <span>{t.charAt(0).toUpperCase() + t.slice(1)}</span>
                  </button>
                ))}
              </div>

              <h3 class="settings-section-title" style="margin-top:20px">Density</h3>
              <div class="filter-scope">
                {(['compact', 'regular', 'comfy'] as AppSettings['density'][]).map(d => (
                  <button
                    class="scope-btn"
                    classList={{ active: s()?.density === d }}
                    onClick={() => updateAppSettings({ density: d })}
                  >{d}</button>
                ))}
              </div>
            </div>
          </Show>

          <Show when={activeTab() === 'general'}>
            <div class="settings-section modal-form" style="padding-top:8px">
              <label class="form-label">Auto-fetch interval (seconds)</label>
              <input
                class="form-input"
                type="number"
                style="width:100px"
                value={s()?.auto_fetch_interval_secs ?? 600}
                min="60" max="3600"
                onChange={e => {
                  const n = parseInt(e.currentTarget.value, 10);
                  updateAppSettings({ auto_fetch_interval_secs: isNaN(n) ? 600 : Math.max(60, n) });
                }}
              />
              <label class="form-checkbox" style="margin-top:12px">
                <input
                  type="checkbox"
                  checked={s()?.confirm_destructive_ops ?? true}
                  onChange={e => updateAppSettings({ confirm_destructive_ops: e.currentTarget.checked })}
                />
                Confirm destructive operations
              </label>
              <label class="form-checkbox" style="margin-top:8px">
                <input
                  type="checkbox"
                  checked={s()?.density === 'compact'}
                  onChange={e => updateAppSettings({ density: e.currentTarget.checked ? 'compact' : 'regular' })}
                />
                Compact mode
              </label>
            </div>
          </Show>

          <Show when={activeTab() === 'git'}>
            <div class="settings-section modal-form" style="padding-top:8px">
              <label class="form-label">Author name</label>
              <input
                class="form-input"
                value={s()?.author_name ?? ''}
                placeholder="Your Name"
                onInput={e => updateAppSettings({ author_name: e.currentTarget.value })}
              />
              <label class="form-label" style="margin-top:12px">Author email</label>
              <input
                class="form-input"
                value={s()?.author_email ?? ''}
                placeholder="you@example.com"
                onInput={e => updateAppSettings({ author_email: e.currentTarget.value })}
              />
              <label class="form-label" style="margin-top:12px">Default branch</label>
              <input
                class="form-input mono"
                style="width:160px"
                value={s()?.default_branch ?? 'main'}
                placeholder="main"
                onInput={e => updateAppSettings({ default_branch: e.currentTarget.value || 'main' })}
              />
              <label class="form-checkbox" style="margin-top:12px">
                <input
                  type="checkbox"
                  checked={s()?.gpg_sign_commits ?? false}
                  onChange={e => updateAppSettings({ gpg_sign_commits: e.currentTarget.checked })}
                />
                Sign commits with GPG
              </label>
            </div>
          </Show>

          <Show when={activeTab() === 'accounts'}>
            <div style="display:flex;flex-direction:column;gap:20px;padding-top:8px">
              <ProviderSettings />
              <div style="border-top:1px solid var(--border);padding-top:16px">
                <GitProfileManager repoPath={getActiveRepo()?.path ?? ''} />
              </div>
            </div>
          </Show>

          <Show when={activeTab() === 'shortcuts'}>
            <div class="shortcuts-grid" style="padding-top:8px">
              <For each={SHORTCUTS}>
                {(item) => (
                  <div class="shortcut-row">
                    <span class="shortcut-action">{item.action}</span>
                    <kbd class="shortcut-kbd">{item.kbd}</kbd>
                  </div>
                )}
              </For>
            </div>
          </Show>

        </div>
      </div>
    </ModalFrame>
  );
}
