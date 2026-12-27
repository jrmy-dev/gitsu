// Activity log: operations, Git commands and hook runs recorded by the backend (bounded
// there), mirrored here from cmd_get_activity_log and the `activity` event. Pure helpers for
// filtering and copying are exported for the panel and the tests.
import { createSignal } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { pathKey } from '../utils/shellUtils';

export type ActivityKind = 'operation' | 'git' | 'hook';

/** Mirrors Rust `ActivityEntry`. */
export interface ActivityEntry {
  id: number;
  repo_path: string;
  repo_key: string;
  kind: ActivityKind;
  name: string;
  command: string;
  started: number;
  duration_ms: number;
  success: boolean;
  exit_code: number | null;
  output: string;
}

export interface ActivityFilter {
  /** Only this repository (a folder path), or every repository when null. */
  repoPath: string | null;
  kinds: readonly ActivityKind[];
  text: string;
  failedOnly: boolean;
}

/** Most entries kept in the UI (the backend keeps as many). */
export const MAX_ENTRIES = 500;

export function filterActivity(entries: readonly ActivityEntry[], f: ActivityFilter): ActivityEntry[] {
  const repo = f.repoPath ? pathKey(f.repoPath) : null;
  const text = f.text.trim().toLowerCase();
  return entries.filter(e =>
    (!repo || pathKey(e.repo_path) === repo)
    && f.kinds.includes(e.kind)
    && (!f.failedOnly || !e.success)
    && (!text || `${e.name} ${e.command} ${e.output}`.toLowerCase().includes(text)));
}

/** Adds a new entry on top (newest first), bounded; an entry already listed is not repeated. */
export function addEntry(list: readonly ActivityEntry[], entry: ActivityEntry, max = MAX_ENTRIES): ActivityEntry[] {
  return [entry, ...list.filter(e => e.id !== entry.id)].slice(0, max);
}

// Backend ops whose name describes the plumbing (a repository given by path) rather than the action.
const OP_LABELS: Record<string, string> = {
  fetch_path: 'Fetch',
  pull_path: 'Pull',
  pull_ff_path: 'Pull (fast-forward only)',
};

/** "stage_file" → "Stage file"; Git commands and hooks keep their name. */
export function activityTitle(e: Pick<ActivityEntry, 'kind' | 'name'>): string {
  if (e.kind === 'git') return `git ${e.name}`;
  if (e.kind === 'hook') return `${e.name} hook`;
  if (OP_LABELS[e.name]) return OP_LABELS[e.name];
  const s = e.name.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

/** Plain-text form of an entry for the clipboard. */
export function entryText(e: ActivityEntry): string {
  const lines = [
    `${new Date(e.started).toISOString()}  ${activityTitle(e)}  ${e.success ? 'ok' : 'failed'}${e.exit_code !== null ? ` (exit ${e.exit_code})` : ''}  ${formatDuration(e.duration_ms)}`,
  ];
  if (e.repo_path) lines.push(`repository: ${e.repo_path}`);
  if (e.command) lines.push(`$ ${e.command}`);
  if (e.output) lines.push(e.output);
  return lines.join('\n');
}

// ── Shared state ───────────────────────────────────────────────────────────

const [activityOpen, setActivityOpen] = createSignal(false);
const [activity, setActivity] = createSignal<ActivityEntry[]>([]);
export { activityOpen, setActivityOpen, activity };

let started = false;

/** Loads the backend log once and follows new entries. */
export async function startActivityFeed(): Promise<() => void> {
  if (started) return () => {};
  started = true;
  let unlisten: () => void = () => {};
  try {
    unlisten = await listen<ActivityEntry>('activity', (ev) => setActivity(list => addEntry(list, ev.payload)));
    const all = await invoke<ActivityEntry[]>('cmd_get_activity_log');
    setActivity(list => {
      let merged = [...all];
      for (const e of list) if (!merged.some(x => x.id === e.id)) merged.push(e);
      merged = merged.sort((a, b) => b.id - a.id).slice(0, MAX_ENTRIES);
      return merged;
    });
  } catch {
    // Not running inside Tauri: no activity.
  }
  return () => { unlisten(); started = false; };
}

export async function clearActivity(): Promise<void> {
  await invoke('cmd_clear_activity_log');
  setActivity([]);
}
