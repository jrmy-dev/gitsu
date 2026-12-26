import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { settingsFromBackend, settingsToBackend, resolveTheme, paletteAttr } from '../stores/appStore';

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
    expect(s.theme).toBe('system');
    expect(s.ai_provider).toBe('');
    expect(s.auto_fetch_interval_secs).toBe(0);
  });

  it('keeps palette themes and resolves them to their base', () => {
    expect(settingsFromBackend({ theme: 'tokyo_night' }, null).theme).toBe('tokyo_night');
    expect(resolveTheme('tokyo_night', false)).toBe('dark');
    expect(resolveTheme('catppuccin_latte', true)).toBe('light');
    expect(paletteAttr('tokyo_night')).toBe('tokyo-night');
    expect(paletteAttr('system')).toBeNull();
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

  it('maps the commit hook preference', () => {
    expect(settingsFromBackend({}, null).skip_hooks_by_default).toBe(false);
    const ui = settingsFromBackend({ skip_hooks_by_default: true }, null);
    expect(ui.skip_hooks_by_default).toBe(true);
    expect(settingsToBackend(ui, {}).skip_hooks_by_default).toBe(true);
  });

  it('strips template comment lines unless turned off', () => {
    expect(settingsFromBackend({}, null).strip_comment_lines).toBe(true);
    const ui = settingsFromBackend({ strip_comment_lines: false }, null);
    expect(ui.strip_comment_lines).toBe(false);
    expect(settingsToBackend(ui, {}).strip_comment_lines).toBe(false);
  });

  it('maps the SSH and credential helper options', () => {
    const d = settingsFromBackend({}, null);
    expect([d.use_ssh_agent, d.use_credential_helper, d.ssh_private_key]).toEqual([true, true, '']);
    const ui = settingsFromBackend({ use_ssh_agent: false, use_credential_helper: false, ssh_private_key: '~/.ssh/id_work' }, null);
    const out = settingsToBackend(ui, {});
    expect([out.use_ssh_agent, out.use_credential_helper, out.ssh_private_key]).toEqual([false, false, '~/.ssh/id_work']);
    expect(settingsToBackend({ ...ui, ssh_private_key: '  ' }, {}).ssh_private_key).toBeNull();
  });

  it('keeps integrated authentication off unless turned on', () => {
    expect(settingsFromBackend({}, null).use_integrated_auth).toBe(false);
    const ui = settingsFromBackend({ use_integrated_auth: true }, null);
    expect(ui.use_integrated_auth).toBe(true);
    expect(settingsToBackend(ui, {}).use_integrated_auth).toBe(true);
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

describe('fetch and pull settings', () => {
  it('maps the pull mode, autostash, fetch all and the three prune choices', () => {
    const d = settingsFromBackend({}, null);
    expect([d.pull_mode, d.pull_autostash, d.fetch_all_remotes, d.prune_on_fetch]).toEqual(['merge', false, false, null]);
    const s = settingsFromBackend({ pull_mode: 'ff-only', pull_autostash: true, fetch_all_remotes: true, prune_on_fetch: false }, null);
    expect([s.pull_mode, s.pull_autostash, s.fetch_all_remotes, s.prune_on_fetch]).toEqual(['ff-only', true, true, false]);
    expect(settingsFromBackend({ pull_mode: 'octopus' }, null).pull_mode).toBe('merge');
    const out = settingsToBackend({ ...s, prune_on_fetch: null }, {});
    expect([out.pull_mode, out.pull_autostash, out.fetch_all_remotes, out.prune_on_fetch]).toEqual(['ff-only', true, true, null]);
  });
});

describe('self-hosted servers', () => {
  it('keeps valid entries and drops empty hosts when saving', () => {
    const s = settingsFromBackend({ hosting_hosts: [{ host: 'git.example.com', provider: 'gitlab' }, { host: 'x', provider: 'svn' }, null] }, null);
    expect(s.hosting_hosts).toEqual([{ host: 'git.example.com', provider: 'gitlab' }]);
    const out = settingsToBackend({ ...s, hosting_hosts: [...s.hosting_hosts, { host: ' ', provider: 'github' }] }, {});
    expect(out.hosting_hosts).toEqual([{ host: 'git.example.com', provider: 'gitlab' }]);
  });
});

describe('avatar style', () => {
  it('defaults to blobatar, keeps initials and migrates gravatar', () => {
    expect(settingsFromBackend({}, null).avatar_style).toBe('blobatar');
    expect(settingsFromBackend({ avatar_style: 'initials' }, null).avatar_style).toBe('initials');
    expect(settingsFromBackend({ avatar_style: 'gravatar', graph_gravatar: true }, null).avatar_style).toBe('blobatar');
    // A saved "gravatar" is written back as "blobatar" on the next save.
    expect(settingsToBackend(settingsFromBackend({ avatar_style: 'gravatar' }, null), {}).avatar_style).toBe('blobatar');
    const s = settingsFromBackend({ avatar_style: 'initials' }, null);
    expect(settingsToBackend(s, {}).avatar_style).toBe('initials');
  });
});
