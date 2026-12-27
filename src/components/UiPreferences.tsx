import { createMemo, For, Show } from 'solid-js';
import { appSettings, updateAppSettings, UI_SCALES, type AppSettings, type ToastPosition, type ToolbarLabels } from '../stores/appStore';
import { DATE_FORMATS, formatTimestamp } from '../utils/dateFormat';
import { nextIndex } from '../utils/a11y';
import type { MotionSetting } from '../utils/motion';
import { DEFAULT_ZOOM, effectiveScale, zoom } from '../stores/zoomStore';

const TOOLBAR_LABELS: { id: ToolbarLabels; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'on', label: 'Always' },
  { id: 'off', label: 'Never' },
];

const TOAST_POSITIONS: { id: ToastPosition; label: string }[] = [
  { id: 'bottom-right', label: 'Bottom right' },
  { id: 'bottom-left', label: 'Bottom left' },
  { id: 'top-right', label: 'Top right' },
  { id: 'top-left', label: 'Top left' },
];

const MOTIONS: { id: MotionSetting; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'on', label: 'On' },
  { id: 'off', label: 'Off' },
];

/** APG radio group: arrows, Home and End move the checked choice, and focus follows it. */
function onMotionKey(e: KeyboardEvent & { currentTarget: HTMLElement }) {
  const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
  const key = e.key === 'ArrowLeft' ? 'ArrowUp' : e.key === 'ArrowRight' ? 'ArrowDown' : e.key;
  const i = nextIndex(radios.indexOf(document.activeElement as HTMLElement), radios.length, key);
  if (i < 0) return;
  e.preventDefault();
  radios[i]!.focus();
  radios[i]!.click();
}

/** Settings › Appearance after Theme and Density: the rest of Layout (toolbar, scale), then Content and Feedback. */
export function UiPreferences() {
  const s = appSettings;
  const example = createMemo(() => {
    // Three hours, as in the "Relative (3h ago)" option label, so the sample and the label agree.
    const threeHoursAgo = Math.floor(Date.now() / 1000) - 3 * 3600;
    return formatTimestamp(threeHoursAgo, { format: s().date_format, custom: s().date_format_custom });
  });

  // A fragment, not a wrapper: the rows join the parent .settings-section and take its spacing rhythm.
  return (
    <>
      <span class="form-label" id="settings-toolbar-labels-title">Toolbar labels</span>
      <div class="filter-scope" role="group" aria-labelledby="settings-toolbar-labels-title">
        <For each={TOOLBAR_LABELS}>
          {(o) => (
            <button class="scope-btn" aria-pressed={s().toolbar_labels === o.id} classList={{ active: s().toolbar_labels === o.id }}
              onClick={() => updateAppSettings({ toolbar_labels: o.id })}>{o.label}</button>
          )}
        </For>
      </div>
      <p class="settings-hint">Auto shows captions under the main actions when the window is at least 1280 px wide.</p>

      <label class="form-label" id="settings-ui-scale-title" for="settings-ui-scale">Interface scale</label>
      <select
        id="settings-ui-scale"
        class="form-input w-sm"
        aria-labelledby="settings-ui-scale-title"
        value={String(s().ui_scale)}
        onChange={e => updateAppSettings({ ui_scale: Number(e.currentTarget.value) })}
      >
        <For each={UI_SCALES}>{(v) => <option value={String(v)} selected={s().ui_scale === v}>{v}%</option>}</For>
      </select>
      {/* The Ctrl zoom multiplies this scale: say what the two make together rather than show a value that is not on screen. */}
      <Show when={zoom() !== DEFAULT_ZOOM}>
        <p class="settings-hint">Effective scale {effectiveScale()}% with the Ctrl zoom at {zoom()}%.</p>
      </Show>

      <h3 class="settings-section-title">Content</h3>
      <label class="form-label" for="settings-date-format">Dates</label>
      <select
        id="settings-date-format"
        class="form-input w-md"
        aria-label="Date format"
        value={s().date_format}
        onChange={e => updateAppSettings({ date_format: e.currentTarget.value as AppSettings['date_format'] })}
      >
        <For each={DATE_FORMATS}>{(f) => <option value={f.id} selected={s().date_format === f.id}>{f.label}</option>}</For>
      </select>
      <Show when={s().date_format === 'custom'}>
        <input
          class="form-input mono w-md"
          aria-label="Custom date pattern"
          placeholder="YYYY-MM-DD HH:mm"
          value={s().date_format_custom}
          onInput={e => updateAppSettings({ date_format_custom: e.currentTarget.value })}
        />
      </Show>
      <p class="settings-hint">Commit, tag, blame and pull request dates; hover a date for the exact time. Three hours ago reads <span class="settings-example">{example()}</span>.</p>
      {/* Field, hint, then help: the help is the longest text and only matters while writing a pattern. */}
      <Show when={s().date_format === 'custom'}>
        <details class="lc-details">
          <summary>Pattern help</summary>
          <p class="settings-hint">
          <code>YYYY</code> <code>YY</code> year, <code>MMMM</code> <code>MMM</code> <code>MM</code> <code>M</code> month,
          {' '}<code>DD</code> <code>D</code> day, <code>dddd</code> <code>ddd</code> weekday, <code>HH</code> <code>H</code> <code>hh</code> <code>h</code> hour,
          {' '}<code>mm</code> minutes, <code>ss</code> seconds, <code>A</code> <code>a</code> AM/PM. These letters are replaced even inside words,
          {' '}so literal text must be wrapped in <code>[brackets]</code>: <code>[Date:] YYYY-MM-DD</code>.
          </p>
        </details>
      </Show>

      <span class="form-label" id="settings-avatars-title">Avatars</span>
      <div class="filter-scope" role="group" aria-labelledby="settings-avatars-title">
        <button class="scope-btn" aria-pressed={s().avatar_style === 'initials'} classList={{ active: s().avatar_style === 'initials' }}
          onClick={() => updateAppSettings({ avatar_style: 'initials' })}>Initials</button>
        <button class="scope-btn" aria-pressed={s().avatar_style === 'blobatar'} classList={{ active: s().avatar_style === 'blobatar' }}
          onClick={() => updateAppSettings({ avatar_style: 'blobatar' })}>Blobatar</button>
      </div>
      <p class="settings-hint">
        Shown wherever an author appears. A blobatar is a figure drawn on this computer from the author's email address;
        nothing is sent anywhere.
      </p>

      <h3 class="settings-section-title">Feedback</h3>
      <label class="form-label" id="settings-toast-position-title" for="settings-toast-position">Notification position</label>
      <select
        id="settings-toast-position"
        class="form-input w-sm"
        aria-labelledby="settings-toast-position-title"
        value={s().toast_position}
        onChange={e => updateAppSettings({ toast_position: e.currentTarget.value as ToastPosition })}
      >
        <For each={TOAST_POSITIONS}>{(p) => <option value={p.id} selected={s().toast_position === p.id}>{p.label}</option>}</For>
      </select>

      <span class="form-label" id="settings-motion-title">Motion</span>
      <div class="filter-scope" role="radiogroup" aria-labelledby="settings-motion-title" onKeyDown={onMotionKey}>
        <For each={MOTIONS}>
          {(o) => (
            <button class="scope-btn" role="radio" aria-checked={s().motion === o.id} classList={{ active: s().motion === o.id }}
              tabIndex={s().motion === o.id ? 0 : -1} onClick={() => updateAppSettings({ motion: o.id })}>{o.label}</button>
          )}
        </For>
      </div>
      <p class="settings-hint">System follows your operating system's reduced-motion setting.</p>
    </>
  );
}
