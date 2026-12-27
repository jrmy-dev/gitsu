import { createSignal, createResource, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import type { ProviderKind, ProviderUser } from '../types';
import { errorMessage, toastError } from '../utils/errorHandler';
import { openExternal } from '../utils/external';
import { showToast } from './Toast';
import { Icon } from '../icons';
import { SelfHostedServers } from './SelfHostedServers';
import { tokenErrorMessage } from '../utils/hosting';
import { BITBUCKET_SCOPES, BITBUCKET_TOKEN_KINDS, bitbucketConnectBlocker, type BitbucketTokenKind } from '../utils/bitbucketToken';

// The path through Atlassian's own menus, so the right kind of token is found on the first try.
const API_TOKEN_HINT = 'Your Atlassian e-mail and an API token with Bitbucket scopes. Create one under Atlassian › API tokens › Create API token with scopes.';

const PROVIDERS: { id: ProviderKind; label: string; desc: string }[] = [
  { id: 'github',    label: 'GitHub',     desc: 'github.com' },
  { id: 'gitlab',    label: 'GitLab',     desc: 'gitlab.com' },
  { id: 'bitbucket', label: 'Bitbucket',  desc: 'bitbucket.org' },
];

export function ProviderRow(props: { id: ProviderKind; label: string; desc: string; host?: string; onLogout?: () => void }) {
  const [token, setToken] = createSignal('');
  const [kind, setKind] = createSignal<BitbucketTokenKind>('api_token');
  const [email, setEmail] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const isBitbucket = () => props.id === 'bitbucket';
  const blocker = () => isBitbucket() ? bitbucketConnectBlocker(kind(), email(), token()) : (token().trim() ? null : 'Paste the token');
  // Shown under the field once something was typed: a reason only in the disabled button's tooltip went unseen.
  const emailError = () => {
    if (!isBitbucket() || kind() !== 'api_token' || !email().trim()) return null;
    return bitbucketConnectBlocker(kind(), email(), 'x');
  };
  const [error, setError] = createSignal<string | null>(null);
  // Self-hosted rows reuse the provider id, so the host keeps the error id unique.
  const tokenErrorId = () => `${props.id}-${(props.host ?? 'cloud').replace(/[^a-z0-9]+/gi, '-')}-token-error`;
  const [user, { refetch }] = createResource<ProviderUser | null>(
    () => invoke<ProviderUser | null>('cmd_get_provider_user', { provider: props.id, host: props.host ?? null }).catch(() => null)
  );

  const save = async () => {
    const t = token().trim();
    if (!t || blocker()) return;
    setSaving(true);
    setError(null);
    try {
      const u = await invoke<ProviderUser>('cmd_set_provider_token', { provider: props.id, token: t, host: props.host ?? null, email: isBitbucket() && kind() === 'api_token' ? email().trim() : null });
      setToken('');
      showToast(`Connected to ${props.label}`, 'success', u?.login ? `Signed in as ${u.login}` : undefined);
      refetch();
    } catch (e: unknown) {
      setError(tokenErrorMessage(props.label, errorMessage(e, 'Invalid token')));
    } finally {
      setSaving(false);
    }
  };

  const logout = async () => {
    try {
      await invoke('cmd_provider_logout', { provider: props.id, host: props.host ?? null });
      showToast(`Disconnected from ${props.label}`, 'info');
    } catch (e) {
      toastError(e, 'Could not disconnect');
    }
    refetch();
    props.onLogout?.();
  };

  const openSettings = async () => {
    try {
      const url = await invoke<string>('cmd_get_provider_settings_url', { provider: props.id, host: props.host ?? null, kind: isBitbucket() ? kind() : null });
      await openExternal(url);
    } catch (e) {
      toastError(e, 'Could not open token page');
    }
  };

  return (
    <div class="provider-account">
      <div class="provider-head">
        <div class="lc-grow">
          <div class="provider-name">{props.label}</div>
          <div class="provider-desc">{props.desc}</div>
        </div>
        <Show when={user()}>
          {(u) => (
            <div class="lc-row provider-user">
              <Show when={u().avatar_url}>
                {(av) => <img src={av()} class="provider-avatar" alt="" />}
              </Show>
              <span class="provider-login" title={u().name ?? u().login}>
                <span class="provider-desc">Connected as </span>
                {u().name ? `${u().name} (@${u().login})` : `@${u().login}`}
              </span>
              <button
                onClick={logout}
                class="btn-secondary provider-btn"
              >
                Disconnect
              </button>
            </div>
          )}
        </Show>
        <Show when={!user.loading && !user()}>
          <span class="provider-desc">Not connected</span>
        </Show>
      </div>

      <Show when={!user()}>
        <div class="provider-form">
          <Show when={isBitbucket()}>
            <select
              class="form-input"
              aria-label="Bitbucket token type"
              value={kind()}
              onChange={(e) => setKind(e.currentTarget.value as BitbucketTokenKind)}
            >
              <For each={BITBUCKET_TOKEN_KINDS}>{(k) => <option value={k.id}>{k.label}</option>}</For>
            </select>
            <span class="provider-hint">
              {kind() === 'api_token' ? API_TOKEN_HINT : BITBUCKET_TOKEN_KINDS.find((k) => k.id === kind())?.hint} App passwords no longer work.
            </span>
            <Show when={kind() === 'api_token'}>
              <input
                type="email"
                placeholder="Atlassian account email"
                aria-label="Atlassian account e-mail"
                aria-invalid={!!emailError()}
                aria-describedby={emailError() ? `${props.id}-email-error` : undefined}
                value={email()}
                onInput={(e) => setEmail(e.currentTarget.value)}
                class="form-input"
                classList={{ invalid: !!emailError() }}
              />
              <Show when={emailError()}>{(m) => <span class="form-error" id={`${props.id}-email-error`}>{m()}</span>}</Show>
            </Show>
          </Show>
          <div class="lc-row provider-token-row">
            {/* No mono: the value shows as dots, and the placeholder is prose. */}
            <input
              type="password"
              placeholder={isBitbucket() ? 'Paste an API token or access token…' : 'Paste a personal access token…'}
              aria-label={`${props.label} token`}
              value={token()}
              onInput={(e) => { setToken(e.currentTarget.value); if (error()) setError(null); }}
              onKeyDown={(e) => e.key === 'Enter' && save()}
              class="form-input lc-grow"
              classList={{ invalid: !!error() }}
              aria-invalid={!!error()}
              aria-describedby={error() ? tokenErrorId() : undefined}
            />
            <button
              onClick={save}
              disabled={saving() || !!blocker()}
              // Not when the e-mail error under its field already says it: one reason, in view.
              data-tip={blocker() && blocker() !== emailError() ? blocker()! : undefined}
              class="btn-primary provider-btn"
            >
              {saving() ? 'Saving…' : 'Connect'}
            </button>
          </div>
          <Show when={error()}>
            {(err) => <span class="form-error" id={tokenErrorId()} role="alert">{err()}</span>}
          </Show>
          {/* A link in the hint row: a second bordered button beside Connect competed with it. */}
          <span class="provider-hint">
            <button class="link-btn" type="button" onClick={() => void openSettings()}>
              Create a token on {props.host ?? props.desc} {Icon.external(11)}
            </button>
          </span>
          {/* Help comes last: between the e-mail and the token it pushed the token field a screen away from its pair. */}
          <Show when={isBitbucket()}>
            <details class="lc-details provider-scopes">
              <summary>Scopes to tick when creating the token</summary>
              <ul>
                <For each={BITBUCKET_SCOPES}>
                  {(s) => <li><code>{s.scope}</code> to {s.why}</li>}
                </For>
              </ul>
            </details>
          </Show>
        </div>
      </Show>
    </div>
  );
}

export function ProviderSettings() {
  return (
    <div class="settings-section">
      <h3 class="settings-section-title">Provider connections</h3>
      {/* The section's lead: after the self-hosted block it floated alone, detached from the connections it is about. */}
      <p class="settings-hint">Tokens are stored in the OS keychain and sent only to the service they belong to.</p>
      <For each={PROVIDERS}>
        {(p) => <ProviderRow {...p} />}
      </For>
      <SelfHostedServers />
    </div>
  );
}
