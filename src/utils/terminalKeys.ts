import { matchShortcut } from '../keys';

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'> & { type?: string };

/**
 * Whether xterm must leave the key to the app: it matches one of `specs` (app shortcuts that
 * xterm would otherwise use itself, such as Shift+PageUp/PageDown scrolling). Returning false
 * from xterm's custom key handler lets the event bubble to the global shortcut handler.
 */
export function bypassesTerminal(ev: KeyLike, specs: readonly string[]): boolean {
  return specs.some(spec => matchShortcut(ev, spec));
}
