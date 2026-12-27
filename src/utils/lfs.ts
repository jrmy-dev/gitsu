import type { FileDiff } from './diffParser';
import type { LfsChange } from '../types';

const POINTER_HEADER = 'version https://git-lfs.github.com/spec/';

/**
 * Pointer details from the text diff of a Git LFS pointer file (commit diffs show the
 * pointers themselves), or null when the diff is not one.
 */
export function lfsChangeFromDiff(file: FileDiff | null): LfsChange | null {
  if (!file || file.binary) return null;
  const lines = file.hunks.flatMap(h => h.lines);
  if (!lines.some(l => l.content.startsWith(POINTER_HEADER))) return null;
  const change: LfsChange = { old_oid: null, old_size: null, new_oid: null, new_size: null };
  for (const l of lines) {
    const oid = /^oid sha256:([0-9a-f]+)/.exec(l.content)?.[1] ?? null;
    const sizeText = /^size (\d+)/.exec(l.content)?.[1];
    const size = sizeText === undefined ? null : Number(sizeText);
    if (oid === null && size === null) continue;
    if (l.kind !== 'add') {
      if (oid !== null) change.old_oid = oid;
      if (size !== null) change.old_size = size;
    }
    if (l.kind !== 'del') {
      if (oid !== null) change.new_oid = oid;
      if (size !== null) change.new_size = size;
    }
  }
  return change;
}

/** "1.5 MB"; '—' for an unknown size. */
export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

export interface LfsTrackTarget {
  label:   string;
  pattern: string;
  /** `pattern` is a file name to escape (`git lfs track --filename`). */
  literal: boolean;
}

/** `text` matched literally in a .gitattributes pattern (wildcards and brackets escaped). */
export function escapeGlob(text: string): string {
  return text.replace(/[\\*?[\]]/g, c => `\\${c}`);
}

/** "Track with LFS" choices for a working-tree file: itself, its extension, its folder. */
export function lfsTrackTargets(path: string): LfsTrackTarget[] {
  const slash = path.lastIndexOf('/');
  const name = path.slice(slash + 1);
  const dir = slash >= 0 ? path.slice(0, slash) : '';
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1) : '';
  const targets: LfsTrackTarget[] = [{ label: `This file (${name})`, pattern: path, literal: true }];
  if (ext) targets.push({ label: `All *.${ext} files`, pattern: `*.${escapeGlob(ext)}`, literal: false });
  if (dir) targets.push({ label: `Folder ${dir}/`, pattern: `${escapeGlob(dir)}/**`, literal: false });
  return targets;
}

export type LfsActionName = 'pull' | 'push' | 'fetch' | 'prune' | 'checkout';

/** `git lfs` actions run on the whole repository (`cmd_lfs_run`), shared by the sidebar and the palette. */
export const LFS_ACTIONS: { action: LfsActionName; label: string; busy: string; done: string; hint: string }[] = [
  { action: 'pull',     label: 'Pull',     busy: 'Pulling…',  done: 'LFS objects pulled',      hint: 'Download and check out the LFS objects of the current branch' },
  { action: 'push',     label: 'Push',     busy: 'Pushing…',  done: 'LFS objects pushed',      hint: 'Upload the LFS objects of the current branch' },
  { action: 'fetch',    label: 'Fetch',    busy: 'Fetching…', done: 'LFS objects fetched',     hint: 'Download LFS objects without checking them out' },
  { action: 'prune',    label: 'Prune',    busy: 'Pruning…',  done: 'Old LFS objects pruned',  hint: 'Delete local LFS objects that are no longer needed' },
  { action: 'checkout', label: 'Check out', busy: 'Checking out…', done: 'LFS files checked out',   hint: 'Replace pointer files with downloaded LFS content' },
];
