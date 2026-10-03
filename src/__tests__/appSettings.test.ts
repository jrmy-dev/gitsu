import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { settingsFromBackend, settingsToBackend, resolveTheme } from '../stores/appStore';

describe('settings mapping', () => {
  it('falls back to compact_mode when the backend has no density field', () => {
    expect(settingsFromBackend({ compact_mode: true }, null).density).toBe('compact');
    expect(settingsFromBackend({ compact_mode: false }, null).density).toBe('regular');
  });

  it('prefers a backend density, then the locally stored one', () => {
    expect(settingsFromBackend({ density: 'comfy', compact_mode: true }, 'compact').density).toBe('comfy');
    expect(settingsFromBackend({ compact_mode: false }, 'comfy').density).toBe('comfy');
  });

  it('maps nullable AI fields and ignores invalid values', () => {
    const s = settingsFromBackend({ theme: 'neon', ai_provider: null, auto_fetch_interval_secs: 0 }, null);
    expect(s.theme).toBe('dark');
    expect(s.ai_provider).toBe('');
    expect(s.auto_fetch_interval_secs).toBe(0);
  });

  it('round-trips unknown backend fields and syncs compact_mode', () => {
    const ui = settingsFromBackend({ theme: 'light', font_size: 16, terminal_shell: 'pwsh' }, 'compact');
    const out = settingsToBackend(ui, { font_size: 16, terminal_shell: 'pwsh' });
    expect(out.font_size).toBe(16);
    expect(out.terminal_shell).toBe('pwsh');
    expect(settingsToBackend({ ...ui, terminal_shell: '  ' }, {}).terminal_shell).toBeNull();
    expect(out.compact_mode).toBe(true);
    expect(out.theme).toBe('light');
    expect(out.ai_provider).toBeNull();
  });

  it('never sends a negative or fractional fetch interval', () => {
    const ui = settingsFromBackend({}, null);
    expect(settingsToBackend({ ...ui, auto_fetch_interval_secs: -5 }, {}).auto_fetch_interval_secs).toBe(0);
    expect(settingsToBackend({ ...ui, auto_fetch_interval_secs: 90.7 }, {}).auto_fetch_interval_secs).toBe(90);
  });
});

describe('resolveTheme', () => {
  it('resolves system against the OS preference', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
  });
});
