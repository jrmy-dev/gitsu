// Settings › Terminal: font, line height, cursor, scrollback and focus dimming of the
// integrated terminal sessions (applied to open sessions immediately).
import { createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { appSettings, updateAppSettings, type TerminalCursorStyle } from '../stores/appStore';
import { MONO_FONTS } from './EditorSettings';
import { PathCode } from './primitives';
import { formatPlainNumber, parseLocaleNumber } from '../utils/settingsValidation';

const CUSTOM = '__custom__';

export function TerminalSettings(): JSX.Element {
  const s = appSettings;
  const isPreset = () => s().terminal_font_family === '' || MONO_FONTS.includes(s().terminal_font_family);
  const [custom, setCustom] = createSignal(!isPreset());
  // Text inputs, not type=number: number inputs render "12.5" as "12,5" in some locales.
  const num = (v: string, min: number, max: number, fallback: number, step = 1) => {
    const parsed = parseLocaleNumber(v);
    if (parsed === null) return fallback;
    const n = Math.round(parsed / step) * step;
    return Math.min(max, Math.max(min, n));
  };
  const commit = (el: HTMLInputElement, key: 'terminal_font_size' | 'terminal_line_height' | 'terminal_scrollback', next: number) => {
    el.value = formatPlainNumber(next);
    void updateAppSettings({ [key]: next });
  };

  return (
    <div class="settings-section modal-form">
      <label class="form-label" for="settings-term-font">Font</label>
      <div class="lc-row">
        <select
          id="settings-term-font"
          class="form-input w-md"
          value={custom() ? CUSTOM : s().terminal_font_family}
          onChange={e => {
            const v = e.currentTarget.value;
            if (v === CUSTOM) { setCustom(true); return; }
            setCustom(false);
            void updateAppSettings({ terminal_font_family: v });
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
            placeholder="Font family, e.g. MesloLGS NF"
            value={s().terminal_font_family}
            onInput={e => void updateAppSettings({ terminal_font_family: e.currentTarget.value })}
          />
        </Show>
      </div>

      <div class="settings-fields-row">
        <div>
          <label class="form-label" for="settings-term-size">Font size</label>
          <input id="settings-term-size" class="form-input w-num" inputmode="decimal" title="8 to 32"
            value={formatPlainNumber(s().terminal_font_size)}
            onChange={e => commit(e.currentTarget, 'terminal_font_size', num(e.currentTarget.value, 8, 32, s().terminal_font_size, 0.5))} />
        </div>
        <div>
          <label class="form-label" for="settings-term-lh">Line height</label>
          <input id="settings-term-lh" class="form-input w-num" inputmode="decimal" title="1 to 2"
            value={formatPlainNumber(s().terminal_line_height)}
            onChange={e => commit(e.currentTarget, 'terminal_line_height', num(e.currentTarget.value, 1, 2, s().terminal_line_height, 0.05))} />
        </div>
        <div>
          <label class="form-label" for="settings-term-cursor">Cursor</label>
          <select id="settings-term-cursor" class="form-input w-sm" value={s().terminal_cursor_style}
            onChange={e => void updateAppSettings({ terminal_cursor_style: e.currentTarget.value as TerminalCursorStyle })}>
            <option value="block">Block</option>
            <option value="underline">Underline</option>
            <option value="bar">Bar</option>
          </select>
        </div>
        <div>
          <label class="form-label" for="settings-term-scrollback">Scrollback lines</label>
          <input id="settings-term-scrollback" class="form-input w-num" inputmode="numeric" title="0 to 100000"
            value={String(s().terminal_scrollback)}
            onChange={e => commit(e.currentTarget, 'terminal_scrollback', Math.round(num(e.currentTarget.value, 0, 100_000, s().terminal_scrollback)))} />
        </div>
      </div>

      <label class="form-checkbox">
        <input type="checkbox" checked={s().terminal_dim_unfocused}
          onChange={e => void updateAppSettings({ terminal_dim_unfocused: e.currentTarget.checked })} />
        Dim the terminal when it does not have keyboard focus
      </label>
      <label class="form-checkbox">
        <input type="checkbox" checked={s().terminal_git_autocomplete}
          onChange={e => void updateAppSettings({ terminal_git_autocomplete: e.currentTarget.checked })} />
        Suggest completions for Git commands
      </label>
      {/* The label fits one line at 1024px; what is completed, and the keys, read in the hint. */}
      <p class="settings-hint">Subcommands, options, branches, tags, remotes and changed files while typing <code>git …</code>. Tab accepts · ↑↓ choose · Esc hides</p>

      <label class="form-label" for="settings-shell">Shell</label>
      <input
        id="settings-shell"
        class="form-input mono w-lg"
        placeholder="Automatic (pwsh → powershell → cmd)"
        value={s().terminal_shell}
        onInput={e => updateAppSettings({ terminal_shell: e.currentTarget.value })}
      />
      <p class="settings-hint">Path or command of the shell used by the integrated terminal, e.g. <code>bash</code> or <PathCode path={'C:\\Program Files\\Git\\bin\\bash.exe'} />. Applies to newly opened terminals.</p>
    </div>
  );
}
