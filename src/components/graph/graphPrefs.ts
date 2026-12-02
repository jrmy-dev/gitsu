// Per-repository graph view state: hidden and soloed refs, hidden stashes and the branch
// pinned to the left. Kept in localStorage keyed by the repository folder (like the sidebar
// sections): it is view state only, survives closing and reopening the tab, and needs no
// backend schema. Ref names are full ("refs/heads/x"); entries ending in '/' hide a whole
// namespace ("refs/remotes/origin/", "refs/tags/"); "HEAD" hides a detached HEAD.
import { createSignal } from 'solid-js';
import { pathKey } from '../../utils/shellUtils';
import type { RefLabel } from '../../types';
import type { RefGroup } from './graphModel';

export interface GraphRefPrefs {
  hidden:      string[];
  solo:        string[];
  hideStashes: boolean;
  /** Full ref name whose first-parent chain takes lane 0. */
  pinned:      string | null;
  /** Smart branch visibility: only the current branch, its upstream and its target branches. */
  smart:       boolean;
}

export const DEFAULT_PREFS: GraphRefPrefs = { hidden: [], solo: [], hideStashes: false, pinned: null, smart: false };
export const ALL_TAGS = 'refs/tags/';

const KEY = 'gitsu_graph_refs';

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0))] : [];

export function parsePrefs(raw: unknown): GraphRefPrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PREFS };
  const o = raw as Record<string, unknown>;
  return {
    hidden: strings(o.hidden),
    solo: strings(o.solo),
    hideStashes: o.hideStashes === true,
    pinned: typeof o.pinned === 'string' && o.pinned ? o.pinned : null,
    smart: o.smart === true,
  };
}

function load(): Record<string, GraphRefPrefs> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, GraphRefPrefs> = {};
    for (const [k, v] of Object.entries(raw)) out[k] = parsePrefs(v);
    return out;
  } catch { return {}; }
}

const [allPrefs, setAllPrefs] = createSignal<Record<string, GraphRefPrefs>>(load());

export function graphPrefsFor(repoPath: string | null | undefined): GraphRefPrefs {
  if (!repoPath) return DEFAULT_PREFS;
  return allPrefs()[pathKey(repoPath)] ?? DEFAULT_PREFS;
}

export function updateGraphPrefs(repoPath: string, fn: (p: GraphRefPrefs) => GraphRefPrefs): void {
  const key = pathKey(repoPath);
  const next = { ...allPrefs() };
  const value = fn(next[key] ?? DEFAULT_PREFS);
  if (isDefaultPrefs(value)) delete next[key]; else next[key] = value;
  setAllPrefs(next);
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch {}
}

export function isDefaultPrefs(p: GraphRefPrefs): boolean {
  return !p.hidden.length && !p.solo.length && !p.hideStashes && !p.pinned && !p.smart;
}

// ── Pure helpers ────────────────────────────────────────────────────────────

/** Full ref name of a label from the backend ("main" → "refs/heads/main"). */
export function refFullName(r: Pick<RefLabel, 'name' | 'kind'>): string {
  if (r.kind === 'branch') return `refs/heads/${r.name}`;
  if (r.kind === 'remote') return `refs/remotes/${r.name}`;
  return `refs/tags/${r.name}`;
}

/** Short display name of a full ref or namespace entry. */
export function refDisplayName(full: string): string {
  if (full === ALL_TAGS) return 'All tags';
  if (full === 'HEAD') return 'Detached HEAD';
  const remote = /^refs\/remotes\/([^/]+)\/$/.exec(full);
  if (remote) return `Remote ${remote[1]} (all branches)`;
  return full.replace(/^refs\/(heads|remotes|tags)\//, '');
}

export function isHiddenBy(hidden: readonly string[], full: string): boolean {
  return hidden.some(h => h === full || (h.endsWith('/') && full.startsWith(h)));
}

/** The entry hiding `full` (itself, its remote or all tags), if any. */
export function hiddenEntryFor(hidden: readonly string[], full: string): string | null {
  return hidden.find(h => h === full || (h.endsWith('/') && full.startsWith(h))) ?? null;
}

export function withHidden(p: GraphRefPrefs, full: string, hide: boolean): GraphRefPrefs {
  if (hide) {
    if (p.hidden.includes(full)) return p;
    // Hiding a soloed or pinned ref ends its solo / pin.
    return {
      ...p,
      hidden: [...p.hidden, full],
      solo: p.solo.filter(s => s !== full && !(full.endsWith('/') && s.startsWith(full))),
      pinned: p.pinned && isHiddenBy([full], p.pinned) ? null : p.pinned,
    };
  }
  // A prefix cannot exclude one ref: showing a ref of a hidden remote (or a tag while all
  // tags are hidden) shows the whole namespace again.
  return { ...p, hidden: p.hidden.filter(h => h !== full && !(h.endsWith('/') && full.startsWith(h))) };
}

export function withSolo(p: GraphRefPrefs, full: string, solo: boolean): GraphRefPrefs {
  const rest = p.solo.filter(s => s !== full);
  if (!solo) return { ...p, solo: rest };
  return { ...withHidden(p, full, false), solo: [...rest, full] };
}

export function showAllRefs(p: GraphRefPrefs): GraphRefPrefs {
  return { ...p, hidden: [], solo: [], hideStashes: false, smart: false };
}

/**
 * The prefs the graph is actually filtered with: with smart visibility on, the refs it keeps
 * are soloed (next to any the user soloed). `smartRefs` is null while unknown or on a
 * detached HEAD, where nothing can be computed and every branch stays shown.
 */
export function effectivePrefs(p: GraphRefPrefs, smartRefs: readonly string[] | null): GraphRefPrefs {
  if (!p.smart || !smartRefs || !smartRefs.length) return p;
  return { ...p, solo: [...new Set([...p.solo, ...smartRefs])] };
}

/** Why smart visibility shows every branch although it is on, or null when it is applied. */
export function smartInactiveReason(p: GraphRefPrefs, smartRefs: readonly string[] | null, loaded: boolean, failed = false): string | null {
  if (!p.smart) return null;
  if (!loaded) return 'Computing the branches to show…';
  if (failed) return 'Could not work out the branches to show: all branches are shown.';
  if (!smartRefs || !smartRefs.length) return 'No branch is checked out (detached HEAD): all branches are shown.';
  return null;
}

/** Full names of the refs a pill stands for (a local branch with its remote counterparts). */
export function groupRefNames(g: RefGroup): string[] {
  if (g.kind === 'branch') return [...(g.local ? [`refs/heads/${g.local}`] : []), ...g.remotes.map(r => `refs/remotes/${r}`)];
  if (g.kind === 'remote') return g.remotes.map(r => `refs/remotes/${r}`);
  if (g.kind === 'tag') return [`refs/tags/${g.label}`];
  return [];
}

/** The ref a pill pins to the left: its local branch, else its remote branch. */
export function groupPinTarget(g: RefGroup): string | null {
  if (g.kind === 'branch' && g.local) return `refs/heads/${g.local}`;
  if (g.kind === 'remote' && g.remotes[0]) return `refs/remotes/${g.remotes[0]}`;
  return null;
}

/** Sha of the loaded commit carrying the label of `full`, or null. */
export function refTipSha(rows: readonly { sha: string; commit: { refs?: RefLabel[] } }[], full: string): string | null {
  for (const r of rows) if (r.commit.refs?.some(l => refFullName(l) === full)) return r.sha;
  return null;
}

/** Arguments of cmd_graph_commits / cmd_graph_search; null when nothing is filtered. */
export function graphFilterOf(p: GraphRefPrefs): { hidden: string[]; solo: string[] } | null {
  if (!p.hidden.length && !p.solo.length) return null;
  return { hidden: [...p.hidden], solo: [...p.solo] };
}

/** Stable key of the filter, to reload the graph when it changes. */
export function filterKey(p: GraphRefPrefs): string {
  return JSON.stringify([[...p.hidden].sort(), [...p.solo].sort()]);
}

/** Full names of the refs that exist, from cmd_list_branches / cmd_list_tags. */
export function existingRefNames(branches: readonly { name: string; is_local: boolean }[], tags: readonly { name: string }[]): Set<string> {
  const out = new Set<string>();
  for (const b of branches) out.add(b.is_local ? `refs/heads/${b.name}` : `refs/remotes/${b.name}`);
  for (const t of tags) out.add(`refs/tags/${t.name}`);
  return out;
}

/**
 * Drops hidden, soloed and pinned entries naming refs that no longer exist (deleted or
 * renamed): a solo on a deleted branch would shrink the graph to HEAD, and a branch created
 * again under that name would start hidden. Namespace entries and "HEAD" are kept. Returns
 * `prefs` itself when nothing changed, and the soloed refs that vanished.
 */
export function pruneMissingRefs(prefs: GraphRefPrefs, existing: ReadonlySet<string>): { prefs: GraphRefPrefs; vanishedSolo: string[] } {
  const keep = (full: string) => full === 'HEAD' || full.endsWith('/') || existing.has(full);
  const hidden = prefs.hidden.filter(keep);
  const solo = prefs.solo.filter(keep);
  const pinned = prefs.pinned && keep(prefs.pinned) ? prefs.pinned : null;
  const vanishedSolo = prefs.solo.filter(s => !keep(s));
  if (hidden.length === prefs.hidden.length && solo.length === prefs.solo.length && pinned === prefs.pinned) {
    return { prefs, vanishedSolo };
  }
  return { prefs: { ...prefs, hidden, solo, pinned }, vanishedSolo };
}

/** Number of entries shown in the "hidden refs" menu (solo counts as one filter). */
export function hiddenCount(p: GraphRefPrefs): number {
  return p.hidden.length + (p.hideStashes ? 1 : 0) + (p.solo.length ? 1 : 0);
}
