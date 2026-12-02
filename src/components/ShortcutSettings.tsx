import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import { appSettings, updateAppSettings } from '../stores/appStore';
import {
  allActions, allConflicts, bindingProblem, bindingsOf, CATEGORY_ORDER, conflictsFor, getAction, isOverridden,
  withBinding, withoutOverride, type AppAction, type BindingOverrides,
} from '../actions/registry';
import { formatShortcut, specFromEvent } from '../keys';
import { matchesFilter } from '../utils/shellUtils';
import { confirm } from './ConfirmDialog';

interface Problem { id: string; message: string; /** Conflicting combo the user may take anyway. */ spec?: string }

/** Settings › Shortcuts: rebind any action, with conflict detection; applied live. */
export function ShortcutSettings() {
  const [recording, setRecording] = createSignal<string | null>(null);
  const [problem, setProblem] = createSignal<Problem | null>(null);
  const [filter, setFilter] = createSignal('');
  const overrides = (): BindingOverrides => appSettings().key_bindings;
  const save = (next: BindingOverrides) => { void updateAppSettings({ key_bindings: next }); };

  const groups = () => CATEGORY_ORDER
    .map(category => ({
      category,
      actions: allActions().filter(a =>
        a.category === category && matchesFilter(`${a.title} ${a.category} ${bindingsOf(a.id).map(s => formatShortcut(s)).join(' ')}`, filter())),
    }))
    .filter(g => g.actions.length > 0);

  const titleOf = (id: string) => getAction(id)?.title ?? id;
  const conflicts = () => allConflicts();

  // While recording, every key goes to the recorder: no global shortcut, no dialog Escape.
  createEffect(() => {
    const id = recording();
    if (!id) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) { setRecording(null); return; }
      const spec = specFromEvent(e);
      if (!spec) return;
      const action = getAction(id);
      if (!action) { setRecording(null); return; }
      const bad = bindingProblem(action, spec);
      if (bad) { setProblem({ id, message: `${formatShortcut(spec)}: ${bad}` }); return; }
      setRecording(null);
      const clash = conflictsFor(spec, id, overrides());
      if (clash.length) {
        setProblem({ id, spec, message: `${formatShortcut(spec)} is already used by ${clash.map(c => `“${c.title}”`).join(', ')}. Pick another combination, or take it over.` });
        return;
      }
      setProblem(null);
      save(withBinding(overrides(), id, spec));
    };
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => window.removeEventListener('keydown', onKey, true));
  });

  function startRecording(a: AppAction) {
    setProblem(null);
    setRecording(r => (r === a.id ? null : a.id));
  }

  async function resetAll() {
    const ok = await confirm({
      title: 'Reset all shortcuts?',
      message: 'Every shortcut goes back to its default, so custom bindings are lost.\nOther settings are not changed. This cannot be undone.',
      confirmLabel: 'Reset shortcuts',
      dangerConfirm: true,
    });
    if (!ok) return;
    setProblem(null);
    save({});
  }

  return (
    <div class="keybind-settings" style="padding-top:8px">
      <div class="keybind-toolbar">
        <input
          class="form-input"
          placeholder="Filter by action or key…"
          aria-label="Filter shortcuts"
          value={filter()}
          onInput={e => setFilter(e.currentTarget.value)}
        />
        <button class="btn-secondary" disabled={!Object.keys(overrides()).length}
          title={Object.keys(overrides()).length ? 'Restore every default shortcut' : 'No shortcut has been customised'} onClick={resetAll}>Reset shortcuts…</button>
      </div>
      <p class="settings-hint settings-hint-gap">Click “Change”, then press the new combination (Esc cancels). Changes apply immediately.</p>
      <Show when={conflicts().length > 0}>
        <p class="settings-hint error" role="alert">
          Conflicting bindings: {conflicts().map(c => `${formatShortcut(c.spec)} (${c.ids.map(titleOf).join(', ')})`).join('; ')}. Only the first action runs.
        </p>
      </Show>
      <For each={groups()}>
        {(g) => (
          <section class="shortcut-group">
            <h3 class="settings-section-title">{g.category}</h3>
            <div class="shortcuts-grid">
              <For each={g.actions}>
                {(a) => {
                  const specs = () => bindingsOf(a.id);
                  return (
                    <>
                      <div class="shortcut-row keybind-row" classList={{ recording: recording() === a.id, conflict: problem()?.id === a.id }}>
                        <span class="shortcut-action">
                          {a.title}
                          <Show when={isOverridden(a.id)}><span class="keybind-custom">custom</span></Show>
                        </span>
                        <span class="keybind-keys">
                          <Show
                            when={recording() === a.id}
                            fallback={
                              <Show when={specs().length > 0} fallback={<span class="keybind-none">Not bound</span>}>
                                <For each={specs()}>{(s) => <kbd class="shortcut-kbd">{formatShortcut(s)}</kbd>}</For>
                              </Show>
                            }
                          >
                            <kbd class="shortcut-kbd keybind-recording" aria-live="polite">Press the new keys…</kbd>
                          </Show>
                        </span>
                        <span class="keybind-actions">
                          <button
                            class="keybind-btn"
                            aria-label={`Change shortcut for ${a.title}`}
                            aria-pressed={recording() === a.id}
                            onClick={() => startRecording(a)}
                            onBlur={() => { if (recording() === a.id) setRecording(null); }}
                          >{recording() === a.id ? 'Cancel' : 'Change'}</button>
                          <Show when={specs().length > 0}>
                            <button class="keybind-btn" aria-label={`Remove shortcut of ${a.title}`} onClick={() => { setProblem(null); save({ ...overrides(), [a.id]: [] }); }}>Remove</button>
                          </Show>
                          <Show when={isOverridden(a.id)}>
                            <button class="keybind-btn" aria-label={`Reset shortcut of ${a.title}`} onClick={() => { setProblem(null); save(withoutOverride(overrides(), a.id)); }}>Reset</button>
                          </Show>
                        </span>
                      </div>
                      <Show when={problem()?.id === a.id && problem()} keyed>
                        {(p) => (
                          <div class="keybind-problem" role="alert">
                            <span>{p.message}</span>
                            <Show when={p.spec}>
                              <button class="keybind-btn" onClick={() => { setProblem(null); save(withBinding(overrides(), a.id, p.spec!, true)); }}>
                                Take it over (unbind the other action)
                              </button>
                            </Show>
                            <button class="keybind-btn" onClick={() => setProblem(null)}>Dismiss</button>
                          </div>
                        )}
                      </Show>
                    </>
                  );
                }}
              </For>
            </div>
          </section>
        )}
      </For>
    </div>
  );
}
