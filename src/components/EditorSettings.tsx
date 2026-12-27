// Settings › Editor: code font, size, tab size, line numbers, word wrap, line endings for
// new files and syntax highlighting, applied to diffs, file, blame and editor views, plus
// spell checking of the commit and tag message editors.
import { createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { appSettings, updateAppSettings } from '../stores/appStore';
import { diffPrefs, setDiffPrefs } from '../stores/diffPrefs';
import type { EolSetting } from '../utils/textFile';

export const MONO_FONTS = [
  'Cascadia Code', 'Cascadia Mono', 'Consolas', 'JetBrains Mono', 'Fira Code', 'Source Code Pro',
  'SF Mono', 'Menlo', 'Monaco', 'Ubuntu Mono', 'DejaVu Sans Mono', 'Courier New',
];

const CUSTOM = '__custom__';

export function EditorSettings(): JSX.Element {
  const s = appSettings;
  const isPreset = () => s().editor_font_family === '' || MONO_FONTS.includes(s().editor_font_family);
  const [custom, setCustom] = createSignal(!isPreset());

  const num = (v: string, min: number, max: number, fallback: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };

  return (
    <div class="settings-section modal-form">
      <h3 class="settings-section-title">Code view</h3>
      <p class="settings-hint">Applies to diffs, file history, blame, file views and the editor.</p>

      <label class="form-label" for="settings-code-font">Font</label>
      <div class="lc-row">
        <select
          id="settings-code-font"
          class="form-input w-md"
          value={custom() ? CUSTOM : s().editor_font_family}
          onChange={e => {
            const v = e.currentTarget.value;
            if (v === CUSTOM) { setCustom(true); return; }
            setCustom(false);
            void updateAppSettings({ editor_font_family: v });
          }}
        >
          <option value="">Default (Geist Mono)</option>
          <For each={MONO_FONTS}>{(f) => <option value={f}>{f}</option>}</For>
          <option value={CUSTOM}>Custom…</option>
        </select>
        <Show when={custom()}>
          <input
            class="form-input mono w-md"
            aria-label="Custom font family"
            placeholder="Font family, e.g. Iosevka"
            value={s().editor_font_family}
            onInput={e => void updateAppSettings({ editor_font_family: e.currentTarget.value })}
          />
        </Show>
      </div>
      <p class="settings-hint settings-code-preview">
        {'const preview = (x) => x !== 0 && "0O1lI|{}";'}
      </p>

      <div class="settings-fields-row">
        <div>
          <label class="form-label" for="settings-code-size">Font size</label>
          <input id="settings-code-size" class="form-input w-num" type="number" min="8" max="32"
            value={s().editor_font_size}
            onChange={e => void updateAppSettings({ editor_font_size: num(e.currentTarget.value, 8, 32, 12) })} />
        </div>
        <div>
          <label class="form-label" for="settings-tab-size">Tab size</label>
          <input id="settings-tab-size" class="form-input w-num" type="number" min="1" max="16"
            value={s().editor_tab_size}
            onChange={e => void updateAppSettings({ editor_tab_size: num(e.currentTarget.value, 1, 16, 4) })} />
        </div>
        <div>
          <label class="form-label" for="settings-eol">Line endings for new files</label>
          <select id="settings-eol" class="form-input w-md" value={s().editor_eol}
            onChange={e => void updateAppSettings({ editor_eol: e.currentTarget.value as EolSetting })}>
            <option value="auto">Automatic (CRLF on Windows)</option>
            <option value="lf">LF</option>
            <option value="crlf">CRLF</option>
          </select>
        </div>
      </div>
      <p class="settings-hint">Existing files keep the line endings they have.</p>

      <label class="form-checkbox">
        <input type="checkbox" checked={s().editor_line_numbers}
          onChange={e => void updateAppSettings({ editor_line_numbers: e.currentTarget.checked })} />
        Show line numbers
      </label>
      <label class="form-checkbox">
        <input type="checkbox" checked={s().editor_word_wrap}
          onChange={e => void updateAppSettings({ editor_word_wrap: e.currentTarget.checked })} />
        Wrap long lines
      </label>
      <p class="settings-hint">The diff toolbar's Wrap button overrides it per diff.</p>
      <label class="form-checkbox">
        <input type="checkbox" checked={s().syntax_highlighting}
          onChange={e => void updateAppSettings({ syntax_highlighting: e.currentTarget.checked })} />
        Syntax highlighting
      </label>
      <label class="form-checkbox">
        <input type="checkbox" checked={diffPrefs().wordDiff}
          onChange={e => setDiffPrefs({ wordDiff: e.currentTarget.checked })} />
        Highlight changed words inside modified lines
      </label>
      <p class="settings-hint">In diffs, file history and the merge tool.</p>

      <h3 class="settings-section-title">Commit messages</h3>
      <label class="form-checkbox">
        <input type="checkbox" checked={s().commit_spellcheck}
          onChange={e => void updateAppSettings({ commit_spellcheck: e.currentTarget.checked })} />
        Check spelling in commit and tag messages
      </label>
    </div>
  );
}
