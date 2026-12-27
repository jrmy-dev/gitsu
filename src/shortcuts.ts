import { activeModal } from './stores/appStore';
import { isDialogOpen } from './components/ConfirmDialog';
import { isCredentialPromptOpen } from './stores/credentialPrompts';
import { getActiveRepo } from './stores/repoStore';
import { showToast } from './components/Toast';
import {
  actionForKey, actionState, allActions, bindingsOf, runAction, CATEGORY_ORDER,
  type ActionCategory, type AppAction,
} from './actions/registry';
import { formatShortcut, hasCommandModifier, isEditableTarget, isFunctionKey, isMac, parseSpec } from './keys';

export { isMac, formatShortcut, matchShortcut, isEditableTarget } from './keys';

/** Display hint for an action's first binding, e.g. "Ctrl+Shift+F" or "⌘⇧F"; '' when unbound. */
export function shortcutHint(id: string): string {
  const spec = bindingsOf(id)[0];
  return spec ? formatShortcut(spec) : '';
}

export interface ShortcutRow { id: string; action: string; kbd: string; category: ActionCategory }

/**
 * Bound actions grouped by category (registry order inside a category), for overlay and settings. An unbound action
 * with a built-in key (`fixedHint`) is listed with it, so the overlay and the palette show the same shortcuts.
 */
export function shortcutRows(): ShortcutRow[] {
  const rows: ShortcutRow[] = [];
  for (const cat of CATEGORY_ORDER) {
    for (const a of allActions()) {
      if (a.category !== cat) continue;
      const specs = bindingsOf(a.id);
      if (!specs.length) {
        const h = a.fixedHint;
        if (h) rows.push({ id: a.id, action: h.note ? `${a.title} (${h.note})` : a.title, kbd: h.keys, category: cat });
        continue;
      }
      rows.push({ id: a.id, action: a.title, kbd: specs.map(s => formatShortcut(s)).join(' / '), category: cat });
    }
  }
  return rows;
}

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

/**
 * The global action bound to the pressed combo, or null when it must not fire now:
 * - `inEditable`: typing in a field or the terminal; only `inInput` actions bound to a combo
 *   with Ctrl / ⌘ / Alt (or an F-key) fire, so single letters never steal typed text;
 * - `inTerminal`: the shell owns the keyboard (readline uses Ctrl+letter, Ctrl+/ = ^_ …);
 *   only the combos of `terminalAllows` reach the app;
 * - `overlayOpen`: a modal or confirm dialog is open; only `overModal` actions fire, so
 *   Mod+B / Mod+O… can't replace a modal with unsaved work (rebase plan, manual merge edit)
 *   and Mod+Z can't stack an undo confirmation over it.
 */
export function findShortcut(
  e: KeyLike, inEditable: boolean, hasRepo: boolean, overlayOpen = false, inTerminal = false, mac = isMac,
): AppAction | null {
  const hit = actionForKey(e, 'global');
  if (!hit) return null;
  const { action: a, spec } = hit;
  if (inEditable || inTerminal) {
    const { mods, key } = parseSpec(spec);
    const commandCombo = hasCommandModifier(spec) || isFunctionKey(key);
    if (!a.inInput || !commandCombo) return null;
    if (inTerminal && !terminalAllows(mods, key, mac)) return null;
  }
  if (a.needsRepo && !hasRepo) return null;
  if (overlayOpen && !a.overModal) return null;
  return a;
}

/**
 * Combos the terminal lets through to the app: Ctrl+` (toggle), Ctrl+Tab / Ctrl+Shift+Tab,
 * Ctrl+digit (tabs), Ctrl+PageUp / PageDown (terminal tabs), F-keys, Ctrl+Shift+letter off macOS and any ⌘ combo on macOS.
 * Everything else (Ctrl+letter, Ctrl+/, Ctrl+-, Ctrl+, …) goes to the shell.
 */
export function terminalAllows(mods: ReadonlySet<string>, key: string, mac: boolean = isMac): boolean {
  if (isFunctionKey(key)) return true;
  if (mac && mods.has('Mod')) return true;
  if (!mods.has('Mod') && !mods.has('Ctrl')) return false;
  if (key === '`' || key === 'Tab' || /^[0-9]$/.test(key) || key === 'PageUp' || key === 'PageDown') return true;
  return !mac && /^[a-z]$/i.test(key) && mods.has('Shift');
}

/** Ctrl / ⌘ + these letters open WebView2's print, open, save, find… dialogs. */
const BROWSER_DIALOG_KEYS = new Set(['p', 'o', 's', 'f', 'g', 'h', 'j', 'u']);

/**
 * While a modal is open, an app combo that may not fire is still swallowed so WebView2 does
 * not open its own dialogs over it, except in text fields where the native editing keys
 * (Ctrl+Z, Ctrl+A…) must keep working; there only the browser-dialog combos are blocked.
 */
export function blockNativeCombo(e: KeyLike, editable: boolean, mac: boolean = isMac): boolean {
  if (!findShortcut(e, false, true, false, false, mac)) return false;
  if (!editable) return true;
  const cmd = mac ? e.metaKey : e.ctrlKey;
  return cmd && !e.altKey && BROWSER_DIALOG_KEYS.has((e.key ?? '').toLowerCase());
}

let unregister: (() => void) | null = null;

/**
 * Installs the app-wide keyboard shortcut handler. Idempotent: calling it again
 * returns the same disposer, so both App and the toolbar may call it safely.
 */
export function registerGlobalShortcuts(): () => void {
  if (unregister) return unregister;
  const handler = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.repeat || e.isComposing) return;
    const overlayOpen = !!activeModal() || isDialogOpen() || isCredentialPromptOpen();
    const target = e.target as HTMLElement | null;
    const inTerminal = !!target?.closest?.('.terminal-panel');
    const editable = isEditableTarget(target);
    const a = findShortcut(e, editable, !!getActiveRepo(), overlayOpen, inTerminal);
    if (!a) {
      if (overlayOpen && blockNativeCombo(e, editable)) e.preventDefault();
      return;
    }
    // Ctrl+P / Ctrl+O would otherwise open WebView2's print / file dialogs.
    e.preventDefault();
    e.stopPropagation();
    const st = actionState(a);
    if (!st.enabled) {
      if (st.reason) showToast(st.reason, 'info', a.title);
      return;
    }
    runAction(a);
  };
  window.addEventListener('keydown', handler);
  unregister = () => {
    window.removeEventListener('keydown', handler);
    unregister = null;
  };
  return unregister;
}
