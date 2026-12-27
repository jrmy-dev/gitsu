import { createSignal, For, onMount, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { resetAiConsentCache } from '../../actions/aiActions';
import {
  AI_FEATURES, DEFAULT_MAX_INPUT_TOKENS, emptyStyles, presetsFor, STYLE_PRESETS, styleCount, styleOf, togglePreset, withStyle,
  type AiFeature, type AIStyles,
} from '../../utils/aiStyles';
import { nextIndex } from '../../utils/a11y';
import '../../styles/ai.css';

/** Arrow keys, Home and End move between the tabs of a tablist and select the one focused. */
function onTabsKey(e: KeyboardEvent & { currentTarget: HTMLElement }) {
  const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const key = e.key === 'ArrowLeft' ? 'ArrowUp' : e.key === 'ArrowRight' ? 'ArrowDown' : e.key;
  const i = nextIndex(tabs.indexOf(document.activeElement as HTMLElement), tabs.length, key);
  if (i < 0) return;
  e.preventDefault();
  tabs[i]!.focus();
  tabs[i]!.click();
}

/** Presets, custom instructions per AI feature, and the maximum input size. Saved on its own. */
export function AIStyleSettings(props: { onReady?: (api: { save: () => Promise<boolean> }) => void; onDirty?: (dirty: boolean) => void }) {
  props.onReady?.({ save: () => save() });
  const [styles, setStyles] = createSignal<AIStyles>(emptyStyles());
  const [feature, setFeature] = createSignal<AiFeature>('commit');
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const [dirty, setDirty] = createSignal(false);

  onMount(async () => {
    try {
      setStyles(await invoke<AIStyles>('cmd_get_ai_styles'));
    } catch (e) {
      setLoadError(errorMessage(e, 'Could not load AI styles'));
    }
  });

  const markDirty = (d: boolean) => { setDirty(d); props.onDirty?.(d); };
  const update = (next: AIStyles) => { setStyles(next); markDirty(true); };
  const style = () => styleOf(styles(), feature());
  const allowed = () => presetsFor(feature());

  // Saved together with the provider settings by the dialog's own Save button.
  async function save(): Promise<boolean> {
    setSaving(true);
    try {
      setStyles(await invoke<AIStyles>('cmd_save_ai_styles', { styles: styles() }));
      resetAiConsentCache();
      markDirty(false);
      return true;
    } catch (e) {
      toastError(e, 'Could not save AI styles');
      return false;
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
    <div class="modal-form ai-styles">
      {/* A section with its own tabs and fields, not a field: a section title, as in Settings. */}
      <h3 class="settings-section-title" id="ai-styles-title">Styles and instructions</h3>
      <Show when={loadError()}>{(msg) => <div class="ai-error" role="alert">{msg()}</div>}</Show>
      <div class="ai-style-tabs" role="tablist" aria-label="AI feature" onKeyDown={onTabsKey}>
        <For each={AI_FEATURES}>
          {(f) => (
            <button
              role="tab"
              id={`ai-style-tab-${f.id}`}
              aria-controls="ai-style-panel"
              tabIndex={feature() === f.id ? 0 : -1}
              class="ai-style-tab"
              classList={{ active: feature() === f.id }}
              aria-selected={feature() === f.id}
              // On the tab, not the hidden badge: a focused tab shows its tooltip, an aria-hidden span never does.
              title={styleCount(styles(), f.id) ? `${styleCount(styles(), f.id)} style${styleCount(styles(), f.id) === 1 ? '' : 's'} on` : undefined}
              onClick={() => setFeature(f.id)}
            >
              {f.tab}
              {/* The digit is visual; real hidden text names it, since aria-label on a span is not read. */}
              <Show when={styleCount(styles(), f.id)}>
                {(n) => <><span class="ai-badge" aria-hidden="true">{n()}</span><span class="sr-only">, {n()} on</span></>}
              </Show>
            </button>
          )}
        </For>
      </div>
      <div class="ai-style-panel" id="ai-style-panel" role="tabpanel" aria-labelledby={`ai-style-tab-${feature()}`}>
      {/* One column, each caption a hint under its switch: two columns squeezed the captions into two-line scraps. */}
      <div class="ai-presets">
        <For each={STYLE_PRESETS.filter(p => allowed().includes(p.id))}>
          {(p) => (
            <div class="ai-preset">
              <label class="form-checkbox">
                <input
                  type="checkbox"
                  checked={style().presets.includes(p.id)}
                  aria-describedby={`ai-preset-hint-${p.id}`}
                  onChange={() => update(togglePreset(styles(), feature(), p.id))}
                />
                {p.label}
              </label>
              <p class="settings-hint" id={`ai-preset-hint-${p.id}`}>{p.hint}</p>
            </div>
          )}
        </For>
      </div>
      <Show when={style().presets.includes('language')}>
        <input
          class="form-input"
          aria-label="Response language"
          placeholder="Language, e.g. French"
          value={style().language}
          onInput={e => update(withStyle(styles(), feature(), { language: e.currentTarget.value }))}
        />
      </Show>
      <textarea
        class="form-input ai-custom"
        aria-label="Custom instructions"
        placeholder="Custom instructions for this feature (added to the prompt), e.g. “Mention the affected module in the scope.”"
        value={style().custom}
        onInput={e => update(withStyle(styles(), feature(), { custom: e.currentTarget.value }))}
      />
      </div>
    </div>
    {/* A global limit, so after the per-feature section rather than under its tabs, and laid out like every other field. */}
    <h3 class="settings-section-title">Limits</h3>
    <div class="modal-form ai-max-tokens-field">
      <label class="form-label" for="ai-max-tokens">Max input tokens</label>
      <input
        id="ai-max-tokens"
        class="form-input"
        type="number"
        min="1000"
        max="200000"
        step="1000"
        aria-describedby="ai-max-tokens-hint"
        value={styles().max_input_tokens}
        onInput={e => {
          const n = Number(e.currentTarget.value);
          update({ ...styles(), max_input_tokens: Number.isFinite(n) && n > 0 ? Math.round(n) : DEFAULT_MAX_INPUT_TOKENS });
        }}
      />
      <p class="ai-note" id="ai-max-tokens-hint">Larger inputs are shortened. Files that look like secrets (.env, keys) are never sent.</p>
    </div>
    </>
  );
}
