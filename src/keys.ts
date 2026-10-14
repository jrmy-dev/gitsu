/**
 * Key combo specs use `Mod` for the platform command key (⌘ on macOS, Ctrl elsewhere) and
 * `Ctrl` for the physical Control key, e.g. 'Mod+Shift+F' or 'Ctrl+Tab'. The key part is
 * matched against `KeyboardEvent.key` so a combo follows the printed key on non-QWERTY
 * layouts (AZERTY users press the key labelled Z for undo); digits match the physical
 * digit-row key, and a few symbols fall back to their physical key (see `matchShortcutPass`).
 */

export const isMac: boolean = (() => {
  if (typeof navigator === 'undefined') return false;
  const p = (navigator as any).userAgentData?.platform ?? navigator.platform ?? navigator.userAgent;
  return /mac/i.test(p);
})();

const MODIFIERS = ['Mod', 'Ctrl', 'Alt', 'Shift'] as const;
type Modifier = typeof MODIFIERS[number];

export interface ParsedSpec { mods: Set<Modifier>; key: string }

export function parseSpec(spec: string): ParsedSpec {
  const parts = spec.split('+');
  let key = parts.pop() ?? '';
  // 'Mod++' — the key itself is '+'.
  if (key === '' && parts[parts.length - 1] === '') { parts.pop(); key = '+'; }
  const mods = new Set<Modifier>();
  for (const p of parts) if ((MODIFIERS as readonly string[]).includes(p)) mods.add(p as Modifier);
  return { mods, key };
}

const KEY_NAMES: Record<string, [win: string, mac: string]> = {
  ArrowUp: ['↑', '↑'], ArrowDown: ['↓', '↓'], ArrowLeft: ['←', '←'], ArrowRight: ['→', '→'],
  Enter: ['Enter', '↩'], Escape: ['Esc', '⎋'], Backspace: ['Backspace', '⌫'], Delete: ['Del', '⌦'],
  Tab: ['Tab', '⇥'], Space: ['Space', 'Space'], PageUp: ['PgUp', 'PgUp'], PageDown: ['PgDn', 'PgDn'],
};
const MAC_SYMBOLS: Record<Modifier, string> = { Mod: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃' };

/** Display form: "Ctrl+Shift+F" off macOS, "⌘⇧F" on macOS. */
export function formatShortcut(spec: string, mac: boolean = isMac): string {
  const { mods, key } = parseSpec(spec);
  const ordered = MODIFIERS.filter(m => mods.has(m));
  const named = KEY_NAMES[key];
  const k = named ? named[mac ? 1 : 0] : key.length === 1 ? key.toUpperCase() : key;
  // Modifiers in the order the spec lists them (Gitsu's defaults read "⌘⇧F").
  if (mac) return [...[...mods].map(m => MAC_SYMBOLS[m]), k].join('');
  return [...ordered.map(m => (m === 'Mod' ? 'Ctrl' : m)), k].join('+');
}

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

/** Keys whose printed character needs Shift on common layouts: Shift is not required to match. */
const SHIFT_TOLERANT = new Set(['=', '/']);

/** Physical keys also accepted for a spec key, when no binding matched the printed key. */
const CODE_FALLBACKS: Record<string, string[]> = {
  '`': ['Backquote'],
  ',': ['Comma'],
  '/': ['Slash', 'NumpadDivide'],
  '-': ['Minus', 'NumpadSubtract'],
  '=': ['Equal', 'NumpadAdd'],
};

/**
 * 'key': the printed key (digits by physical key); 'code': physical-key fallbacks, tried only
 * once no binding matched in the 'key' pass, so a layout's printed key always wins.
 */
export type MatchPass = 'key' | 'code';

function modifiersMatch(e: KeyLike, spec: ParsedSpec, mac: boolean): boolean {
  const { mods, key } = spec;
  const wantCtrl = mac ? mods.has('Ctrl') : mods.has('Mod') || mods.has('Ctrl');
  // The "other" modifier must be up so Ctrl+Z on macOS doesn't trigger ⌘Z.
  const wantMeta = mac && mods.has('Mod');
  const wantShift = mods.has('Shift');
  if (e.ctrlKey !== wantCtrl || e.metaKey !== wantMeta || e.altKey !== mods.has('Alt')) return false;
  return e.shiftKey === wantShift || (SHIFT_TOLERANT.has(key.toLowerCase()) && !wantShift);
}

export function matchShortcutPass(e: KeyLike, spec: string, pass: MatchPass, mac: boolean = isMac): boolean {
  const parsed = parseSpec(spec);
  if (!modifiersMatch(e, parsed, mac)) return false;
  const { key } = parsed;
  const code = e.code ?? '';

  if (/^[0-9]$/.test(key)) {
    // Digits go by physical key: AZERTY prints & é " ' ( - è _ ç à on the digit row.
    if (pass === 'code') return false;
    return code ? code === `Digit${key}` || code === `Numpad${key}` : e.key === key;
  }

  if (pass === 'key') {
    // An unshifted digit-row key belongs to the digit bindings (Ctrl+6 is "tab 6" even
    // where that key prints '-').
    if (/^Digit[0-9]$/.test(code) && !e.shiftKey) return false;
    const k = key.toLowerCase();
    const pressed = (e.key ?? '').toLowerCase();
    if (pressed === k) return true;
    if (k === ' ' || k === 'space') return pressed === ' ';
    // Ctrl++ on the numpad or on layouts where '+' is its own key.
    return k === '=' && pressed === '+';
  }

  if (CODE_FALLBACKS[key]?.includes(code)) return true;
  // Option / AltGr changes the printed character (⌘⌥F gives 'ƒ'): use the physical letter.
  return e.altKey && /^[a-z]$/i.test(key) && code === `Key${key.toUpperCase()}`;
}

export function matchShortcut(e: KeyLike, spec: string, mac: boolean = isMac): boolean {
  return matchShortcutPass(e, spec, 'key', mac) || matchShortcutPass(e, spec, 'code', mac);
}

/** Canonical form for comparing specs: modifier order fixed, Ctrl ≡ Mod off macOS, key case-folded. */
export function normalizeSpec(spec: string, mac: boolean = isMac): string {
  const { mods, key } = parseSpec(spec);
  const set = new Set<Modifier>(mods);
  if (!mac && set.delete('Ctrl')) set.add('Mod');
  const k = key === ' ' ? 'space' : key.toLowerCase();
  return [...MODIFIERS.filter(m => set.has(m)), k].join('+');
}

export function isFunctionKey(key: string): boolean {
  return /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
}

/** True when the combo includes Mod, Ctrl or Alt (Shift alone still types text). */
export function hasCommandModifier(spec: string): boolean {
  const { mods } = parseSpec(spec);
  return mods.has('Mod') || mods.has('Ctrl') || mods.has('Alt');
}

const IGNORED_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph', 'CapsLock', 'Fn', 'Process', 'Unidentified', 'Dead']);

/** Spec for a pressed combo (key recording), or null for a lone modifier. */
export function specFromEvent(e: KeyLike, mac: boolean = isMac): string | null {
  if (IGNORED_KEYS.has(e.key)) return null;
  const parts: string[] = [];
  if (mac ? e.metaKey : e.ctrlKey) parts.push('Mod');
  if (mac && e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  const key = e.key === ' ' ? 'Space' : e.key === '+' ? '=' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  parts.push(key);
  return parts.join('+');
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
