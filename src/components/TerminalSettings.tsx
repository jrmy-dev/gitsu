// Settings › Terminal: font, line height, cursor, scrollback and focus dimming of the
// integrated terminal sessions (applied to open sessions immediately).
import { createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { appSettings, updateAppSettings, type TerminalCursorStyle } from '../stores/appStore';
import { MONO_FONTS } from './EditorSettings';

const CUSTOM = '__custom__';

export function TerminalSettings(): JSX.Element {
  const s = appSettings;
  const isPreset = () => s().terminal_font_family === '' || MONO_FONTS.includes(s().terminal_font_family);
  const [custom, setCustom] = createSignal(!isPreset());
  const num = (v: string, min: number, max: number, fallback: number, step = 1) => {
    const n = Math.round(Number(v) / step) * step;
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };

  return (
    <div class="settings-section modal-form" style="padding-top:8px">
      <label class="form-label" for="settings-term-font">Font</label>
      <div style="display:flex; gap:8px; align-items:center">
        <select
          id="settings-term-font"
          class="form-input"
          style="width:220px"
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
            class="form-input mono"
            style="width:220px"
            placeholder="Font family, e.g. MesloLGS NF"
            value={s().terminal_font_family}
            onInput={e => void updateAppSettings({ terminal_font_family: e.currentTarget.value })}
          />
        </Show>
      </div>

      <div style="display:flex; gap:24px; margin-top:8px; flex-wrap:wrap">
        <div>
          <label class="form-label" for="settings-term-size">Font size</label>
          <input id="settings-term-size" class="form-input" type="number" min="8" max="32" step="0.5" style="width:90px"
            value={s().terminal_font_size}
            onChange={e => void updateAppSettings({ terminal_font_size: num(e.currentTarget.value, 8, 32, 12.5, 0.5) })} />
        </div>
        <div>
          <label class="form-label" for="settings-term-lh">Line height</label>
          <input id="settings-term-lh" class="form-input" type="number" min="1" max="2" step="0.05" style="width:90px"
            value={s().terminal_line_height}
            onChange={e => void updateAppSettings({ terminal_line_height: num(e.currentTarget.value, 1, 2, 1.35, 0.05) })} />
        </div>
        <div>
          <label class="form-label" for="settings-term-cursor">Cursor</label>
          <select id="settings-term-cursor" class="form-input" style="width:130px" value={s().terminal_cursor_style}
            onChange={e => void updateAppSettings({ terminal_cursor_style: e.currentTarget.value as TerminalCursorStyle })}>
            <option value="block">Block</option>
            <option value="underline">Underline</option>
            <option value="bar">Bar</option>
          </select>
        </div>
        <div>
          <label class="form-label" for="settings-term-scrollback">Scrollback lines</label>
          <input id="settings-term-scrollback" class="form-input" type="number" min="0" max="100000" step="500" style="width:110px"
            value={s().terminal_scrollback}
            onChange={e => void updateAppSettings({ terminal_scrollback: num(e.currentTarget.value, 0, 100_000, 5000) })} />
        </div>
      </div>

      <label class="form-checkbox" style="margin-top:12px">
        <input type="checkbox" checked={s().terminal_dim_unfocused}
          onChange={e => void updateAppSettings({ terminal_dim_unfocused: e.currentTarget.checked })} />
        Dim the terminal when it does not have keyboard focus
      </label>
      <label class="form-checkbox" style="margin-top:8px">
        <input type="checkbox" checked={s().terminal_git_autocomplete}
          onChange={e => void updateAppSettings({ terminal_git_autocomplete: e.currentTarget.checked })} />
        Suggest Git subcommands, options, branches, tags, remotes and changed files while typing <code>git …</code> (Tab accepts, ↑ ↓ choose, Esc hides)
      </label>
      <p class="settings-hint">The shell itself is chosen in General › Terminal shell.</p>
    </div>
  );
}
