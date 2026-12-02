// Settings › Accounts: GitHub Enterprise Server and GitLab self-managed instances.
import { createSignal, For, onMount, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import type { ProviderUser } from '../types';
import { errorMessage, toastError } from '../utils/errorHandler';
import { tokenErrorMessage } from '../utils/hosting';
import { openExternal } from '../utils/external';
import { providerHosts, reloadProviderHosts } from '../stores/hostingStore';
import { ProviderRow } from './ProviderSettings';
import { showToast } from './Toast';
import '../styles/hosting.css';

type SelfHostedKind = 'github' | 'gitlab';

const KIND_LABEL: Record<SelfHostedKind, string> = { github: 'GitHub Enterprise', gitlab: 'GitLab self-managed' };

/** `https://` server address as the backend will store it, or an error to show. */
export function checkServerUrl(input: string): string | null {
  const v = input.trim();
  if (!v) return 'Enter the server address';
  if (/^http:\/\//i.test(v)) return 'The server address must start with https://';
  if (/^[a-z]+:\/\//i.test(v) && !/^https:\/\//i.test(v)) return 'The server address must start with https://';
  return null;
}

export function SelfHostedServers() {
  const [kind, setKind] = createSignal<SelfHostedKind>('gitlab');
  const [url, setUrl] = createSignal('');
  const [token, setToken] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  onMount(() => { void reloadProviderHosts(); });

  const connect = async () => {
    const problem = checkServerUrl(url());
    if (problem) { setError(problem); return; }
    if (!token().trim() || saving()) return;
    setSaving(true);
    setError(null);
    try {
      const u = await invoke<ProviderUser>('cmd_set_provider_token', { provider: kind(), token: token().trim(), host: url().trim() });
      setToken('');
      setUrl('');
      await reloadProviderHosts();
      showToast(`Connected to ${KIND_LABEL[kind()]}`, 'success', u?.login ? `Signed in as ${u.login}` : undefined);
    } catch (e) {
      setError(tokenErrorMessage(KIND_LABEL[kind()], errorMessage(e, 'Could not connect')));
    } finally {
      setSaving(false);
    }
  };

  const openTokenPage = async () => {
    if (checkServerUrl(url())) { setError('Enter the server address first'); return; }
    try {
      await openExternal(await invoke<string>('cmd_get_provider_settings_url', { provider: kind(), host: url().trim() }));
    } catch (e) {
      toastError(e, 'Could not open token page');
    }
  };

  return (
    <div class="self-hosted">
      <h3 class="settings-section-title">Self-hosted servers</h3>
      <For each={providerHosts()}>
        {(h) => (
          <ProviderRow
            id={h.provider}
            label={KIND_LABEL[h.provider as SelfHostedKind] ?? h.provider}
            desc={h.host}
            host={h.host}
            onLogout={() => { void reloadProviderHosts(); }}
          />
        )}
      </For>
      <div class="self-hosted-form">
        <div class="self-hosted-row">
          <select class="form-input self-hosted-kind" value={kind()} onChange={e => setKind(e.currentTarget.value as SelfHostedKind)} aria-label="Server type">
            <option value="gitlab">{KIND_LABEL.gitlab}</option>
            <option value="github">{KIND_LABEL.github}</option>
          </select>
          <input class="form-input mono" placeholder="https://git.example.com" value={url()} onInput={e => setUrl(e.currentTarget.value)} aria-label="Server address" />
        </div>
        <div class="self-hosted-row">
          <input
            type="password"
            class="form-input mono"
            placeholder="Paste a personal access token…"
            value={token()}
            onInput={e => setToken(e.currentTarget.value)}
            onKeyDown={e => { if (e.key === 'Enter') void connect(); }}
            aria-label="Personal access token"
          />
          <button class="btn-primary provider-btn" onClick={connect} disabled={saving() || !token().trim() || !url().trim() || !!checkServerUrl(url())}
            title={url().trim() ? checkServerUrl(url()) ?? undefined : undefined}>
            {saving() ? 'Connecting…' : 'Add server with token'}
          </button>
          <button class="btn-secondary provider-btn" onClick={openTokenPage}>Get token ↗</button>
        </div>
        <Show when={error() ?? (url().trim() ? checkServerUrl(url()) : null)}>{(msg) => <span class="form-error" role="alert">{msg()}</span>}</Show>
        <p class="self-hosted-hint">
          The API is reached at <code>/api/v3</code> (GitHub Enterprise) or <code>/api/v4</code> (GitLab) on that server. Its token is only sent to that exact
          address over HTTPS, for the API and for fetch and push.
        </p>
      </div>
    </div>
  );
}
