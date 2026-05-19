import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';

// ── Modal system ───────────────────────────────────────────────────────────
export interface ModalState {
  name: string;
  props?: unknown;
}

export const [activeModal, setActiveModal] = createSignal<ModalState | null>(null);

export function openModal(name: string, props?: unknown) {
  setActiveModal({ name, props });
}

export function closeModal() {
  setActiveModal(null);
}

// ── Panel toggles ──────────────────────────────────────────────────────────
export const [terminalOpen,  setTerminalOpen]  = createSignal(false);
export const [prPanelOpen,   setPrPanelOpen]   = createSignal(false);

// ── Recent action flash (status bar) ──────────────────────────────────────
export const [recentAction, setRecentAction] = createSignal<string | null>(null);
let _actionTimer: ReturnType<typeof setTimeout> | null = null;

export function flashAction(msg: string, durationMs = 3000) {
  if (_actionTimer) clearTimeout(_actionTimer);
  setRecentAction(msg);
  _actionTimer = setTimeout(() => setRecentAction(null), durationMs);
}

// ── App settings ──────────────────────────────────────────────────────────
export interface AppSettings {
  theme:   'dark' | 'light' | 'system';
  density: 'compact' | 'regular' | 'comfy';
  ai_provider: string;
  ai_model:    string;
  ai_api_key:  string;
  // Git identity
  author_name:   string;
  author_email:  string;
  default_branch: string;
  gpg_sign_commits: boolean;
  // Behaviour
  auto_fetch_interval_secs: number;
  confirm_destructive_ops:  boolean;
}

const DEFAULT_SETTINGS: AppSettings = {
  theme:       'dark',
  density:     'regular',
  ai_provider: '',
  ai_model:    '',
  ai_api_key:  '',
  author_name:   '',
  author_email:  '',
  default_branch: 'main',
  gpg_sign_commits: false,
  auto_fetch_interval_secs: 600,
  confirm_destructive_ops:  true,
};

export const [appSettings, setAppSettings] = createSignal<AppSettings>(DEFAULT_SETTINGS);

export async function loadAppSettings(): Promise<void> {
  try {
    const s = await invoke<AppSettings>('cmd_get_settings');
    setAppSettings({ ...DEFAULT_SETTINGS, ...s });
    applyTheme(s.theme ?? 'dark');
    applyDensity(s.density ?? 'regular');
  } catch {
    // first run or backend not ready — use defaults
  }
}

export async function updateAppSettings(patch: Partial<AppSettings>): Promise<void> {
  const next = { ...appSettings(), ...patch };
  setAppSettings(next);
  await invoke('cmd_save_settings', { settings: next }).catch(() => {});
  if (patch.theme)   applyTheme(patch.theme);
  if (patch.density) applyDensity(patch.density);
}

function applyTheme(theme: string) {
  document.documentElement.dataset.theme = theme === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : theme;
}

function applyDensity(density: string) {
  document.documentElement.dataset.density = density;
}
