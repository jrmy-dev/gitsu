import { createEffect, createResource, createSignal, For, on, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { activeRepoId, getActiveRepo } from '../stores/repoStore';
import { busyOp, isRepoBusy } from '../gitActions';
import { cancelMaintenance, runMaintenance } from '../repoMaintenance';
import { showToast } from './Toast';
import { errorMessage } from '../utils/errorHandler';
import { settled } from '../utils/resource';
import { LoadError } from './LoadError';
import { CONFIG_FIELDS, configValueError, scopeLabel, type ConfigField, type ConfigScope, type ConfigValue } from '../utils/gitConfig';
import '../styles/lifecycle.css';

/** Values of a config section ("signing" or the editor's keys) for the active repository. */
export function useConfigValues(section?: 'signing') {
  const repoId = () => activeRepoId();
  return createResource(
    () => ({ id: repoId() }),
    ({ id }) => invoke<ConfigValue[]>('cmd_get_git_config', { repoId: id ?? null, section: section ?? null }),
  );
}

/** Repository / Global scope switch, falling back to Global without an open repository. */
export function useConfigScope() {
  const [scope, setScope] = createSignal<ConfigScope>(activeRepoId() ? 'local' : 'global');
  createEffect(on(activeRepoId, (id) => { if (!id) setScope('global'); }, { defer: true }));
  return [scope, setScope] as const;
}

export function ConfigScopeSwitch(props: { scope: ConfigScope; onChange: (s: ConfigScope) => void }): JSX.Element {
  return (
    <>
      {/* Stacked like every other labelled field: beside the segment the label read as one of its options. */}
      <div class="gc-scope">
        <span class="form-label">Scope</span>
        <div class="repo-picker-tabs" role="radiogroup" aria-label="Config scope">
          <button class="scope-btn" role="radio" aria-checked={props.scope === 'local'} classList={{ active: props.scope === 'local' }} disabled={!activeRepoId()} onClick={() => props.onChange('local')}
            title={activeRepoId() ? undefined : 'Open a repository to edit its config'}>
            Repository{getActiveRepo() ? ` (${getActiveRepo()!.name})` : ''}
          </button>
          <button class="scope-btn" role="radio" aria-checked={props.scope === 'global'} classList={{ active: props.scope === 'global' }} onClick={() => props.onChange('global')}>Global</button>
        </div>
      </div>
      <p class="settings-hint">
        {props.scope === 'local'
          ? <>Written to the repository's <code>.git/config</code>; it overrides the global value.</>
          : <>Written to your user Git config, <code>~/.gitconfig</code>, used by every repository that does not override it.</>}
      </p>
    </>
  );
}

// Config keys, programs and literal values inside a field hint: set in code so they read as what to type, not as prose.
const HINT_CODE = /\b(?:user|core|init|pull|fetch|commit|gpg|tag)\.[A-Za-z]+(?:\.[A-Za-z]+)*|key::<public key>|\b(?:gpgsm|ssh-keygen|gpg)\b|(?<=^|[;.] |\()(?:true|false|input|openpgp|x509|ssh)(?=[:)])/g;

/** A field hint with its keys, programs and values in `<code>`. */
export function HintText(props: { text: string }): JSX.Element {
  const parts = () => {
    const out: (string | { code: string })[] = [];
    let last = 0;
    for (const m of props.text.matchAll(HINT_CODE)) {
      out.push(props.text.slice(last, m.index), { code: m[0] });
      last = m.index! + m[0].length;
    }
    out.push(props.text.slice(last));
    return out;
  };
  return <For each={parts()}>{(p) => (typeof p === 'string' ? p : <code>{p.code}</code>)}</For>;
}

/** "Line endings (core.autocrlf)" -> "Line endings": the key is shown beside it as a secondary hint. */
const readableLabel = (f: ConfigField) => f.label.replace(/\s*\([^)]*\)$/, '');

/** One editable key: value of the chosen scope, Save / Unset, the value in effect. */
export function ConfigRow(props: { field: ConfigField; scope: ConfigScope; values: ConfigValue[] | undefined; onSaved: () => void }): JSX.Element {
  const repoId = () => activeRepoId();
  const valueOf = () => props.values?.find(v => v.key === props.field.key);
  const current = () => {
    const v = valueOf();
    return (props.scope === 'local' ? v?.local : v?.global) ?? null;
  };
  const [draft, setDraft] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const shown = () => draft() ?? current() ?? '';
  const dirty = () => draft() !== null && draft()!.trim() !== (current() ?? '');
  // Before the first read nothing is known: an editable "Not set" would invite overwriting a real value.
  const loading = () => props.values === undefined;
  // Switching scope or repository discards an unsaved edit.
  createEffect(on([() => props.scope, repoId], () => { setDraft(null); setError(null); }, { defer: true }));

  async function save(value: string | null) {
    if (value !== null) {
      const err = configValueError(props.field.key, value);
      if (err) { setError(err); return; }
    }
    setSaving(true);
    setError(null);
    try {
      await invoke('cmd_set_git_config', { repoId: repoId() ?? null, scope: props.scope, key: props.field.key, value: value?.trim() ?? null });
      setDraft(null);
      props.onSaved();
      showToast(value === null ? `Removed ${props.field.key}` : `Saved ${props.field.key}`, 'success', props.scope === 'local' ? getActiveRepo()?.name : 'Global config');
    } catch (e) {
      setError(errorMessage(e, 'Could not save'));
    } finally {
      setSaving(false);
    }
  }

  const id = () => `gc-${props.field.key}`;
  return (
    <div class="gc-row">
      <label class="form-label" for={id()}>{readableLabel(props.field)} <code class="gc-key">{props.field.key}</code></label>
      {/* The action slot keeps its width whether Save or Unset show, so every field ends on one edge. */}
      <div class="gc-field">
        <Show
          when={props.field.options}
          fallback={
            <input id={id()} class="form-input" classList={{ invalid: !!error() }} aria-invalid={!!error()} aria-describedby={error() ? `${id()}-error` : undefined}
              value={shown()} placeholder={loading() ? '' : 'Not set'} disabled={saving() || loading()}
              onInput={e => setDraft(e.currentTarget.value)} onKeyDown={e => { if (e.key === 'Enter' && dirty()) { e.preventDefault(); void save(shown()); } }} />
          }
        >
          {(options) => (
            <select id={id()} class="form-input" classList={{ invalid: !!error() }} aria-invalid={!!error()} aria-describedby={error() ? `${id()}-error` : undefined}
              value={shown()} disabled={saving() || loading()} onChange={e => setDraft(e.currentTarget.value)}>
              <option value="" selected={shown() === ''} disabled>{loading() ? '' : 'Not set'}</option>
              <For each={options()}>{(o) => <option value={o} selected={shown() === o}>{o}</option>}</For>
            </select>
          )}
        </Show>
        <span class="gc-actions">
          {/* Save appears with an edit and Unset only on a set value: a column of disabled buttons said nothing. */}
          <Show when={dirty() || saving()}>
            <button class="btn-primary rm-btn" disabled={saving()} onClick={() => void save(shown())}>{saving() ? 'Saving…' : 'Save'}</button>
          </Show>
          <Show when={current() !== null}>
            <button class="btn-secondary rm-btn" disabled={saving()} title={`Remove from ${props.scope === 'local' ? 'this repository' : 'the global config'}`} onClick={() => void save(null)}>Unset</button>
          </Show>
        </span>
      </div>
      {/* Right under its field, as every other validated field in Settings, before the hint. */}
      <Show when={error()}><span class="form-error" id={`${id()}-error`}>{error()}</span></Show>
      <p class="settings-hint">
        <HintText text={props.field.hint} />
        <Show when={valueOf()?.effective != null}>
          {' '}In effect here: <code>{valueOf()!.effective}</code> from {scopeLabel(valueOf()!.effective_scope)}.
        </Show>
      </p>
    </div>
  );
}

/** Settings › Git config: the main Git settings for this repository or globally, and maintenance. */
export function GitConfigEditor(): JSX.Element {
  const [scope, setScope] = useConfigScope();
  const [values, { refetch }] = useConfigValues();

  const maintaining = () => busyOp() === 'maintenance';

  return (
    <div class="settings-section modal-form">
      <ConfigScopeSwitch scope={scope()} onChange={setScope} />
      <Show when={!settled(values) && !values.error}><p class="settings-hint">Reading Git config…</p></Show>
      <Show when={!values.error} fallback={<LoadError error={values.error} fallback="Could not read the Git config" onRetry={() => void refetch()} />}>
        <For each={CONFIG_FIELDS}>{(f) => <ConfigRow field={f} scope={scope()} values={settled(values)} onSaved={() => void refetch()} />}</For>
      </Show>

      <Show when={activeRepoId()}>
        {(id) => (
          <div class="gc-row">
            <h3 class="settings-section-title">Repository maintenance</h3>
            <p class="settings-hint">
              Runs <code>git maintenance run --task=gc</code> (<code>git gc</code> with Git before 2.30) on {getActiveRepo()?.name}: packs loose objects
              and removes unreachable ones. It can take a while on large repositories.
            </p>
            <div class="lc-row">
              <button class="btn-secondary" disabled={maintaining() || (!maintaining() && isRepoBusy(id()))} onClick={() => void runMaintenance(id())}>
                {maintaining() ? 'Running maintenance…' : 'Run maintenance'}
              </button>
              <Show when={maintaining()}>
                <button class="btn-secondary" onClick={() => cancelMaintenance(id())}>Cancel</button>
              </Show>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}
