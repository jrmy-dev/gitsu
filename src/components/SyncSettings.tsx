import type { JSX } from 'solid-js';
import { appSettings, updateAppSettings, type PullMode } from '../stores/appStore';

const PULL_MODES: { value: PullMode; label: string; hint: string }[] = [
  { value: 'ff-only', label: 'Fast-forward only', hint: 'Refuses to pull when your branch and its upstream have diverged.' },
  { value: 'merge', label: 'Merge', hint: 'Fast-forwards when possible, otherwise creates a merge commit.' },
  { value: 'rebase', label: 'Rebase', hint: 'Fast-forwards when possible, otherwise replays your commits on top of the upstream.' },
];

/** Settings › Git: how Fetch and Pull behave. */
export function SyncSettings(): JSX.Element {
  const s = appSettings;
  const prune = () => (s().prune_on_fetch === null ? 'git' : s().prune_on_fetch ? 'always' : 'never');
  return (
    <>
      <label class="form-label" for="settings-pull-mode">Default pull mode</label>
      <select id="settings-pull-mode" class="form-input w-md" value={s().pull_mode} onChange={e => updateAppSettings({ pull_mode: e.currentTarget.value as PullMode })}>
        {PULL_MODES.map(m => <option value={m.value} selected={s().pull_mode === m.value}>{m.label}</option>)}
      </select>
      <p class="settings-hint">{PULL_MODES.find(m => m.value === s().pull_mode)?.hint} Used by Pull, its shortcut and the ↓ button of the status bar; the Pull menu offers the other modes.</p>

      <label class="form-checkbox">
        <input type="checkbox" checked={s().pull_autostash} onChange={e => updateAppSettings({ pull_autostash: e.currentTarget.checked })} />
        Stash local changes before pulling
      </label>
      <p class="settings-hint">Restored after the pull (<code>git pull --autostash</code>). If restoring them conflicts, or the pull stops on conflicts, they stay in a stash named “gitsu autostash before pull”.</p>

      <label class="form-checkbox">
        <input type="checkbox" checked={s().fetch_all_remotes} onChange={e => updateAppSettings({ fetch_all_remotes: e.currentTarget.checked })} />
        Fetch all remotes
      </label>
      <p class="settings-hint">Applies to Fetch, Pull and auto-fetch.</p>

      <label class="form-label" for="settings-prune">Prune on fetch</label>
      <select
        id="settings-prune"
        class="form-input w-md"
        value={prune()}
        onChange={e => updateAppSettings({ prune_on_fetch: e.currentTarget.value === 'git' ? null : e.currentTarget.value === 'always' })}
      >
        <option value="git" selected={prune() === 'git'}>Follow Git (fetch.prune)</option>
        <option value="always" selected={prune() === 'always'}>Always</option>
        <option value="never" selected={prune() === 'never'}>Never</option>
      </select>
      <p class="settings-hint">Pruning deletes local remote-tracking branches (origin/…) whose branch was deleted on the remote.</p>
    </>
  );
}
