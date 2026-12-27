// One motion state for CSS (html[data-motion]) and JS: the setting wins; "system" follows the OS live.
import { createSignal } from 'solid-js';

export type MotionSetting = 'system' | 'on' | 'off';
export type MotionState = 'reduce' | 'full';

export function resolveMotion(setting: MotionSetting, osReduce: boolean): MotionState {
  return setting === 'off' || (setting === 'system' && osReduce) ? 'reduce' : 'full';
}

export function motionReduced(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.motion === 'reduce';
}

const [motionState, setMotionState] = createSignal<MotionState>('full');
/** Reactive copy of html[data-motion], for JS that keeps state across changes (the terminal cursor blink). */
export { motionState };

let lastSetting: MotionSetting = 'system';
let media: MediaQueryList | null | undefined;

function osMedia(): MediaQueryList | null {
  if (media !== undefined) return media;
  media = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  // Registered once: under "system" an OS change applies without a restart.
  media?.addEventListener?.('change', () => applyMotion(lastSetting));
  return media;
}

export function applyMotion(setting: MotionSetting): void {
  lastSetting = setting;
  const state = resolveMotion(setting, osMedia()?.matches ?? false);
  if (typeof document !== 'undefined') document.documentElement.dataset.motion = state;
  setMotionState(state);
}

/** Test hook: forget the cached media query so a new matchMedia mock is picked up. */
export function resetMotionForTests(): void {
  media = undefined;
  lastSetting = 'system';
}
