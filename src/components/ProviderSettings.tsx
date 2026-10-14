import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import type { ProviderKind, ProviderUser } from '../types';
import { errorMessage, toastError } from '../utils/errorHandler';
import { openExternal } from '../utils/external';
import { showToast } from './Toast';
import { SelfHostedServers } from './SelfHostedServers';

const PROVIDERS: { id: ProviderKind; label: string; desc: string }[] = [
  { id: 'github',    label: 'GitHub',     desc: 'github.com' },
  { id: 'gitlab',    label: 'GitLab',     desc: 'gitlab.com' },
  { id: 'bitbucket', label: 'Bitbucket',  desc: 'bitbucket.org' },
];

export function ProviderRow(props: { id: ProviderKind; label: string; desc: string; host?: string; onLogout?: () => void }) {
  const [token, setToken] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [user, { refetch }] = createResource<ProviderUser | null>(
    () => invoke<ProviderUser | null>('cmd_get_provider_user', { provider: props.id, host: props.host ?? null }).catch(() => null)
  );

  const save = async () => {
    const t = token().trim();
    if (!t) return;
    setSaving(true);
    setError(null);
    try {
      const u = await invoke<ProviderUser>('cmd_set_provider_token', { provider: props.id, token: t, host: props.host ?? null });
      setToken('');
      showToast(`Connected to ${props.label}`, 'success', u?.login ? `Signed in as ${u.login}` : undefined);
      refetch();
    } catch (e: unknown) {
      setError(errorMessage(e, 'Invalid token'));
    } finally {
      setSaving(false);
    }
  };

  const logout = async () => {
    try {
      await invoke('cmd_provider_logout', { provider: props.id, host: props.host ?? null });
      showToast(`Disconnected from ${props.label}`, 'info');
    } catch (e) {
      toastError(e, 'Logout failed');
    }
    refetch();
    props.onLogout?.();
  };

  const openSettings = async () => {
    try {
      const url = await invoke<string>('cmd_get_provider_settings_url', { provider: props.id, host: props.host ?? null });
      await openExternal(url);
    } catch (e) {
      toastError(e, 'Could not open token page');
    }
  };

  return (
    <div style={{
      background: 'var(--bg-2)',
      border: '1px solid var(--border-strong)',
      "border-radius": '8px',
      padding: '12px 14px',
      display: 'flex',
      "flex-direction": 'column',
      gap: '10px',
    }}>
      <div style={{ display: 'flex', "align-items": 'center', gap: '10px' }}>
        <div style={{ flex: 1 }}>
          <div style={{ "font-size": '13px', "font-weight": 600, color: 'var(--fg)' }}>{props.label}</div>
          <div style={{ "font-size": '11px', color: 'var(--fg-4)', "font-family": 'var(--font-mono)', "margin-top": '1px' }}>{props.desc}</div>
        </div>
        <Show when={user()}>
          {(u) => (
            <div style={{ display: 'flex', "align-items": 'center', gap: '8px' }}>
              <Show when={u().avatar_url}>
                {(av) => <img src={av()} style={{ width: '22px', height: '22px', "border-radius": '50%' }} alt="" />}
              </Show>
              <span style={{ "font-size": '12px', "font-family": 'var(--font-mono)', color: 'var(--added)' }} title={u().name ?? u().login}>
                {u().name ? `${u().name} (@${u().login})` : `@${u().login}`}
              </span>
              <button
                onClick={logout}
                class="btn-secondary provider-btn"
              >
                Logout
              </button>
            </div>
          )}
        </Show>
        <Show when={!user.loading && !user()}>
          <span style={{ "font-size": '11px', color: 'var(--fg-4)' }}>Not connected</span>
        </Show>
      </div>

      <Show when={!user()}>
        <div style={{ display: 'flex', "flex-direction": 'column', gap: '8px' }}>
          <div style={{ display: 'flex', gap: '6px' }}>
            <input
              type="password"
              placeholder="Paste Personal Access Token…"
              value={token()}
              onInput={(e) => setToken(e.currentTarget.value)}
              onKeyDown={(e) => e.key === 'Enter' && save()}
              class="form-input"
              style={{ flex: 1, "font-family": 'var(--font-mono)', "font-size": '12px' }}
            />
            <button
              onClick={save}
              disabled={saving() || !token().trim()}
              class="btn-primary provider-btn"
            >
              {saving() ? 'Saving…' : 'Connect'}
            </button>
            <button onClick={openSettings} class="btn-secondary provider-btn" title={`Open ${props.label} token settings`}>
              Get token ↗
            </button>
          </div>
          <Show when={error()}>
            {(err) => (
              <span style={{ "font-size": '11.5px', color: 'var(--rem)', "font-family": 'var(--font-mono)' }}>{err()}</span>
            )}
          </Show>
        </div>
      </Show>
    </div>
  );
}

export function ProviderSettings() {
  return (
    <div style={{ padding: '16px 18px', display: 'flex', "flex-direction": 'column', gap: '8px' }}>
      <div style={{ "font-size": '10px', "font-weight": 600, "letter-spacing": '0.08em', "text-transform": 'uppercase', color: 'var(--fg-4)', "margin-bottom": '4px' }}>
        Provider connections
      </div>
      <For each={PROVIDERS}>
        {(p) => <ProviderRow {...p} />}
      </For>
      <SelfHostedServers />
      <p style={{ "font-size": '11px', color: 'var(--fg-4)', margin: '4px 0 0', "line-height": 1.5 }}>
        Tokens are stored securely in your OS keychain and never leave your machine.
      </p>
    </div>
  );
}
