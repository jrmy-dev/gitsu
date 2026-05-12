import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';

export interface Settings {
  theme: 'dark' | 'light' | 'system';
  font_size: number;
  compact_mode: boolean;
  auto_fetch_interval_secs: number;
  default_branch: string;
  gpg_sign_commits: boolean;
  gpg_key_id: string | null;
  author_name: string;
  author_email: string;
  ai_provider: string | null;
  ai_model: string | null;
  commit_message_template: 'conventional_commits' | 'gitmoji' | 'freeform';
  external_editor: string | null;
  diff_context_lines: number;
  auto_refresh_on_focus: boolean;
  confirm_destructive_ops: boolean;
  show_tips_on_startup: boolean;
}

export const [settings, setSettings] = createSignal<Settings | null>(null);

export async function loadSettings(): Promise<void> {
  try {
    const s = await invoke<Settings>('cmd_get_settings');
    setSettings(s);
    applyTheme(s.theme);
  } catch (e) {
    console.error('Failed to load settings:', e);
  }
}

export async function updateSettings(updates: Partial<Settings>): Promise<void> {
  const current = settings();
  if (!current) return;
  const updated = { ...current, ...updates };
  try {
    await invoke('cmd_save_settings', { settings: updated });
    setSettings(updated);
    if (updates.theme !== undefined) applyTheme(updates.theme);
  } catch (e) {
    console.error('Failed to save settings:', e);
  }
}

export async function resetSettings(): Promise<void> {
  try {
    await invoke('cmd_reset_settings');
    await loadSettings();
  } catch (e) {
    console.error('Failed to reset settings:', e);
  }
}

function applyTheme(theme: string): void {
  const html = document.documentElement;
  const isDark =
    theme === 'dark' ||
    (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  html.setAttribute('data-theme', isDark ? 'dark' : 'light');
}
