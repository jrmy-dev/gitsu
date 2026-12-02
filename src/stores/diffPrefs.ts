import { createSignal } from 'solid-js';
import { appSettings } from './appStore';

// Diff display choices, persisted per user (localStorage): hunks or whole file, whitespace
// ignored or not, word wrap. Wrap follows Settings › Editor until toggled in a diff.

export type DiffLayout = 'hunks' | 'full';

export interface DiffPrefs {
  layout: DiffLayout;
  ignoreWhitespace: boolean;
  /** null: follow the "word wrap" editor setting. */
  wrap: boolean | null;
  /** Highlight the changed words inside paired removed / added lines. */
  wordDiff: boolean;
}

const KEY = 'gitsu_diff_prefs';
const DEFAULTS: DiffPrefs = { layout: 'hunks', ignoreWhitespace: false, wrap: null, wordDiff: true };

export function parseDiffPrefs(raw: unknown): DiffPrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULTS };
  const r = raw as Record<string, unknown>;
  return {
    layout: r.layout === 'full' ? 'full' : 'hunks',
    ignoreWhitespace: r.ignoreWhitespace === true,
    wrap: typeof r.wrap === 'boolean' ? r.wrap : null,
    wordDiff: r.wordDiff !== false,
  };
}

function load(): DiffPrefs {
  try { return parseDiffPrefs(JSON.parse(localStorage.getItem(KEY) ?? 'null')); } catch { return { ...DEFAULTS }; }
}

const [prefs, setPrefs] = createSignal<DiffPrefs>(load());
export const diffPrefs = prefs;

export function setDiffPrefs(patch: Partial<DiffPrefs>): void {
  const next = { ...prefs(), ...patch };
  setPrefs(next);
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch {}
}

export function diffWrap(): boolean {
  return prefs().wrap ?? appSettings().editor_word_wrap;
}

/** Backend `view` argument for diff commands; undefined for the default (stageable) view. */
export interface DiffViewArg { ignoreWhitespace: boolean; fullFile: boolean }

export function diffViewArg(p: DiffPrefs = prefs()): DiffViewArg | undefined {
  if (!p.ignoreWhitespace && p.layout === 'hunks') return undefined;
  return { ignoreWhitespace: p.ignoreWhitespace, fullFile: p.layout === 'full' };
}

export function diffViewKey(p: DiffPrefs = prefs()): string {
  return `${p.layout}:${p.ignoreWhitespace ? 'w' : ''}`;
}

// ── Next / previous change (palette and shortcuts reach the visible diff) ────

type Navigator = (dir: 1 | -1) => boolean;
const navigators: Navigator[] = [];

/** A visible diff registers its navigation; the most recent one wins. Returns the disposer. */
export function registerChangeNavigator(fn: Navigator): () => void {
  navigators.push(fn);
  return () => {
    const i = navigators.lastIndexOf(fn);
    if (i >= 0) navigators.splice(i, 1);
  };
}

export function hasChangeNavigator(): boolean {
  return navigators.length > 0;
}

export function navigateChange(dir: 1 | -1): boolean {
  const nav = navigators[navigators.length - 1];
  return nav ? nav(dir) : false;
}
