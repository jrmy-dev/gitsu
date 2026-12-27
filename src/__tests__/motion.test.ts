import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { applyMotion, motionReduced, motionState, resetMotionForTests, resolveMotion } from '../utils/motion';
import { settingsFromBackend } from '../stores/appStore';

/** A controllable prefers-reduced-motion query: `set` flips it and fires the change listeners. */
function mockOsMotion(reduce: boolean) {
  const listeners: (() => void)[] = [];
  const mql = {
    matches: reduce,
    addEventListener: (_: string, fn: () => void) => { listeners.push(fn); },
    removeEventListener: () => {},
  };
  vi.stubGlobal('matchMedia', vi.fn(() => mql));
  resetMotionForTests();
  return { set(v: boolean) { mql.matches = v; for (const fn of listeners) fn(); } };
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetMotionForTests();
  delete document.documentElement.dataset.motion;
});

describe('resolveMotion', () => {
  it('lets the setting win and System follow the OS', () => {
    expect(resolveMotion('system', false)).toBe('full');
    expect(resolveMotion('system', true)).toBe('reduce');
    expect(resolveMotion('on', false)).toBe('full');
    expect(resolveMotion('on', true)).toBe('full');
    expect(resolveMotion('off', false)).toBe('reduce');
    expect(resolveMotion('off', true)).toBe('reduce');
  });
});

describe('applyMotion', () => {
  it('sets html[data-motion], the signal and motionReduced()', () => {
    mockOsMotion(false);
    applyMotion('off');
    expect(document.documentElement.dataset.motion).toBe('reduce');
    expect(motionState()).toBe('reduce');
    expect(motionReduced()).toBe(true);
    applyMotion('system');
    expect(document.documentElement.dataset.motion).toBe('full');
    expect(motionReduced()).toBe(false);
  });

  it('follows a live OS change under System only', () => {
    const os = mockOsMotion(false);
    applyMotion('system');
    os.set(true);
    expect(document.documentElement.dataset.motion).toBe('reduce');
    os.set(false);
    expect(document.documentElement.dataset.motion).toBe('full');

    applyMotion('on');
    os.set(true);
    expect(document.documentElement.dataset.motion).toBe('full');

    applyMotion('off');
    os.set(false);
    expect(document.documentElement.dataset.motion).toBe('reduce');
  });

  it('works without matchMedia', () => {
    vi.stubGlobal('matchMedia', undefined);
    resetMotionForTests();
    applyMotion('system');
    expect(document.documentElement.dataset.motion).toBe('full');
  });
});

describe('Motion setting migration', () => {
  it('maps the former reduce_motion checkbox', () => {
    expect(settingsFromBackend({ reduce_motion: true }, null).motion).toBe('off');
    expect(settingsFromBackend({ reduce_motion: false }, null).motion).toBe('system');
    expect(settingsFromBackend({}, null).motion).toBe('system');
    // A saved Motion value wins over the legacy flag.
    expect(settingsFromBackend({ motion: 'on', reduce_motion: true }, null).motion).toBe('on');
  });
});
