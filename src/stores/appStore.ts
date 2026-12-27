import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { toastError } from '../utils/errorHandler';
import type { EolSetting } from '../utils/textFile';
import { applyMotion, type MotionSetting } from '../utils/motion';
import { setUiScale } from './zoomStore';

// ── Modal system ───────────────────────────────────────────────────────────
export interface ModalState {
  name: string;
  props?: unknown;
}

export const [activeModal, setActiveModal] = createSignal<ModalState | null>(null);

/** Asked before openModal() replaces the open modal with another one; false keeps the open modal (unsaved changes). */
export const [modalGuard, setModalGuard] = createSignal<(() => Promise<boolean>) | null>(null);

/** Synchronous unless a guard has to be asked (callers ignore the promise). */
export async function openModal(name: string, props?: unknown): Promise<void> {
  // The provider form lives inline in Settings › AI now: older callers land there instead of a second modal.
  // 'styles' keeps its deep link to the Styles and instructions section of the tab.
  const next: ModalState = name === 'ai-settings' ? { name: 'settings', props: props === 'styles' ? 'ai:styles' : 'ai' } : { name, props };
  // Switching tabs inside the same modal is not leaving it: only another modal asks.
  const cur = activeModal();
  if (cur && cur.name !== next.name) {
    const guard = modalGuard();
    if (guard && !(await guard())) return;
  }
  setActiveModal(next);
}

export function closeModal() {
  setActiveModal(null);
}

// ── Panel toggles ──────────────────────────────────────────────────────────
export const [terminalOpen,  setTerminalOpen]  = createSignal(false);
export const [prPanelOpen,   setPrPanelOpen]   = createSignal(false);
/** Branches a new pull request form starts with (set before opening the panel, taken once). */
export const [prDraft,       setPrDraft]       = createSignal<{ head: string; base: string } | null>(null);

// ── Recent action flash (status bar) ──────────────────────────────────────
export const [recentAction, setRecentAction] = createSignal<string | null>(null);
let _actionTimer: ReturnType<typeof setTimeout> | null = null;

export function flashAction(msg: string, durationMs = 3000) {
  if (_actionTimer) clearTimeout(_actionTimer);
  setRecentAction(msg);
  _actionTimer = setTimeout(() => setRecentAction(null), durationMs);
}

// ── App settings ──────────────────────────────────────────────────────────
/** Colour palettes drawn over the dark or light base theme (`styles/palettes.css`). */
export const PALETTES = [
  { id: 'nord', label: 'Nord', base: 'dark' },
  { id: 'dracula', label: 'Dracula', base: 'dark' },
  { id: 'tokyo_night', label: 'Tokyo Night', base: 'dark' },
  { id: 'gruvbox_dark', label: 'Gruvbox Dark', base: 'dark' },
  { id: 'catppuccin_mocha', label: 'Catppuccin Mocha', base: 'dark' },
  { id: 'catppuccin_latte', label: 'Catppuccin Latte', base: 'light' },
  { id: 'gruvbox_light', label: 'Gruvbox Light', base: 'light' },
] as const;
export type PaletteId = (typeof PALETTES)[number]['id'];
export type ThemeSetting = 'dark' | 'light' | 'system' | PaletteId;

/** Every theme choice with its label, in picker order (Settings and the command palette). */
export const THEME_CHOICES: { id: ThemeSetting; label: string }[] = [
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
  { id: 'system', label: 'System' },
  ...PALETTES.map(p => ({ id: p.id, label: p.label })),
];

/** The palette's attribute value in CSS (`tokyo_night` → `tokyo-night`), or null for a base theme. */
export function paletteAttr(theme: ThemeSetting): string | null {
  return PALETTES.some(p => p.id === theme) ? theme.replace(/_/g, '-') : null;
}
export type AvatarStyle = 'initials' | 'blobatar';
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
  /** Annotated tags created in Gitsu are signed. */
  gpg_sign_tags: boolean;
  /** The composer's "Skip hooks" option starts on. */
  skip_hooks_by_default: boolean;
  /** Remove comment lines when the repository has a commit template. */
  strip_comment_lines: boolean;
  /** Predict conflicts of the current branch with its upstream and targets (status bar). */
  conflict_prediction: boolean;
  /** Comma-separated branches to compare with; '' = the remote's default branch, else main / master / develop. */
  conflict_prediction_targets: string;
  // Behaviour
  auto_fetch_interval_secs: number;
  confirm_destructive_ops:  boolean;
  /** Integrated terminal shell (path or command); empty = backend default (pwsh, powershell, COMSPEC). */
  terminal_shell: string;
  // SSH / HTTPS authentication
  use_ssh_agent: boolean;
  /** Private key tried first; empty = none. Its public key is `<path>.pub`. */
  ssh_private_key: string;
  use_credential_helper: boolean;
  /** Windows integrated authentication (NTLM / Kerberos) for HTTPS servers that ask. */
  use_integrated_auth: boolean;
  /** How Pull integrates a diverged upstream. */
  pull_mode: PullMode;
  /** Stash tracked changes before a pull, restore them after. */
  pull_autostash: boolean;
  /** Fetch and Pull fetch every remote. */
  fetch_all_remotes: boolean;
  /** null: follow Git's fetch.prune. */
  prune_on_fetch: boolean | null;
  /** Self-hosted servers for links to commits, branches and files. */
  hosting_hosts: HostingHost[];
  // UI preferences (Settings › Appearance)
  date_format: DateFormat;
  /** Pattern of the `custom` date format (`YYYY-MM-DD HH:mm`…). */
  date_format_custom: string;
  toolbar_labels: ToolbarLabels;
  toast_position: ToastPosition;
  /** Spell checking in commit and tag messages. */
  commit_spellcheck: boolean;
  /** System follows the OS reduced-motion preference; On and Off override it. */
  motion: MotionSetting;
  /** Interface zoom in percent. */
  ui_scale: number;
  /** OS notification when a long operation ends while the window is in the background. */
  notify_background_ops: boolean;
  /** Look for a newer Gitsu shortly after startup and every 6 hours. */
  check_for_updates: boolean;
  /** Tabs of worktrees of the same repository kept adjacent and visually grouped. */
  group_worktree_tabs: boolean;
  /** User key bindings by action id (replace the defaults; [] unbinds). */
  key_bindings: Record<string, string[]>;
  // Code views (diff, file, blame, editor)
  syntax_highlighting: boolean;
  /** CSS font family; empty = the app's monospace font. */
  editor_font_family: string;
  editor_font_size: number;
  editor_tab_size: number;
  editor_line_numbers: boolean;
  /** Default word wrap of diffs and file views. */
  editor_word_wrap: boolean;
  /** Line ending for files without one yet. */
  editor_eol: EolSetting;
  // Commit graph
  /** Commits loaded when the graph opens. */
  graph_initial_commits: number;
  /** Load more commits while scrolling near the end. */
  graph_lazy_loading: boolean;
  /** Author avatars: a blobatar generated locally from the e-mail address, or initials. */
  avatar_style: AvatarStyle;
  /** One WIP row per other worktree with uncommitted changes. */
  graph_worktree_wip: boolean;
  // Integrated terminal
  /** CSS font family; empty = the app's monospace font. */
  terminal_font_family: string;
  terminal_font_size: number;
  terminal_line_height: number;
  terminal_cursor_style: TerminalCursorStyle;
  terminal_scrollback: number;
  /** Sessions without keyboard focus are drawn dimmed. */
  terminal_dim_unfocused: boolean;
  /** Completion popup for `git …` lines typed in the terminal. */
  terminal_git_autocomplete: boolean;
  // Agent sessions
  /** Agent preselected for new sessions: an agent id or 'custom'. */
  agent_default: string;
  agent_custom_command: string;
  /** Arguments as one line (quotes group words). */
  agent_custom_args: string;
  /** Update initialized submodules after checkout and pull (repositories can override). */
  submodule_auto_update: boolean;
  /** Fetch initialized submodules after a fetch (repositories can override). */
  submodule_fetch_recursive: boolean;
  /** Delete the `.orig` backup an external merge tool leaves next to a file once it is resolved. */
  delete_orig_after_merge: boolean;
  // External tools ('' = none; 'custom' uses the matching command)
  /** Detected editor id ("vscode", "jetbrains:idea"…) or 'custom'. */
  external_editor: string;
  /** Custom editor command: $REPO, $FILE, $LINE. */
  external_editor_command: string;
  /** Detected terminal id or 'custom'; '' = the first detected terminal. */
  external_terminal: string;
  external_terminal_command: string;
  /** 'git-config', a Git tool name ("meld", "bc"…) or 'custom'. */
  diff_tool: string;
  /** Custom diff command: $LOCAL, $REMOTE, $MERGED, $FILE. */
  diff_tool_command: string;
  merge_tool: string;
  /** Custom merge command: $BASE, $LOCAL, $REMOTE, $MERGED. */
  merge_tool_command: string;
}

export type DateFormat = 'relative' | 'date' | 'datetime' | 'iso' | 'custom';
/** `auto`: captions under the main toolbar actions on wide windows only. */
export type ToolbarLabels = 'auto' | 'on' | 'off';
export type ToastPosition = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';

export const UI_SCALES = [80, 90, 100, 110, 125, 150] as const;

function oneOf<T extends string>(values: readonly T[]) {
  return (v: unknown): v is T => typeof v === 'string' && (values as readonly string[]).includes(v);
}
const isDateFormat = oneOf<DateFormat>(['relative', 'date', 'datetime', 'iso', 'custom']);
const isToolbarLabels = oneOf<ToolbarLabels>(['auto', 'on', 'off']);
const isToastPosition = oneOf<ToastPosition>(['bottom-right', 'bottom-left', 'top-right', 'top-left']);
const isMotion = oneOf<MotionSetting>(['system', 'on', 'off']);

function uiScale(v: unknown): number {
  return typeof v === 'number' && (UI_SCALES as readonly number[]).includes(v) ? v : 100;
}

export interface HostingHost {
  host: string;
  provider: 'github' | 'gitlab' | 'bitbucket';
}

function hostingHosts(v: unknown): HostingHost[] {
  if (!Array.isArray(v)) return [];
  return v.filter((h): h is HostingHost =>
    !!h && typeof h.host === 'string' && ['github', 'gitlab', 'bitbucket'].includes(h.provider));
}

export type PullMode = 'ff-only' | 'merge' | 'rebase';

function isPullMode(v: unknown): v is PullMode {
  return v === 'ff-only' || v === 'merge' || v === 'rebase';
}

export type TerminalCursorStyle = 'block' | 'underline' | 'bar';

export const GRAPH_INITIAL_MIN = 100;
export const GRAPH_INITIAL_MAX = 100_000;

const DEFAULT_SETTINGS: AppSettings = {
  theme:       'system',
  density:     'regular',
  ai_provider: '',
  ai_model:    '',
  ai_api_key:  '',
  author_name:   '',
  author_email:  '',
  default_branch: 'main',
  gpg_sign_commits: false,
  gpg_sign_tags: false,
  skip_hooks_by_default: false,
  strip_comment_lines: true,
  conflict_prediction: true,
  conflict_prediction_targets: '',
  auto_fetch_interval_secs: 600,
  confirm_destructive_ops:  true,
  terminal_shell: '',
  use_ssh_agent: true,
  ssh_private_key: '',
  use_credential_helper: true,
  use_integrated_auth: false,
  pull_mode: 'merge',
  pull_autostash: false,
  fetch_all_remotes: false,
  prune_on_fetch: null,
  hosting_hosts: [],
  date_format: 'relative',
  date_format_custom: '',
  toolbar_labels: 'auto',
  toast_position: 'bottom-right',
  commit_spellcheck: true,
  motion: 'system',
  ui_scale: 100,
  notify_background_ops: true,
  check_for_updates: true,
  group_worktree_tabs: true,
  key_bindings: {},
  syntax_highlighting: true,
  editor_font_family: '',
  editor_font_size: 12,
  editor_tab_size: 4,
  editor_line_numbers: true,
  editor_word_wrap: false,
  editor_eol: 'auto',
  graph_initial_commits: 2000,
  graph_lazy_loading: true,
  avatar_style: 'blobatar',
  graph_worktree_wip: true,
  terminal_font_family: '',
  terminal_font_size: 12.5,
  terminal_line_height: 1.35,
  terminal_cursor_style: 'block',
  terminal_scrollback: 5000,
  terminal_dim_unfocused: true,
  terminal_git_autocomplete: true,
  agent_default: 'claude',
  agent_custom_command: '',
  agent_custom_args: '',
  submodule_auto_update: false,
  submodule_fetch_recursive: false,
  delete_orig_after_merge: true,
  external_editor: '',
  external_editor_command: '',
  external_terminal: '',
  external_terminal_command: '',
  diff_tool: '',
  diff_tool_command: '',
  merge_tool: '',
  merge_tool_command: '',
};

const clampInt = (v: number, min: number, max: number, d: number) =>
  (Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : d);

const clampNum = (v: number, min: number, max: number, d: number) =>
  (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);

function isCursorStyle(v: unknown): v is TerminalCursorStyle {
  return v === 'block' || v === 'underline' || v === 'bar';
}

function isEolSetting(v: unknown): v is EolSetting {
  return v === 'auto' || v === 'lf' || v === 'crlf';
}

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
  return THEME_CHOICES.some(t => t.id === v);
}

/** Keeps only well-formed entries: { actionId: string[] }. */
export function sanitizeKeyBindings(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [id, specs] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(specs)) out[id] = specs.filter((s): s is string => typeof s === 'string' && s.length > 0);
  }
  return out;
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
    gpg_sign_tags: bool('gpg_sign_tags', false),
    skip_hooks_by_default: bool('skip_hooks_by_default', false),
    strip_comment_lines: bool('strip_comment_lines', true),
    conflict_prediction: bool('conflict_prediction', true),
    conflict_prediction_targets: str('conflict_prediction_targets', ''),
    auto_fetch_interval_secs: num('auto_fetch_interval_secs', DEFAULT_SETTINGS.auto_fetch_interval_secs),
    confirm_destructive_ops: bool('confirm_destructive_ops', true),
    terminal_shell: str('terminal_shell', ''),
    use_ssh_agent: bool('use_ssh_agent', true),
    ssh_private_key: str('ssh_private_key', ''),
    use_credential_helper: bool('use_credential_helper', true),
    use_integrated_auth: bool('use_integrated_auth', false),
    pull_mode: isPullMode(raw.pull_mode) ? raw.pull_mode : 'merge',
    pull_autostash: bool('pull_autostash', false),
    fetch_all_remotes: bool('fetch_all_remotes', false),
    prune_on_fetch: typeof raw.prune_on_fetch === 'boolean' ? raw.prune_on_fetch : null,
    hosting_hosts: hostingHosts(raw.hosting_hosts),
    date_format: isDateFormat(raw.date_format) ? raw.date_format : DEFAULT_SETTINGS.date_format,
    date_format_custom: str('date_format_custom', ''),
    toolbar_labels: isToolbarLabels(raw.toolbar_labels) ? raw.toolbar_labels : DEFAULT_SETTINGS.toolbar_labels,
    toast_position: isToastPosition(raw.toast_position) ? raw.toast_position : DEFAULT_SETTINGS.toast_position,
    commit_spellcheck: bool('commit_spellcheck', true),
    // The former checkbox only stored "on" (reduce): it maps to Off, anything else to System.
    motion: isMotion(raw.motion) ? raw.motion : raw.reduce_motion === true ? 'off' : 'system',
    ui_scale: uiScale(raw.ui_scale),
    notify_background_ops: bool('notify_background_ops', true),
    check_for_updates: bool('check_for_updates', true),
    group_worktree_tabs: bool('group_worktree_tabs', true),
    key_bindings: sanitizeKeyBindings(raw.key_bindings),
    syntax_highlighting: bool('syntax_highlighting', true),
    editor_font_family: str('editor_font_family', ''),
    editor_font_size: clampInt(num('editor_font_size', 12), 8, 32, 12),
    editor_tab_size: clampInt(num('editor_tab_size', 4), 1, 16, 4),
    editor_line_numbers: bool('editor_line_numbers', true),
    editor_word_wrap: bool('editor_word_wrap', false),
    editor_eol: isEolSetting(raw.editor_eol) ? raw.editor_eol : 'auto',
    graph_initial_commits: clampInt(num('graph_initial_commits', 2000), GRAPH_INITIAL_MIN, GRAPH_INITIAL_MAX, 2000),
    graph_lazy_loading: bool('graph_lazy_loading', true),
    avatar_style: raw.avatar_style === 'initials' ? 'initials' : 'blobatar',
    graph_worktree_wip: bool('graph_worktree_wip', true),
    terminal_font_family: str('terminal_font_family', ''),
    terminal_font_size: clampNum(num('terminal_font_size', 12.5), 8, 32, 12.5),
    terminal_line_height: clampNum(num('terminal_line_height', 1.35), 1, 2, 1.35),
    terminal_cursor_style: isCursorStyle(raw.terminal_cursor_style) ? raw.terminal_cursor_style : 'block',
    terminal_scrollback: clampInt(num('terminal_scrollback', 5000), 0, 100_000, 5000),
    terminal_dim_unfocused: bool('terminal_dim_unfocused', true),
    terminal_git_autocomplete: bool('terminal_git_autocomplete', true),
    agent_default: str('agent_default', 'claude') || 'claude',
    agent_custom_command: str('agent_custom_command', ''),
    agent_custom_args: str('agent_custom_args', ''),
    submodule_auto_update: bool('submodule_auto_update', false),
    submodule_fetch_recursive: bool('submodule_fetch_recursive', false),
    delete_orig_after_merge: bool('delete_orig_after_merge', true),
    external_editor: str('external_editor', ''),
    external_editor_command: str('external_editor_command', ''),
    external_terminal: str('external_terminal', ''),
    external_terminal_command: str('external_terminal_command', ''),
    diff_tool: str('diff_tool', ''),
    diff_tool_command: str('diff_tool_command', ''),
    merge_tool: str('merge_tool', ''),
    merge_tool_command: str('merge_tool_command', ''),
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
    gpg_sign_tags: s.gpg_sign_tags,
    skip_hooks_by_default: s.skip_hooks_by_default,
    strip_comment_lines: s.strip_comment_lines,
    conflict_prediction: s.conflict_prediction,
    conflict_prediction_targets: s.conflict_prediction_targets.trim(),
    auto_fetch_interval_secs: Math.max(0, Math.floor(s.auto_fetch_interval_secs || 0)),
    confirm_destructive_ops: s.confirm_destructive_ops,
    terminal_shell: s.terminal_shell.trim() || null,
    use_ssh_agent: s.use_ssh_agent,
    ssh_private_key: s.ssh_private_key.trim() || null,
    use_credential_helper: s.use_credential_helper,
    use_integrated_auth: s.use_integrated_auth,
    pull_mode: s.pull_mode,
    pull_autostash: s.pull_autostash,
    fetch_all_remotes: s.fetch_all_remotes,
    prune_on_fetch: s.prune_on_fetch,
    hosting_hosts: s.hosting_hosts.filter(h => h.host.trim()),
    date_format: s.date_format,
    date_format_custom: s.date_format_custom,
    toolbar_labels: s.toolbar_labels,
    toast_position: s.toast_position,
    commit_spellcheck: s.commit_spellcheck,
    motion: s.motion,
    // Kept for an older build reading the same settings file.
    reduce_motion: s.motion === 'off',
    ui_scale: s.ui_scale,
    notify_background_ops: s.notify_background_ops,
    check_for_updates: s.check_for_updates,
    group_worktree_tabs: s.group_worktree_tabs,
    key_bindings: s.key_bindings,
    syntax_highlighting: s.syntax_highlighting,
    editor_font_family: s.editor_font_family.trim(),
    editor_font_size: clampInt(s.editor_font_size, 8, 32, 12),
    editor_tab_size: clampInt(s.editor_tab_size, 1, 16, 4),
    editor_line_numbers: s.editor_line_numbers,
    editor_word_wrap: s.editor_word_wrap,
    editor_eol: s.editor_eol,
    graph_initial_commits: clampInt(s.graph_initial_commits, GRAPH_INITIAL_MIN, GRAPH_INITIAL_MAX, 2000),
    graph_lazy_loading: s.graph_lazy_loading,
    avatar_style: s.avatar_style,
    graph_worktree_wip: s.graph_worktree_wip,
    terminal_font_family: s.terminal_font_family.trim(),
    terminal_font_size: clampNum(s.terminal_font_size, 8, 32, 12.5),
    terminal_line_height: clampNum(s.terminal_line_height, 1, 2, 1.35),
    terminal_cursor_style: s.terminal_cursor_style,
    terminal_scrollback: clampInt(s.terminal_scrollback, 0, 100_000, 5000),
    terminal_dim_unfocused: s.terminal_dim_unfocused,
    terminal_git_autocomplete: s.terminal_git_autocomplete,
    agent_default: s.agent_default || 'claude',
    agent_custom_command: s.agent_custom_command.trim(),
    agent_custom_args: s.agent_custom_args.trim(),
    submodule_auto_update: s.submodule_auto_update,
    submodule_fetch_recursive: s.submodule_fetch_recursive,
    delete_orig_after_merge: s.delete_orig_after_merge,
    external_editor: s.external_editor || null,
    external_editor_command: s.external_editor_command.trim(),
    external_terminal: s.external_terminal || null,
    external_terminal_command: s.external_terminal_command.trim(),
    diff_tool: s.diff_tool || null,
    diff_tool_command: s.diff_tool_command.trim(),
    merge_tool: s.merge_tool || null,
    merge_tool_command: s.merge_tool_command.trim(),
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
  applyUiPreferences(appSettings());
  applyEditorPrefs(appSettings());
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
  if (EDITOR_KEYS.some(k => k in patch)) applyEditorPrefs(appSettings());
  if (patch.density) {
    applyDensity(patch.density);
    try { localStorage.setItem(DENSITY_KEY, patch.density); } catch {}
  }
  applyUiPreferences(appSettings());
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
  if (theme === 'dark' || theme === 'light') return theme;
  return PALETTES.find(p => p.id === theme)?.base ?? 'dark';
}

function applyTheme(theme: ThemeSetting) {
  const root = document.documentElement.dataset;
  root.theme = resolveTheme(theme, systemDark?.matches ?? true);
  const palette = paletteAttr(theme);
  if (palette) root.palette = palette; else delete root.palette;
}

// Follow live OS theme changes while the "system" theme is selected.
systemDark?.addEventListener?.('change', () => {
  if (appSettings().theme === 'system') applyTheme('system');
});

function applyDensity(density: Density) {
  document.documentElement.dataset.density = density;
}

let appliedScale = 100;

/** Root attributes read by the stylesheet (toolbar captions, toasts, motion) and the webview zoom. */
function applyUiPreferences(s: AppSettings) {
  const root = document.documentElement.dataset;
  root.toolbarLabels = s.toolbar_labels;
  root.toastPosition = s.toast_position;
  applyMotion(s.motion);
  if (s.ui_scale !== appliedScale) {
    appliedScale = s.ui_scale;
    setUiScale(s.ui_scale);
  }
}

// ── Code views ────────────────────────────────────────────────────────────
const EDITOR_KEYS: (keyof AppSettings)[] = ['editor_font_family', 'editor_font_size', 'editor_tab_size', 'editor_line_numbers'];

/** Quotes a family name for CSS unless it is a generic family or already quoted / a list. */
export function cssFontFamily(family: string): string {
  const f = family.trim();
  if (!f) return '';
  if (/[,"']/.test(f) || /^(monospace|ui-monospace|serif|sans-serif|system-ui)$/i.test(f)) return f;
  return `"${f}"`;
}

/** Font, size, tab size and line numbers of code views, as CSS variables on <html>. */
function applyEditorPrefs(s: AppSettings) {
  const root = document.documentElement;
  const family = cssFontFamily(s.editor_font_family);
  if (family) root.style.setProperty('--code-font', `${family}, var(--font-mono)`);
  else root.style.removeProperty('--code-font');
  root.style.setProperty('--code-size', `${s.editor_font_size}px`);
  root.style.setProperty('--code-tab-size', String(s.editor_tab_size));
  root.dataset.lineNumbers = s.editor_line_numbers ? 'on' : 'off';
}
