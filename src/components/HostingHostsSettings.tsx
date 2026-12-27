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
      {/* The heading-row grammar of the other add actions (New profile): one 28px button tier. */}
      <div class="lc-row">
        <h3 class="settings-section-title lc-grow">Web links for other servers</h3>
        <button class="btn-secondary" onClick={() => save([...hosts(), { host: '', provider: 'gitlab' }])}>Add web link</button>
      </div>
      <p class="settings-hint">Connected servers already get “Copy link” and “Open on the web”. List here the servers you only need links for, such as Bitbucket Data Center or a GitHub or GitLab server without a token, by the host name in the remote URL.</p>
      <For each={hosts()}>
        {(h, i) => (
          <div class="lc-row hh-row">
            <input
              class="form-input mono lc-grow"
              aria-label="Host name"
              placeholder="git.example.com"
              value={h.host}
              onChange={e => update(i(), { host: e.currentTarget.value.trim().toLowerCase() })}
            />
            <select class="form-input w-md" aria-label="Server software" value={h.provider} onChange={e => update(i(), { provider: e.currentTarget.value as HostingHost['provider'] })}>
              <For each={KINDS}>{(k) => <option value={k.value} selected={h.provider === k.value}>{k.label}</option>}</For>
            </select>
            <button class="btn-secondary rm-btn" aria-label={`Remove ${h.host || 'server'}`} onClick={() => save(hosts().filter((_, j) => j !== i()))}>Remove</button>
          </div>
        )}
      </For>
    </div>
  );
}
