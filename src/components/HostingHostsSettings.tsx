import { For, type JSX } from 'solid-js';
import { appSettings, updateAppSettings, type HostingHost } from '../stores/appStore';

const KINDS: { value: HostingHost['provider']; label: string }[] = [
  { value: 'github', label: 'GitHub Enterprise' },
  { value: 'gitlab', label: 'GitLab' },
  { value: 'bitbucket', label: 'Bitbucket Server / Data Center' },
];

/** Settings › Accounts: servers that only need web links (connected self-hosted servers get them already). */
export function HostingHostsSettings(): JSX.Element {
  const hosts = () => appSettings().hosting_hosts;
  const save = (next: HostingHost[]) => void updateAppSettings({ hosting_hosts: next });
  const update = (i: number, patch: Partial<HostingHost>) => save(hosts().map((h, j) => (j === i ? { ...h, ...patch } : h)));

  return (
    <div class="settings-section modal-form">
      <h3>Web links for other servers</h3>
      <p class="settings-hint">Self-hosted servers connected above already get "Copy link" / "Open on the web". Add here the servers you only need links for — Bitbucket Server / Data Center, or a GitHub / GitLab server without a token. Enter the host name as it appears in the remote URL.</p>
      <For each={hosts()}>
        {(h, i) => (
          <div class="lc-row" style="margin-top:6px">
            <input
              class="form-input mono"
              aria-label="Host name"
              placeholder="git.example.com"
              value={h.host}
              onChange={e => update(i(), { host: e.currentTarget.value.trim().toLowerCase() })}
            />
            <select class="form-input" aria-label="Server software" style="width:190px" value={h.provider} onChange={e => update(i(), { provider: e.currentTarget.value as HostingHost['provider'] })}>
              <For each={KINDS}>{(k) => <option value={k.value} selected={h.provider === k.value}>{k.label}</option>}</For>
            </select>
            <button class="btn-secondary rm-btn" aria-label={`Remove ${h.host || 'server'}`} onClick={() => save(hosts().filter((_, j) => j !== i()))}>Remove</button>
          </div>
        )}
      </For>
      <button class="btn-secondary" style="margin-top:8px" onClick={() => save([...hosts(), { host: '', provider: 'gitlab' }])}>Add server</button>
    </div>
  );
}
