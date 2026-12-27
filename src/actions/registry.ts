// Single registry of app actions shared by the global key handler, the command palette,
// the shortcut overlay and Settings › Shortcuts. Register new actions (and palette pickers)
// here; key bindings are resolved against the user's overrides from settings.
import { createSignal } from 'solid-js';
import { appSettings, openModal } from '../stores/appStore';
import { activeRepoId } from '../stores/repoStore';
import { hasCommandModifier, isFunctionKey, matchShortcutPass, normalizeSpec, parseSpec } from '../keys';
import { pushRecent } from '../utils/shellUtils';

export type ActionCategory =
  | 'Application' | 'View' | 'Tabs' | 'Repository' | 'Remote' | 'Branch'
  | 'Working tree' | 'Commit' | 'History' | 'Graph';

export const CATEGORY_ORDER: ActionCategory[] = [
  'Application', 'View', 'Tabs', 'Repository', 'Remote', 'Branch', 'Working tree', 'Commit', 'History', 'Graph',
];

/** 'graph' actions only fire while the commit graph has focus (Graph dispatches them). */
export type ActionScope = 'global' | 'graph';

export interface AppAction {
  id: string;
  title: string;
  category: ActionCategory;
  keywords?: string[];
  /** Default key bindings; the first one is shown as the hint. */
  keys?: string[];
  scope?: ActionScope;
  /** Fires while typing in a text field (only for combos with Ctrl / ⌘ / Alt or F-keys). */
  inInput?: boolean;
  /** Fires over an open modal or confirm (it neither replaces nor mutates anything). */
  overModal?: boolean;
  needsRepo?: boolean;
  /** true when the action can run now; false, or the reason shown to the user, when not. */
  enabled?: () => boolean | string;
  /** Not listed in the palette (still bindable and shown with the shortcuts); a function when it depends on the repository. */
  hidden?: boolean | (() => boolean);
  /** Opens this palette picker instead of running directly. */
  picker?: string;
  /** Current state of an on/off action, shown in the palette (a toggle that hides its state reads as a guess). */
  checked?: () => boolean;
  /** A key that triggers it outside the binding system (e.g. inside one text field), shown where no binding exists: `keys` already formatted, `note` the context. */
  fixedHint?: { keys: string; note?: string };
  run: () => unknown;
}

const actions = new Map<string, AppAction>();
// Bumped on (un)registration so views listing actions refresh.
const [registryVersion, setRegistryVersion] = createSignal(0);

export function registerActions(list: AppAction[]): void {
  for (const a of list) actions.set(a.id, a);
  setRegistryVersion(v => v + 1);
}

export function unregisterAction(id: string): void {
  if (actions.delete(id)) setRegistryVersion(v => v + 1);
}

/** Whether the palette leaves the action out; every reader of `hidden` goes through here. */
export function isHidden(a: AppAction): boolean {
  return typeof a.hidden === 'function' ? a.hidden() : !!a.hidden;
}

export function getAction(id: string): AppAction | undefined {
  return actions.get(id);
}

export function allActions(): AppAction[] {
  registryVersion();
  return [...actions.values()];
}

// ── Availability ─────────────────────────────────────────────────────────────

export interface ActionState { enabled: boolean; reason?: string }

export function actionState(a: AppAction, hasRepo: boolean = !!activeRepoId()): ActionState {
  if (a.needsRepo && !hasRepo) return { enabled: false, reason: 'Open a repository first' };
  const r = a.enabled?.() ?? true;
  if (r === true) return { enabled: true };
  return { enabled: false, reason: typeof r === 'string' ? r : undefined };
}

// ── Key bindings ─────────────────────────────────────────────────────────────

export type BindingOverrides = Record<string, string[]>;

export function bindingOverrides(): BindingOverrides {
  return appSettings().key_bindings ?? {};
}

/** Effective bindings of an action: the user's override when set, else the defaults. */
export function bindingsOf(id: string, overrides: BindingOverrides = bindingOverrides()): string[] {
  const own = overrides[id];
  if (own) return own;
  return actions.get(id)?.keys ?? [];
}

export function isOverridden(id: string, overrides: BindingOverrides = bindingOverrides()): boolean {
  return Object.prototype.hasOwnProperty.call(overrides, id);
}

/** Actions (other than `exceptId`) whose effective bindings include `spec`. */
export function conflictsFor(spec: string, exceptId: string | null, overrides: BindingOverrides = bindingOverrides()): AppAction[] {
  const want = normalizeSpec(spec);
  return [...actions.values()].filter(a =>
    a.id !== exceptId && bindingsOf(a.id, overrides).some(s => normalizeSpec(s) === want));
}

/** Every combo bound to more than one action, for a settings warning. */
export function allConflicts(overrides: BindingOverrides = bindingOverrides()): { spec: string; ids: string[] }[] {
  const by = new Map<string, { spec: string; ids: string[] }>();
  for (const a of actions.values()) {
    for (const s of bindingsOf(a.id, overrides)) {
      const k = normalizeSpec(s);
      const e = by.get(k) ?? { spec: s, ids: [] };
      if (!e.ids.includes(a.id)) e.ids.push(a.id);
      by.set(k, e);
    }
  }
  return [...by.values()].filter(e => e.ids.length > 1);
}

/** Why a recorded combo can't be bound to `action`, or null when it can. */
export function bindingProblem(action: AppAction, spec: string): string | null {
  const { key } = parseSpec(spec);
  if (!key) return 'Press a key';
  if ((action.scope ?? 'global') === 'global' && !hasCommandModifier(spec) && !isFunctionKey(key)) {
    return 'Add Ctrl, Alt or ⌘: single keys would fire while typing. They are only allowed for graph navigation.';
  }
  return null;
}

/**
 * New overrides after binding `spec` to `id` (replacing its bindings). With `steal`, the
 * combo is also removed from every action that used it, so the result has no conflict.
 */
export function withBinding(overrides: BindingOverrides, id: string, spec: string, steal = false): BindingOverrides {
  const next: BindingOverrides = { ...overrides, [id]: [spec] };
  if (steal) {
    const want = normalizeSpec(spec);
    for (const other of conflictsFor(spec, id, overrides)) {
      next[other.id] = bindingsOf(other.id, overrides).filter(s => normalizeSpec(s) !== want);
    }
  }
  return next;
}

export function withoutOverride(overrides: BindingOverrides, id: string): BindingOverrides {
  const next = { ...overrides };
  delete next[id];
  return next;
}

/** The action of `scope` bound to the pressed combo (no availability checks). */
export function actionForKey(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>,
  scope: ActionScope,
  overrides: BindingOverrides = bindingOverrides(),
): { action: AppAction; spec: string } | null {
  // Every binding is tried on the printed key before any physical-key fallback.
  for (const pass of ['key', 'code'] as const) {
    for (const a of actions.values()) {
      if ((a.scope ?? 'global') !== scope) continue;
      const spec = bindingsOf(a.id, overrides).find(s => matchShortcutPass(e, s, pass));
      if (spec) return { action: a, spec };
    }
  }
  return null;
}

// ── Recent actions (palette ordering) ───────────────────────────────────────

const RECENT_KEY = 'gitsu_recent_actions';
export const MAX_RECENT_ACTIONS = 8;

function loadRecentActions(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT_ACTIONS) : [];
  } catch { return []; }
}

const [recentActions, setRecentActions] = createSignal<string[]>(loadRecentActions());
export { recentActions };

export function noteRecentAction(id: string): void {
  const next = pushRecent(recentActions(), id, MAX_RECENT_ACTIONS);
  setRecentActions(next);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch {}
}

// ── Pickers ─────────────────────────────────────────────────────────────────

export interface PickerItem {
  id: string;
  label: string;
  /** Secondary text (path, upstream…), shown dimmed and also matched by the query. */
  detail?: string;
  /** Matched in addition to the label (e.g. a file's full path), without highlighting. */
  search?: string;
  /** Right-aligned tag ("current", "open"…). */
  hint?: string;
  /** Set when the item can't be picked; shown in place of running it. */
  disabledReason?: string;
  /** The label is a ref name (branch, tag, remote): shown in the mono face it has everywhere else. */
  mono?: boolean;
  /** The hint is a ref name (a commit's branch or tag): shown in the mono face too. */
  hintMono?: boolean;
  /** Theme colours (background, text, accent) shown as a small chip before the label. */
  swatch?: [bg: string, fg: string, accent: string];
  /** Group heading above the first row of a run of items with the same value. */
  section?: string;
}

export interface PickerResult { items: PickerItem[]; note?: string }

/**
 * A palette sub-step listing items to pick from (branches, files, repositories…). Later
 * features add one with `registerPicker` plus an action whose `picker` is its id.
 */
export interface Picker {
  id: string;
  /** Breadcrumb shown before the query, e.g. "Checkout branch". */
  title: string;
  placeholder: string;
  needsRepo?: boolean;
  load: () => Promise<PickerItem[] | PickerResult> | PickerItem[] | PickerResult;
  pick: (item: PickerItem) => void | Promise<unknown>;
  /** Shown when the list is empty before any filtering. */
  emptyText?: string;
  /** What a row is ("branch", "file"…), for "No branch matches “q”" when a query filters every row out. */
  noun?: string;
  /** Said instead of the rows when every row is disabled for different reasons (one shared reason is said as is). */
  allBlockedText?: string;
}

const pickers = new Map<string, Picker>();

export function registerPicker(p: Picker): void {
  pickers.set(p.id, p);
}

export function getPicker(id: string): Picker | undefined {
  return pickers.get(id);
}

export interface PaletteProps { picker?: string; query?: string }

export function openPalette(props: PaletteProps = {}): void {
  openModal('palette', props);
}

/** Runs an action from the palette or a key binding and remembers it for the palette. */
export function runAction(a: AppAction): void {
  if (!isHidden(a)) noteRecentAction(a.id);
  if (a.picker) { openPalette({ picker: a.picker }); return; }
  void a.run();
}
