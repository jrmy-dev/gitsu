import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { toastError } from '../utils/errorHandler';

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
export type ThemeSetting = 'dark' | 'light' | 'system';
export type Density = 'compact' | 'regular' | 'comfy';

export interface AppSettings {
  theme:   ThemeSetting;
  density: Density;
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
  /** Integrated terminal shell (path or command); empty = backend default (pwsh, powershell, COMSPEC). */
  terminal_shell: string;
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
  terminal_shell: '',
};

// The Rust Settings struct has no `density` field (only `compact_mode`), so the exact
// density is mirrored in localStorage and `compact_mode` is kept in sync for the backend.
const DENSITY_KEY = 'gitsu_density';

export const [appSettings, setAppSettings] = createSignal<AppSettings>(DEFAULT_SETTINGS);

/** Fields the backend round-trips that the UI doesn't model (font_size, templates...). */
let backendExtras: Record<string, unknown> = {};

function isDensity(v: unknown): v is Density {
  return v === 'compact' || v === 'regular' || v === 'comfy';
}

function isTheme(v: unknown): v is ThemeSetting {
  return v === 'dark' || v === 'light' || v === 'system';
}

function readStoredDensity(): Density | null {
  try {
    const v = localStorage.getItem(DENSITY_KEY);
    return isDensity(v) ? v : null;
  } catch { return null; }
}

/** Pure merge of a backend Settings payload into the UI model (exported for tests). */
export function settingsFromBackend(raw: Record<string, unknown>, storedDensity: Density | null): AppSettings {
  const density: Density = isDensity(raw.density)
    ? raw.density
    : storedDensity ?? (raw.compact_mode === true ? 'compact' : 'regular');
  const str = (k: string, d: string) => (typeof raw[k] === 'string' ? raw[k] as string : d);
  const num = (k: string, d: number) => (typeof raw[k] === 'number' ? raw[k] as number : d);
  const bool = (k: string, d: boolean) => (typeof raw[k] === 'boolean' ? raw[k] as boolean : d);
  return {
    ...DEFAULT_SETTINGS,
    theme: isTheme(raw.theme) ? raw.theme : DEFAULT_SETTINGS.theme,
    density,
    ai_provider: str('ai_provider', ''),
    ai_model: str('ai_model', ''),
    author_name: str('author_name', ''),
    author_email: str('author_email', ''),
    default_branch: str('default_branch', 'main') || 'main',
    gpg_sign_commits: bool('gpg_sign_commits', false),
    auto_fetch_interval_secs: num('auto_fetch_interval_secs', DEFAULT_SETTINGS.auto_fetch_interval_secs),
    confirm_destructive_ops: bool('confirm_destructive_ops', true),
    terminal_shell: str('terminal_shell', ''),
  };
}

function withoutKey(o: Record<string, unknown>, key: string): Record<string, unknown> {
  const copy = { ...o };
  delete copy[key];
  return copy;
}

/** Pure inverse of settingsFromBackend: the payload for cmd_save_settings. */
export function settingsToBackend(s: AppSettings, extras: Record<string, unknown>): Record<string, unknown> {
  return {
    ...withoutKey(extras, 'density'),
    theme: s.theme,
    // Rust Settings has no density: it lives in localStorage, compact_mode mirrors it.
    compact_mode: s.density === 'compact',
    ai_provider: s.ai_provider || null,
    ai_model: s.ai_model || null,
    author_name: s.author_name,
    author_email: s.author_email,
    default_branch: s.default_branch || 'main',
    gpg_sign_commits: s.gpg_sign_commits,
    auto_fetch_interval_secs: Math.max(0, Math.floor(s.auto_fetch_interval_secs || 0)),
    confirm_destructive_ops: s.confirm_destructive_ops,
    terminal_shell: s.terminal_shell.trim() || null,
  };
}

/** Restores the backend defaults (and the default density), then reloads them. */
export async function resetAppSettings(): Promise<void> {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  await invoke('cmd_reset_settings');
  try { localStorage.removeItem(DENSITY_KEY); } catch {}
  await loadAppSettings();
}

export async function loadAppSettings(): Promise<void> {
  const storedDensity = readStoredDensity();
  try {
    const raw = await invoke<Record<string, unknown>>('cmd_get_settings');
    backendExtras = { ...raw };
    setAppSettings(settingsFromBackend(raw, storedDensity));
  } catch (e) {
    // Backend not ready / corrupt file — keep defaults but tell the user why.
    if (storedDensity) setAppSettings(s => ({ ...s, density: storedDensity }));
    toastError(e, 'Could not load settings');
  }
  applyTheme(appSettings().theme);
  applyDensity(appSettings().density);
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

async function persistSettings(): Promise<void> {
  try {
    await invoke('cmd_save_settings', { settings: settingsToBackend(appSettings(), backendExtras) });
  } catch (e) {
    toastError(e, 'Could not save settings');
  }
}

/** Applies a settings patch immediately; persistence is debounced so text inputs don't spam disk writes. */
export function updateAppSettings(patch: Partial<AppSettings>): Promise<void> {
  setAppSettings({ ...appSettings(), ...patch });
  if (patch.theme)   applyTheme(patch.theme);
  if (patch.density) {
    applyDensity(patch.density);
    try { localStorage.setItem(DENSITY_KEY, patch.density); } catch {}
  }
  if (saveTimer) clearTimeout(saveTimer);
  return new Promise(resolve => {
    saveTimer = setTimeout(() => { saveTimer = null; persistSettings().then(resolve); }, 300);
  });
}

// ── Theme ─────────────────────────────────────────────────────────────────
const systemDark = typeof window !== 'undefined' && window.matchMedia
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null;

export function resolveTheme(theme: ThemeSetting, prefersDark: boolean): 'dark' | 'light' {
  if (theme === 'system') return prefersDark ? 'dark' : 'light';
  return theme;
}

function applyTheme(theme: ThemeSetting) {
  document.documentElement.dataset.theme = resolveTheme(theme, systemDark?.matches ?? true);
}

// Follow live OS theme changes while the "system" theme is selected.
systemDark?.addEventListener?.('change', () => {
  if (appSettings().theme === 'system') applyTheme('system');
});

function applyDensity(density: Density) {
  document.documentElement.dataset.density = density;
}
