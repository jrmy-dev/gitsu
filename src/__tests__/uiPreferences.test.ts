import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { settingsFromBackend, settingsToBackend } from '../stores/appStore';
import { DATE_FORMATS, formatPattern, formatRelative, formatTimestamp } from '../utils/dateFormat';

// Local time, so the expectations hold in any time zone.
const d = new Date(2026, 9, 3, 14, 5, 9); // Saturday 3 October 2026, 14:05:09
const secs = d.getTime() / 1000;

describe('date patterns', () => {
  it('formats every token', () => {
    expect(formatPattern(d, 'YYYY-MM-DD HH:mm:ss')).toBe('2026-10-03 14:05:09');
    expect(formatPattern(d, 'YY/M/D H')).toBe('26/10/3 14');
    expect(formatPattern(d, 'dddd D MMMM YYYY')).toBe('Saturday 3 October 2026');
    expect(formatPattern(d, 'ddd D MMM')).toBe('Sat 3 Oct');
    expect(formatPattern(d, 'hh:mm A')).toBe('02:05 PM');
    expect(formatPattern(d, 'h:mm a')).toBe('2:05 pm');
    expect(formatPattern(new Date(2026, 0, 1, 0, 7), 'h:mm A')).toBe('12:07 AM');
  });

  it('keeps bracketed text and unknown letters as they are', () => {
    expect(formatPattern(d, '[Day] D [at] HH:mm')).toBe('Day 3 at 14:05');
    expect(formatPattern(d, 'YYYY [YYYY] x')).toBe('2026 YYYY x');
  });

  it('reads token letters inside words, so literal text needs brackets', () => {
    expect(formatPattern(d, 'Date: YYYY')).toBe('3pmte: 2026');
    expect(formatPattern(d, '[Date:] YYYY-MM-DD')).toBe('Date: 2026-10-03');
  });
});

describe('relative dates', () => {
  it('uses the largest whole unit', () => {
    expect(formatRelative(1000, 1030)).toBe('just now');
    expect(formatRelative(1000, 1000 + 5 * 60)).toBe('5m ago');
    expect(formatRelative(1000, 1000 + 3 * 3600)).toBe('3h ago');
    expect(formatRelative(1000, 1000 + 2 * 86400)).toBe('2d ago');
    expect(formatRelative(1000, 1000 + 61 * 86400)).toBe('2mo ago');
    expect(formatRelative(1000, 1000 + 800 * 86400)).toBe('2y ago');
  });

  it('shows a future date (clock skew) as a date', () => {
    expect(formatRelative(secs, secs - 3600)).toBe('2026-10-03');
  });
});

describe('formatTimestamp', () => {
  it('applies each format', () => {
    expect(formatTimestamp(secs, { format: 'relative', nowSecs: secs + 7200 })).toBe('2h ago');
    expect(formatTimestamp(secs, { format: 'iso' })).toBe('2026-10-03 14:05');
    expect(formatTimestamp(secs, { format: 'iso', variant: 'short' })).toBe('2026-10-03');
    expect(formatTimestamp(secs, { format: 'custom', custom: 'D/M/YY' })).toBe('3/10/26');
    expect(formatTimestamp(secs, { format: 'date', locale: 'en-US' })).toBe('Oct 3, 2026');
    expect(formatTimestamp(secs, { format: 'datetime', locale: 'en-US' })).toMatch(/^Oct 3, 2026.*02:05\sPM$/);
  });

  it('gives every fixed format an example in its option label', () => {
    const label = (id: string) => DATE_FORMATS.find(f => f.id === id)?.label ?? '';
    expect(label('date')).toMatch(/^Date \(.+\)$/);
    expect(label('datetime')).toMatch(/^Date and time \(.+\)$/);
    expect(label('iso')).toBe('ISO 8601 (2026-10-13 14:05)');
  });

  it('falls back to ISO for an empty custom pattern and to nothing for a missing date', () => {
    expect(formatTimestamp(secs, { format: 'custom', custom: '  ' })).toBe('2026-10-03 14:05');
    expect(formatTimestamp(0, { format: 'iso' })).toBe('');
  });
});

describe('UI preference settings', () => {
  it('defaults and validates', () => {
    const s = settingsFromBackend({}, null);
    expect(s.date_format).toBe('relative');
    expect(s.avatar_style).toBe('blobatar');
    expect(s.toolbar_labels).toBe('auto');
    expect(s.toast_position).toBe('bottom-right');
    expect(s.commit_spellcheck).toBe(true);
    expect(s.motion).toBe('system');
    expect(s.ui_scale).toBe(100);
    const bad = settingsFromBackend({ date_format: 'roman', toolbar_labels: 'maybe', toast_position: 'center', ui_scale: 333, motion: 'slow' }, null);
    expect([bad.date_format, bad.toolbar_labels, bad.toast_position, bad.ui_scale, bad.motion]).toEqual(['relative', 'auto', 'bottom-right', 100, 'system']);
  });

  it('round-trips through the backend payload', () => {
    const ui = settingsFromBackend({
      date_format: 'custom', date_format_custom: 'D MMM', avatar_style: 'initials', toolbar_labels: 'off',
      toast_position: 'top-left', commit_spellcheck: false, motion: 'off', ui_scale: 125,
    }, null);
    const out = settingsToBackend(ui, {});
    expect(out).toMatchObject({
      date_format: 'custom', date_format_custom: 'D MMM', avatar_style: 'initials', toolbar_labels: 'off',
      toast_position: 'top-left', commit_spellcheck: false, motion: 'off', reduce_motion: true, ui_scale: 125,
    });
    // On is stored as such; the legacy flag only says "reduce" for Off.
    expect(settingsToBackend({ ...ui, motion: 'on' }, {})).toMatchObject({ motion: 'on', reduce_motion: false });
  });
});
