import { createSignal, For, onMount, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { resetAiConsentCache } from '../../actions/aiActions';
import {
  AI_FEATURES, DEFAULT_MAX_INPUT_TOKENS, emptyStyles, presetsFor, STYLE_PRESETS, styleCount, styleOf, togglePreset, withStyle,
  type AiFeature, type AIStyles,
} from '../../utils/aiStyles';
import '../../styles/ai.css';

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
    <div class="modal-form ai-styles">
      <label class="form-label">Styles and instructions</label>
      <Show when={loadError()}>{(msg) => <div class="ai-error" role="alert">{msg()}</div>}</Show>
      <div class="ai-style-tabs" role="tablist">
        <For each={AI_FEATURES}>
          {(f) => (
            <button
              role="tab"
              class="ai-style-tab"
              classList={{ active: feature() === f.id }}
              aria-selected={feature() === f.id}
              onClick={() => setFeature(f.id)}
            >
              {f.label}
              <Show when={styleCount(styles(), f.id) > 0}><span class="ai-badge">{styleCount(styles(), f.id)}</span></Show>
            </button>
          )}
        </For>
      </div>
      <div class="ai-presets">
        <For each={STYLE_PRESETS.filter(p => allowed().includes(p.id))}>
          {(p) => (
            <label class="form-checkbox ai-preset" title={p.hint}>
              <input
                type="checkbox"
                checked={style().presets.includes(p.id)}
                onChange={() => update(togglePreset(styles(), feature(), p.id))}
              />
              {p.label}
              <span class="ai-preset-hint">{p.hint}</span>
            </label>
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
        placeholder="Custom instructions for this feature (added to the prompt), e.g. 'Mention the affected module in the scope.'"
        value={style().custom}
        onInput={e => update(withStyle(styles(), feature(), { custom: e.currentTarget.value }))}
      />
      <div class="ai-style-footer">
        <label class="ai-max-tokens">
          Max input tokens
          <input
            class="form-input mono"
            type="number"
            min="1000"
            max="200000"
            step="1000"
            value={styles().max_input_tokens}
            onInput={e => {
              const n = Number(e.currentTarget.value);
              update({ ...styles(), max_input_tokens: Number.isFinite(n) && n > 0 ? Math.round(n) : DEFAULT_MAX_INPUT_TOKENS });
            }}
          />
        </label>
        <span class="ai-preset-hint">Larger inputs are shortened. Files that look like secrets (.env, keys) are never sent.</span>
      </div>
    </div>
  );
}
