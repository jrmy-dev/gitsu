import { describe, expect, it } from 'vitest';
import { terminalAllows } from '../shortcuts';
import { parseSpec } from '../keys';

const allowed = (spec: string, mac = false) => {
  const { mods, key } = parseSpec(spec);
  return terminalAllows(mods, key, mac);
};

describe('terminal tab shortcuts reach the app from the terminal', () => {
  it('lets the terminal tab combos through', () => {
    for (const spec of ['Mod+Shift+N', 'Mod+Shift+W', 'Mod+Shift+PageDown', 'Mod+Shift+PageUp', 'Mod+Shift+1', 'Mod+Shift+9']) {
      expect(allowed(spec), spec).toBe(true);
    }
  });

  it('still keeps readline combos for the shell', () => {
    expect(allowed('Mod+W')).toBe(false);
    expect(allowed('Mod+Shift+ArrowLeft')).toBe(false);
  });
});

describe('xterm key bypass', () => {
  const ev = (o: Partial<KeyboardEvent>) => ({ key: '', code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });
  it('hands tab navigation to the app, keeps plain scrolling for xterm', async () => {
    const { bypassesTerminal } = await import('../utils/terminalKeys');
    const specs = ['Mod+Shift+PageDown', 'Mod+Shift+PageUp'];
    expect(bypassesTerminal(ev({ key: 'PageDown', code: 'PageDown', ctrlKey: true, shiftKey: true }), specs)).toBe(true);
    expect(bypassesTerminal(ev({ key: 'PageUp', code: 'PageUp', ctrlKey: true, shiftKey: true }), specs)).toBe(true);
    expect(bypassesTerminal(ev({ key: 'PageUp', code: 'PageUp', shiftKey: true }), specs)).toBe(false);
    expect(bypassesTerminal(ev({ key: 'PageDown', code: 'PageDown', ctrlKey: true }), specs)).toBe(false);
    expect(bypassesTerminal(ev({ key: 'PageDown', code: 'PageDown', ctrlKey: true, shiftKey: true }), [])).toBe(false);
  });
});
