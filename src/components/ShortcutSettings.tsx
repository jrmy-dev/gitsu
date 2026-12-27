import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import { appSettings, updateAppSettings } from '../stores/appStore';
import {
  allActions, allConflicts, bindingProblem, bindingsOf, CATEGORY_ORDER, conflictsFor, getAction, isOverridden,
  withBinding, withoutOverride, type AppAction, type BindingOverrides,
} from '../actions/registry';
import { formatShortcut, specFromEvent } from '../keys';
import { matchesFilter } from '../utils/shellUtils';
import { confirm } from './ConfirmDialog';
import { Icon } from '../icons';

/** `others`: the quoted titles of the actions that hold `spec`, for the Take over tooltip. */
interface Problem { id: string; message: string; /** Conflicting combo the user may take anyway. */ spec?: string; others?: string }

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
        const others = clash.map(c => `“${c.title}”`).join(', ');
        setProblem({ id, spec, others, message: `${formatShortcut(spec)} is already used by ${others}. Pick another combination, or take it over.` });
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
    const n = Object.keys(overrides()).length;
    const ok = await confirm({
      title: 'Reset all shortcuts?',
      message: `Every shortcut goes back to its default: ${n} custom binding${n === 1 ? ' is' : 's are'} lost.\nOther settings are not changed. This cannot be undone.`,
      confirmLabel: 'Reset shortcuts',
      dangerConfirm: true,
    });
    if (!ok) return;
    setProblem(null);
    save({});
  }

  return (
    <div class="keybind-settings">
      <div class="keybind-toolbar">
        <input
          class="form-input"
          placeholder="Filter by action or key…"
          aria-label="Filter shortcuts"
          value={filter()}
          onInput={e => setFilter(e.currentTarget.value)}
        />
        <button class="btn-secondary" disabled={!Object.keys(overrides()).length}
          title={Object.keys(overrides()).length ? 'Restore every default shortcut' : 'No shortcut has been customized'} onClick={resetAll}>Reset shortcuts…</button>
      </div>
      <p class="settings-hint settings-hint-gap">Click a shortcut, then press the new combination. Esc cancels; changes apply immediately.</p>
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
                          {/* The context of a built-in key belongs to the action: in the keys column it pushed the chip off its edge. */}
                          <Show when={specs().length === 0 && recording() !== a.id && a.fixedHint?.note}>
                            {(note) => <span class="keybind-note">{note()}</span>}
                          </Show>
                        </span>
                        {/* The keys are the control: clicking them records a new combination, as in an editor's keymap. */}
                        <button
                          class="keybind-keys"
                          aria-label={`Change shortcut for ${a.title}`}
                          aria-pressed={recording() === a.id}
                          onClick={() => startRecording(a)}
                          onBlur={() => { if (recording() === a.id) setRecording(null); }}
                        >
                          <Show
                            when={recording() === a.id}
                            fallback={
                              <Show when={specs().length > 0} fallback={
                                // A built-in key reads as a key; an unbound action shows its affordance on hover or focus
                                // only, a column of "Not bound" was noise.
                                <Show when={a.fixedHint} fallback={<kbd class="shortcut-kbd keybind-add">Record shortcut</kbd>}>
                                  {(h) => <kbd class="shortcut-kbd">{h().keys}</kbd>}
                                </Show>
                              }>
                                <For each={specs()}>{(s) => <kbd class="shortcut-kbd">{formatShortcut(s)}</kbd>}</For>
                              </Show>
                            }
                          >
                            <kbd class="shortcut-kbd keybind-recording" aria-live="polite">Press the new keys…</kbd>
                          </Show>
                        </button>
                        <span class="keybind-actions">
                          <Show when={specs().length > 0}>
                            <button class="keybind-btn keybind-icon-btn" aria-label={`Remove shortcut of ${a.title}`} data-tip="Remove" onClick={() => { setProblem(null); save({ ...overrides(), [a.id]: [] }); }}>{Icon.cross(10)}</button>
                          </Show>
                          <Show when={isOverridden(a.id)}>
                            <button class="keybind-btn keybind-icon-btn" aria-label={`Reset shortcut of ${a.title}`} data-tip="Reset to default" onClick={() => { setProblem(null); save(withoutOverride(overrides(), a.id)); }}>{Icon.refresh(11)}</button>
                          </Show>
                        </span>
                      </div>
                      <Show when={problem()?.id === a.id && problem()} keyed>
                        {(p) => (
                          <div class="keybind-problem" role="alert">
                            <span class="keybind-problem-icon" aria-hidden="true">{Icon.warning(12)}</span>
                            <span>{p.message}</span>
                            <span class="keybind-problem-actions">
                              <Show when={p.spec}>
                                <button class="keybind-btn" title={`Unbind it from ${p.others ?? 'the other action'} and use it here`}
                                  onClick={() => { setProblem(null); save(withBinding(overrides(), a.id, p.spec!, true)); }}>
                                  Take over
                                </button>
                              </Show>
                              <button class="keybind-btn" onClick={() => setProblem(null)}>Dismiss</button>
                            </span>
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
