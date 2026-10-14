import type { JSX } from 'solid-js';
import { appSettings, updateAppSettings, type PullMode } from '../stores/appStore';

const PULL_MODES: { value: PullMode; label: string; hint: string }[] = [
  { value: 'ff-only', label: 'Fast-forward only', hint: 'Refuses to pull when your branch and its upstream have diverged.' },
  { value: 'merge', label: 'Merge', hint: 'Fast-forwards when possible, otherwise creates a merge commit.' },
  { value: 'rebase', label: 'Rebase', hint: 'Fast-forwards when possible, otherwise replays your commits on top of the upstream.' },
];

/** Settings › General: how Fetch and Pull behave. */
export function SyncSettings(): JSX.Element {
  const s = appSettings;
  const prune = () => (s().prune_on_fetch === null ? 'git' : s().prune_on_fetch ? 'always' : 'never');
  return (
    <>
      <label class="form-label" style="margin-top:16px" for="settings-pull-mode">Default pull mode</label>
      <select id="settings-pull-mode" class="form-input" style="width:220px" value={s().pull_mode} onChange={e => updateAppSettings({ pull_mode: e.currentTarget.value as PullMode })}>
        {PULL_MODES.map(m => <option value={m.value} selected={s().pull_mode === m.value}>{m.label}</option>)}
      </select>
      <p class="settings-hint">{PULL_MODES.find(m => m.value === s().pull_mode)?.hint} Used by Pull, its shortcut and the ↓ button of the status bar; the Pull menu offers the other modes.</p>

      <label class="form-checkbox" style="margin-top:8px">
        <input type="checkbox" checked={s().pull_autostash} onChange={e => updateAppSettings({ pull_autostash: e.currentTarget.checked })} />
        Stash local changes before pulling and restore them after (autostash)
      </label>
      <p class="settings-hint">If restoring them conflicts, or the pull stops on conflicts, they stay in a stash named "gitsu autostash before pull".</p>

      <label class="form-checkbox" style="margin-top:8px">
        <input type="checkbox" checked={s().fetch_all_remotes} onChange={e => updateAppSettings({ fetch_all_remotes: e.currentTarget.checked })} />
        Fetch all remotes (Fetch, Pull and auto-fetch)
      </label>

      <label class="form-label" style="margin-top:12px" for="settings-prune">Prune on fetch</label>
      <select
        id="settings-prune"
        class="form-input"
        style="width:260px"
        value={prune()}
        onChange={e => updateAppSettings({ prune_on_fetch: e.currentTarget.value === 'git' ? null : e.currentTarget.value === 'always' })}
      >
        <option value="git" selected={prune() === 'git'}>Follow Git (fetch.prune)</option>
        <option value="always" selected={prune() === 'always'}>Always</option>
        <option value="never" selected={prune() === 'never'}>Never</option>
      </select>
      <p class="settings-hint">Pruning removes remote branches that were deleted on the server.</p>
    </>
  );
}
