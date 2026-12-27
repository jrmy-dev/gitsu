import { createResource, createSignal, For, Show, type JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { ModalFrame } from './ModalFrame';
import { appSettings, closeModal, openModal, type PullMode } from '../../stores/appStore';
import { openRepos } from '../../stores/repoStore';
import { DEFAULT_REPO_SETTINGS, loadRepoSettings, saveRepoSettings, type RepoSettings } from '../../stores/repoSettings';
import { PULL_MODE_LABELS } from '../../gitActions';
import { validateRefName } from '../../utils/refNames';
import { toastError } from '../../utils/errorHandler';
import { showToast } from '../Toast';
import { hooksPathPlaceholder, hooksPathUpdate } from '../../utils/hooksPath';
import type { ConfigValue } from '../../utils/gitConfig';

const onOff = (v: boolean) => (v ? 'on' : 'off');
const PULL_MODE_OPTIONS: Record<PullMode, string> = { 'ff-only': 'Fast-forward only', merge: 'Merge', rebase: 'Rebase' };
const fieldId = (label: string) => `repo-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

/** Follow the global setting (`null`), or force on / off for this repository. */
function TriState(props: { label: string; value: boolean | null; fallback: boolean; fallbackLabel?: string; onChange: (v: boolean | null) => void }): JSX.Element {
  // Label above the control, like the text fields of this dialog: one layout instead of two.
  return (
    <>
      <label class="form-label" for={fieldId(props.label)}>{props.label}</label>
      <select
        id={fieldId(props.label)}
        class="form-input w-md"
        value={props.value === null ? 'default' : onOff(props.value)}
        onChange={e => { const v = e.currentTarget.value; props.onChange(v === 'default' ? null : v === 'on'); }}
      >
        <option value="default" selected={props.value === null}>{`${props.fallbackLabel ?? 'Same as Settings'} (${onOff(props.fallback)})`}</option>
        <option value="on" selected={props.value === true}>On</option>
        <option value="off" selected={props.value === false}>Off</option>
      </select>
    </>
  );
}

/** Repository settings: overrides of the global settings for one repository (repository value > global > default). */
export function RepoSettingsDialog(props: { repoId: string }) {
  const repo = () => openRepos().find(r => r.id === props.repoId);
  const [draft, setDraft] = createSignal<RepoSettings>(DEFAULT_REPO_SETTINGS);
  const [targetsText, setTargetsText] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [loaded] = createResource(() => props.repoId, async (id) => {
    const s = await loadRepoSettings(id).catch((e) => { toastError(e, 'Could not read the repository settings'); return DEFAULT_REPO_SETTINGS; });
    setDraft(s);
    setTargetsText(s.conflict_targets.join(', '));
    return s;
  });
  const patch = (p: Partial<RepoSettings>) => setDraft(d => ({ ...d, ...p }));
  const g = appSettings;

  // core.hooksPath lives in the repository's git config, not in Gitsu's own settings.
  const [hooksPath, setHooksPath] = createSignal('');
  const [hooksSaved, setHooksSaved] = createSignal<string | null>(null);
  const [hooksInherited, setHooksInherited] = createSignal<{ value: string | null; scope: string | null }>({ value: null, scope: null });
  createResource(() => props.repoId, async (id) => {
    try {
      const values = await invoke<ConfigValue[]>('cmd_get_git_config', { repoId: id, section: 'hooks' });
      const v = values.find(c => c.key === 'core.hooksPath');
      setHooksSaved(v?.local ?? null);
      setHooksPath(v?.local ?? '');
      setHooksInherited(v?.local ? { value: null, scope: null } : { value: v?.effective ?? null, scope: v?.effective_scope ?? null });
    } catch (e) {
      toastError(e, 'Could not read the hooks directory');
    }
  });

  const targets = () => targetsText().split(/[,\s]+/).map(t => t.trim()).filter(Boolean);
  const targetsError = () => targets().map(t => validateRefName(t, 'branch')).find(Boolean) ?? null;

  async function browseTemplate() {
    try {
      const picked = await openDialog({ multiple: false, directory: false, defaultPath: repo()?.path, title: 'Commit template' });
      if (typeof picked === 'string') patch({ commit_template: picked });
    } catch (e) {
      toastError(e, 'Could not open the file picker');
    }
  }

  async function browseHooks() {
    try {
      const picked = await openDialog({ multiple: false, directory: true, defaultPath: repo()?.path, title: 'Hooks directory' });
      if (typeof picked === 'string') setHooksPath(picked);
    } catch (e) {
      toastError(e, 'Could not open the folder picker');
    }
  }

  async function save() {
    if (busy() || targetsError()) return;
    setBusy(true);
    try {
      await saveRepoSettings(props.repoId, { ...draft(), conflict_targets: targets() });
      const hooks = hooksPathUpdate(hooksSaved(), hooksPath());
      if (hooks.write) {
        await invoke('cmd_set_git_config', { repoId: props.repoId, scope: 'local', key: 'core.hooksPath', value: hooks.value });
        setHooksSaved(hooks.value);
      }
      showToast('Repository settings saved', 'success', repo()?.name);
      closeModal();
    } catch (e) {
      toastError(e, 'Could not save the repository settings');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title="Repository settings"
      subtitle={repo()?.name}
      width={560}
      busy={busy()}
      onSubmit={save}
      footer={
        <>
          <button class="btn-secondary repo-settings-reset" disabled={busy()} onClick={() => { setDraft(DEFAULT_REPO_SETTINGS); setTargetsText(''); }} title="Clear every override of this repository">Reset overrides</button>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={busy() || loaded.loading || !!targetsError()} onClick={save}>Save</button>
        </>
      }
    >
      <div class="modal-form repo-settings">
        <p class="modal-hint">
          These values apply to this repository only and win over Settings; “Same as Settings” follows the matching global setting. They are kept by Gitsu, not in the repository.
        </p>

        <h3 class="settings-section-title">Commit</h3>
        <TriState label="Skip hooks by default" value={draft().skip_hooks} fallback={g().skip_hooks_by_default} onChange={v => patch({ skip_hooks: v })} />
        <label class="form-label" for="repo-template">Commit template</label>
        <div class="lc-row">
          <input
            id="repo-template"
            class="form-input mono"
            placeholder="Use Git config"
            value={draft().commit_template ?? ''}
            onInput={e => patch({ commit_template: e.currentTarget.value || null })}
          />
          <button class="btn-secondary" type="button" onClick={browseTemplate}>Browse…</button>
        </div>
        <p class="settings-hint">Absolute, <code>~/…</code> or relative to the working tree. Replaces <code>commit.template</code> for this repository; empty follows it.{' '}
          <button class="link-btn" type="button" onClick={() => openModal('commit-template', props.repoId)}>Edit the template…</button>
        </p>
        <TriState label="Sign commits" value={draft().sign_commits} fallback={g().gpg_sign_commits} onChange={v => patch({ sign_commits: v })} />
        <TriState label="Sign annotated tags" value={draft().sign_tags} fallback={g().gpg_sign_tags} onChange={v => patch({ sign_tags: v })} />
        <p class="settings-hint">
          Keys and signing format:{' '}
          <button class="link-btn" type="button" onClick={() => openModal('settings', 'signing')}>Settings › Signing</button>.
        </p>

        <h3 class="settings-section-title">Hooks</h3>
        <label class="form-label" for="repo-hooks-path">Directory</label>
        <div class="lc-row">
          <input
            id="repo-hooks-path"
            class="form-input mono"
            placeholder={hooksPathPlaceholder(hooksInherited().value, hooksInherited().scope)}
            value={hooksPath()}
            onInput={e => setHooksPath(e.currentTarget.value)}
          />
          <button class="btn-secondary" type="button" onClick={browseHooks}>Browse…</button>
          <button class="btn-secondary" type="button" disabled={!hooksPath().trim()} title={hooksPath().trim() ? 'Stop overriding the hooks directory for this repository' : 'No hooks directory is set for this repository'} onClick={() => setHooksPath('')}>Reset</button>
        </div>
        <p class="settings-hint">Writes <code>core.hooksPath</code> in this repository's <code>.git/config</code>, which Git and Gitsu both use to find hooks. Absolute, <code>~/…</code> or relative to the working tree; Reset removes the key.</p>

        <h3 class="settings-section-title">Pull</h3>
        <label class="form-label" for="repo-pull-mode">Default pull mode</label>
        <select
          id="repo-pull-mode"
          class="form-input w-md"
          value={draft().pull_mode ?? 'default'}
          onChange={e => { const v = e.currentTarget.value; patch({ pull_mode: v === 'default' ? null : v as PullMode }); }}
        >
          <option value="default" selected={draft().pull_mode === null}>{`Same as Settings (${PULL_MODE_LABELS[g().pull_mode]})`}</option>
          <For each={['ff-only', 'merge', 'rebase'] as PullMode[]}>{(m) => <option value={m} selected={draft().pull_mode === m}>{PULL_MODE_OPTIONS[m]}</option>}</For>
        </select>
        <TriState label="Download Git LFS objects after a pull" value={draft().lfs_auto_pull} fallback={true} fallbackLabel="Default" onChange={v => patch({ lfs_auto_pull: v })} />
        <TriState label="Update submodules after checkout and pull" value={draft().auto_update_submodules} fallback={g().submodule_auto_update} onChange={v => patch({ auto_update_submodules: v })} />
        <TriState label="Fetch submodules when fetching" value={draft().fetch_submodules} fallback={g().submodule_fetch_recursive} onChange={v => patch({ fetch_submodules: v })} />
        <p class="settings-hint">Only initialized submodules are updated or fetched; a failure is reported as a warning.</p>

        <h3 class="settings-section-title">Conflict prediction</h3>
        <label class="form-label" for="repo-targets">Target branches</label>
        <input
          id="repo-targets"
          class="form-input mono w-lg"
          placeholder="main, develop"
          value={targetsText()}
          onInput={e => setTargetsText(e.currentTarget.value)}
        />
        <Show when={targetsError()} fallback={<p class="settings-hint">The branches the current branch is compared with; empty: <button class="link-btn" type="button" onClick={() => openModal('settings', 'git')}>Settings › Git</button> › Target branches, else the remote's default branch.</p>}>
          <p class="settings-hint error" role="alert">{targetsError()}</p>
        </Show>

        <h3 class="settings-section-title">Repository management</h3>
        <label class="form-checkbox">
          <input type="checkbox" checked={draft().hidden} onChange={e => patch({ hidden: e.currentTarget.checked })} />
          Hide from the repository management view
        </label>
      </div>
    </ModalFrame>
  );
}
