import { createSignal, Show } from 'solid-js';
import { settings, updateSettings, resetSettings, type Settings } from '../stores/settingsStore';
import { ProviderSettings } from './ProviderSettings';
import { GitProfileManager } from './GitProfileManager';
import { getActiveRepo } from '../stores/repoStore';

type Tab = 'general' | 'git' | 'accounts' | 'keyboard';

export function SettingsPanel() {
  const [tab, setTab] = createSignal<Tab>('general');

  const tabStyle = (t: Tab) => ({
    padding: '6px 12px',
    'font-size': '12px',
    background: 'none',
    border: 'none',
    cursor: 'pointer',
    color: tab() === t ? 'var(--fg-0)' : 'var(--fg-3)',
    'border-bottom': tab() === t ? '2px solid var(--accent)' : '2px solid transparent',
    transition: 'all 0.15s',
  });

  const fieldStyle = {
    display: 'flex',
    'flex-direction': 'column' as const,
    gap: '6px',
  };

  const labelStyle = {
    'font-size': '11px',
    color: 'var(--fg-2)',
    'font-weight': '500',
    'text-transform': 'uppercase' as const,
    'letter-spacing': '0.06em',
  };

  const inputStyle = {
    background: 'var(--bg-2)',
    border: '1px solid var(--line)',
    'border-radius': '4px',
    padding: '6px 8px',
    color: 'var(--fg-0)',
    'font-size': '12px',
    width: '100%',
  };

  const selectStyle = {
    ...inputStyle,
    cursor: 'pointer',
  };

  return (
    <div style={{ display: 'flex', 'flex-direction': 'column' }}>
      {/* Tabs */}
      <div style={{ display: 'flex', 'border-bottom': '1px solid var(--line)', 'flex-shrink': '0', padding: '0 4px', position: 'sticky', top: 0, background: 'var(--bg-1)', 'z-index': 1 }}>
        <button style={tabStyle('general')} onClick={() => setTab('general')}>General</button>
        <button style={tabStyle('git')} onClick={() => setTab('git')}>Git</button>
        <button style={tabStyle('accounts')} onClick={() => setTab('accounts')}>Accounts</button>
        <button style={tabStyle('keyboard')} onClick={() => setTab('keyboard')}>Keyboard</button>
      </div>

      {/* Content */}
      <div style={{ padding: '16px', display: 'flex', 'flex-direction': 'column', gap: '20px' }}>
        <Show when={tab() === 'general' && settings()}>
          {(s) => (
            <>
              <div style={fieldStyle}>
                <label style={labelStyle}>Theme</label>
                <select
                  style={selectStyle}
                  value={s().theme}
                  onChange={(e) => updateSettings({ theme: e.currentTarget.value as Settings['theme'] })}
                >
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                  <option value="system">System</option>
                </select>
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>Auto-fetch interval (seconds)</label>
                <input
                  type="number"
                  style={{ ...inputStyle, width: '100px' }}
                  value={s().auto_fetch_interval_secs}
                  min="60"
                  max="3600"
                  onChange={(e) => {
                    const parsed = parseInt(e.currentTarget.value, 10);
                    updateSettings({ auto_fetch_interval_secs: isNaN(parsed) ? 600 : Math.max(60, parsed) });
                  }}
                />
              </div>

              <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
                <input
                  type="checkbox"
                  id="compact_mode"
                  checked={s().compact_mode}
                  onChange={(e) => updateSettings({ compact_mode: e.currentTarget.checked })}
                />
                <label for="compact_mode" style={{ 'font-size': '12px', color: 'var(--fg-1)', cursor: 'pointer' }}>Compact mode</label>
              </div>

              <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
                <input
                  type="checkbox"
                  id="confirm_destructive"
                  checked={s().confirm_destructive_ops}
                  onChange={(e) => updateSettings({ confirm_destructive_ops: e.currentTarget.checked })}
                />
                <label for="confirm_destructive" style={{ 'font-size': '12px', color: 'var(--fg-1)', cursor: 'pointer' }}>Confirm destructive operations</label>
              </div>

              <div style={{ 'padding-top': '8px', 'border-top': '1px solid var(--line)' }}>
                <button
                  onClick={() => resetSettings()}
                  style={{ 'font-size': '11px', color: 'var(--fg-3)', background: 'none', border: '1px solid var(--line)', 'border-radius': '4px', padding: '4px 10px', cursor: 'pointer' }}
                >
                  Reset to defaults
                </button>
              </div>
            </>
          )}
        </Show>

        <Show when={tab() === 'git' && settings()}>
          {(s) => (
            <>
              <div style={fieldStyle}>
                <label style={labelStyle}>Author Name</label>
                <input
                  type="text"
                  style={inputStyle}
                  value={s().author_name}
                  placeholder="Your Name"
                  onChange={(e) => updateSettings({ author_name: e.currentTarget.value })}
                />
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>Author Email</label>
                <input
                  type="email"
                  style={inputStyle}
                  value={s().author_email}
                  placeholder="you@example.com"
                  onChange={(e) => updateSettings({ author_email: e.currentTarget.value })}
                />
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>Default Branch</label>
                <input
                  type="text"
                  style={{ ...inputStyle, width: '160px' }}
                  value={s().default_branch}
                  placeholder="main"
                  onChange={(e) => updateSettings({ default_branch: e.currentTarget.value || 'main' })}
                />
              </div>

              <div style={fieldStyle}>
                <label style={labelStyle}>Commit message style</label>
                <select
                  style={{ ...selectStyle, width: '200px' }}
                  value={s().commit_message_template}
                  onChange={(e) => updateSettings({ commit_message_template: e.currentTarget.value as Settings['commit_message_template'] })}
                >
                  <option value="conventional_commits">Conventional Commits</option>
                  <option value="gitmoji">Gitmoji</option>
                  <option value="freeform">Freeform</option>
                </select>
              </div>

              <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
                <input
                  type="checkbox"
                  id="gpg_sign"
                  checked={s().gpg_sign_commits}
                  onChange={(e) => updateSettings({ gpg_sign_commits: e.currentTarget.checked })}
                />
                <label for="gpg_sign" style={{ 'font-size': '12px', color: 'var(--fg-1)', cursor: 'pointer' }}>Sign commits with GPG</label>
              </div>
            </>
          )}
        </Show>

        <Show when={tab() === 'accounts'}>
          <div style={{ display: 'flex', 'flex-direction': 'column', gap: '20px' }}>
            <ProviderSettings />
            <div style={{ 'border-top': '1px solid var(--line)', 'padding-top': '16px' }}>
              <GitProfileManager repoPath={getActiveRepo()?.path ?? ''} />
            </div>
          </div>
        </Show>

        <Show when={tab() === 'keyboard'}>
          <div style={{ display: 'flex', 'flex-direction': 'column', gap: '12px' }}>
            {([
              ['Open repository', 'Ctrl+O'],
              ['Command palette', 'Ctrl+K'],
              ['Stage all', 'Ctrl+S'],
              ['Commit', 'Ctrl+Shift+C'],
              ['Fetch', 'Ctrl+F'],
              ['Settings', 'Ctrl+,'],
              ['Terminal', 'Ctrl+`'],
            ] as [string, string][]).map(([action, shortcut]) => (
              <div style={{ display: 'flex', 'justify-content': 'space-between', 'align-items': 'center' }}>
                <span style={{ 'font-size': '12px', color: 'var(--fg-1)' }}>{action}</span>
                <code style={{ 'font-size': '11px', color: 'var(--fg-3)', background: 'var(--bg-2)', border: '1px solid var(--line)', 'border-radius': '3px', padding: '2px 6px', 'font-family': 'var(--font-mono)' }}>{shortcut}</code>
              </div>
            ))}
          </div>
        </Show>
      </div>
    </div>
  );
}
