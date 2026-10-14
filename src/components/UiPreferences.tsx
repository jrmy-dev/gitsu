import { createMemo, For, Show } from 'solid-js';
import { appSettings, updateAppSettings, UI_SCALES, type AppSettings, type ToastPosition, type ToolbarLabels } from '../stores/appStore';
import { DATE_FORMATS, formatTimestamp } from '../utils/dateFormat';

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

/** Settings › Appearance: dates, avatars, toolbar, notifications, text and motion. */
export function UiPreferences() {
  const s = appSettings;
  const example = createMemo(() => {
    const twoHoursAgo = Math.floor(Date.now() / 1000) - 2 * 3600;
    return formatTimestamp(twoHoursAgo, { format: s().date_format, custom: s().date_format_custom });
  });

  return (
    <div class="modal-form">
      <h3 class="settings-section-title" style="margin-top:20px">Dates</h3>
      <select
        class="form-input"
        style="width:260px"
        aria-label="Date format"
        value={s().date_format}
        onChange={e => updateAppSettings({ date_format: e.currentTarget.value as AppSettings['date_format'] })}
      >
        <For each={DATE_FORMATS}>{(f) => <option value={f.id} selected={s().date_format === f.id}>{f.label}</option>}</For>
      </select>
      <Show when={s().date_format === 'custom'}>
        <input
          class="form-input mono"
          style="width:260px;margin-top:8px"
          aria-label="Custom date pattern"
          placeholder="YYYY-MM-DD HH:mm"
          value={s().date_format_custom}
          onInput={e => updateAppSettings({ date_format_custom: e.currentTarget.value })}
        />
        <p class="settings-hint">
          <code>YYYY</code> <code>YY</code> year, <code>MMMM</code> <code>MMM</code> <code>MM</code> <code>M</code> month,
          {' '}<code>DD</code> <code>D</code> day, <code>dddd</code> <code>ddd</code> weekday, <code>HH</code> <code>H</code> <code>hh</code> <code>h</code> hour,
          {' '}<code>mm</code> minutes, <code>ss</code> seconds, <code>A</code> <code>a</code> AM/PM. These letters are replaced even inside words,
          {' '}so literal text must be wrapped in <code>[brackets]</code>: <code>[Date:] YYYY-MM-DD</code>.
        </p>
      </Show>
      <p class="settings-hint">Commit, tag, blame and pull request dates. Example (two hours ago): <code>{example()}</code>.<Show when={s().date_format === 'custom'}> Literal text must be wrapped in [brackets], or its letters are read as date tokens.</Show> Hover a date for the exact time.</p>

      <h3 class="settings-section-title" style="margin-top:20px">Avatars</h3>
      <div class="filter-scope">
        <button class="scope-btn" aria-pressed={s().avatar_style === 'initials'} classList={{ active: s().avatar_style === 'initials' }}
          onClick={() => updateAppSettings({ avatar_style: 'initials' })}>Initials</button>
        <button class="scope-btn" aria-pressed={s().avatar_style === 'blobatar'} classList={{ active: s().avatar_style === 'blobatar' }}
          onClick={() => updateAppSettings({ avatar_style: 'blobatar' })}>Blobatar</button>
      </div>
      <p class="settings-hint">
        Everywhere authors are shown: graph, author filter, commit details, diff. A blobatar is a figure drawn on this computer
        from the author's e-mail address (or name), the same for one author everywhere; nothing is sent anywhere. Initials: the
        author's initials on a color.
      </p>

      <h3 class="settings-section-title" style="margin-top:20px">Toolbar labels</h3>
      <div class="filter-scope">
        <For each={TOOLBAR_LABELS}>
          {(o) => (
            <button class="scope-btn" aria-pressed={s().toolbar_labels === o.id} classList={{ active: s().toolbar_labels === o.id }}
              onClick={() => updateAppSettings({ toolbar_labels: o.id })}>{o.label}</button>
          )}
        </For>
      </div>
      <p class="settings-hint">Auto shows captions under the main actions when the window is at least 1280 px wide.</p>

      <label class="form-label" style="margin-top:16px" for="settings-toast-position">Notification position</label>
      <select
        id="settings-toast-position"
        class="form-input"
        style="width:200px"
        value={s().toast_position}
        onChange={e => updateAppSettings({ toast_position: e.currentTarget.value as ToastPosition })}
      >
        <For each={TOAST_POSITIONS}>{(p) => <option value={p.id} selected={s().toast_position === p.id}>{p.label}</option>}</For>
      </select>

      <label class="form-label" style="margin-top:16px" for="settings-ui-scale">Interface size</label>
      <select
        id="settings-ui-scale"
        class="form-input"
        style="width:120px"
        value={String(s().ui_scale)}
        onChange={e => updateAppSettings({ ui_scale: Number(e.currentTarget.value) })}
      >
        <For each={UI_SCALES}>{(v) => <option value={String(v)} selected={s().ui_scale === v}>{v}%</option>}</For>
      </select>

      <label class="form-checkbox" style="margin-top:16px">
        <input type="checkbox" checked={s().commit_spellcheck} onChange={e => updateAppSettings({ commit_spellcheck: e.currentTarget.checked })} />
        Check spelling in commit and tag messages
      </label>
      <label class="form-checkbox" style="margin-top:8px">
        <input type="checkbox" checked={s().reduce_motion} onChange={e => updateAppSettings({ reduce_motion: e.currentTarget.checked })} />
        Reduce motion (animations and transitions)
      </label>
      <p class="settings-hint">Motion is also reduced when the operating system asks for it.</p>
    </div>
  );
}
