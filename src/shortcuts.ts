import { activeModal, openModal, setTerminalOpen } from './stores/appStore';
import { isDialogOpen } from './components/ConfirmDialog';
import { getActiveRepo } from './stores/repoStore';
import { runFetch, runPull, runPush, runUndo } from './gitActions';

/**
 * Shortcut specs use `Mod` for the platform command key (⌘ on macOS, Ctrl elsewhere),
 * e.g. 'Mod+Shift+F'. The key part is matched against `KeyboardEvent.key` so the
 * shortcut follows the printed key on non-QWERTY layouts (AZERTY users press the
 * key labelled Z for undo).
 */
export type ShortcutId =
  | 'fetch' | 'pull' | 'push' | 'newBranch' | 'undo'
  | 'terminal' | 'openRepo' | 'search' | 'settings';

interface ShortcutDef {
  id: ShortcutId;
  label: string;
  spec: string;
  /** Whether the shortcut fires while the user is typing in a text field. */
  inInput: boolean;
  /** Needs an open repository to make sense. */
  needsRepo: boolean;
  run: () => void;
}

export const isMac: boolean = (() => {
  if (typeof navigator === 'undefined') return false;
  const p = (navigator as any).userAgentData?.platform ?? navigator.platform ?? navigator.userAgent;
  return /mac/i.test(p);
})();

const MAC_SYMBOLS: Record<string, string> = { Mod: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃' };

export function formatShortcut(spec: string, mac: boolean = isMac): string {
  const parts = spec.split('+');
  if (mac) return parts.map(p => MAC_SYMBOLS[p] ?? p.toUpperCase()).join('');
  return parts.map(p => (p === 'Mod' ? 'Ctrl' : p.length === 1 ? p.toUpperCase() : p)).join('+');
}

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

export function matchShortcut(e: KeyLike, spec: string, mac: boolean = isMac): boolean {
  const parts = spec.split('+');
  const key = parts[parts.length - 1];
  const wantMod = parts.includes('Mod');
  const wantShift = parts.includes('Shift');
  const wantAlt = parts.includes('Alt');
  const mod = mac ? e.metaKey : e.ctrlKey;
  // The "other" modifier must be up so Ctrl+Z on macOS doesn't trigger ⌘Z.
  const otherMod = mac ? e.ctrlKey : e.metaKey;
  if (mod !== wantMod || e.shiftKey !== wantShift || e.altKey !== wantAlt || otherMod) return false;

  const pressed = (e.key ?? '').toLowerCase();
  if (pressed === key.toLowerCase()) return true;
  // Backquote and comma are often dead keys / shifted on non-US layouts: also accept the physical key.
  if (key === '`' && e.code === 'Backquote') return true;
  if (key === ',' && e.code === 'Comma') return true;
  return false;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = ((el as HTMLInputElement).type ?? 'text').toLowerCase();
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(type);
  }
  return false;
}

export const SHORTCUTS: ShortcutDef[] = [
  { id: 'fetch',     label: 'Fetch',           spec: 'Mod+Shift+F', inInput: true,  needsRepo: true,  run: () => { void runFetch(); } },
  { id: 'pull',      label: 'Pull',            spec: 'Mod+Shift+L', inInput: true,  needsRepo: true,  run: () => { void runPull(); } },
  { id: 'push',      label: 'Push',            spec: 'Mod+Shift+U', inInput: true,  needsRepo: true,  run: () => { void runPush(); } },
  { id: 'newBranch', label: 'New branch',      spec: 'Mod+B',       inInput: false, needsRepo: true,  run: () => openModal('new-branch') },
  { id: 'undo',      label: 'Undo',            spec: 'Mod+Z',       inInput: false, needsRepo: true,  run: () => { void runUndo(); } },
  { id: 'terminal',  label: 'Toggle terminal', spec: 'Mod+`',       inInput: true,  needsRepo: false, run: () => setTerminalOpen(v => !v) },
  { id: 'openRepo',  label: 'Open repository', spec: 'Mod+O',       inInput: true,  needsRepo: false, run: () => openModal('repo-picker') },
  { id: 'search',    label: 'Search history',  spec: 'Mod+P',       inInput: true,  needsRepo: true,  run: () => openModal('search') },
  { id: 'settings',  label: 'Settings',        spec: 'Mod+,',       inInput: true,  needsRepo: false, run: () => openModal('settings') },
];

/** Display hint for a shortcut, e.g. "Ctrl+Shift+F" or "⌘⇧F". */
export function shortcutHint(id: ShortcutId): string {
  const def = SHORTCUTS.find(s => s.id === id);
  return def ? formatShortcut(def.spec) : '';
}

/** Rows for a settings "Shortcuts" table, formatted for the current platform. */
export function shortcutRows(): { action: string; kbd: string }[] {
  return SHORTCUTS.map(s => ({ action: s.label, kbd: formatShortcut(s.spec) }));
}

/** Shortcuts that may run over an open modal / confirm (they don't replace or mutate anything). */
const OVER_MODAL: ReadonlySet<ShortcutId> = new Set<ShortcutId>(['terminal']);

/**
 * `overlayOpen`: a modal or confirm dialog is open. Other shortcuts are then ignored so
 * Mod+B / Mod+O... can't replace a modal with unsaved work (rebase plan, manual merge edit)
 * and Mod+Z can't stack an undo confirmation over it.
 */
export function findShortcut(e: KeyLike, inEditable: boolean, hasRepo: boolean, overlayOpen = false): ShortcutDef | null {
  for (const s of SHORTCUTS) {
    if (!matchShortcut(e, s.spec)) continue;
    if (inEditable && !s.inInput) return null;
    if (s.needsRepo && !hasRepo) return null;
    if (overlayOpen && !OVER_MODAL.has(s.id)) return null;
    return s;
  }
  return null;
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
    const overlayOpen = !!activeModal() || isDialogOpen();
    const s = findShortcut(e, isEditableTarget(e.target), !!getActiveRepo(), overlayOpen);
    if (!s) {
      // Still keep WebView2's print / open-file dialogs away while a modal is open.
      if (overlayOpen && findShortcut(e, false, true)) e.preventDefault();
      return;
    }
    // Ctrl+P / Ctrl+O would otherwise open WebView2's print / file dialogs.
    e.preventDefault();
    e.stopPropagation();
    s.run();
  };
  window.addEventListener('keydown', handler);
  unregister = () => {
    window.removeEventListener('keydown', handler);
    unregister = null;
  };
  return unregister;
}
