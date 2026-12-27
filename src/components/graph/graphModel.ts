// Pure data shaping for the commit graph: row assembly (WIP + stashes),
// scope filtering, ref grouping and search matching. Kept free of Solid and
// Tauri so it can be unit-tested.
import type { CommitInfo, RefLabel, StashInfo } from '../../types';
import type { DragRef } from '../../utils/dropPlan';
import type { WorkdirStatus } from '../../utils/fileStatus';

export type RowKind = 'commit' | 'wip' | 'stash' | 'worktree';

/** Uncommitted changes of another worktree of the repository (`cmd_worktree_wips`). */
export interface WorktreeWip {
  path:       string;
  /** Short branch name; empty when detached. */
  branch:     string;
  head_sha:   string;
  staged:     number;
  unstaged:   number;
  untracked:  number;
  conflicted: number;
}

export interface GraphRow {
  sha:        string;
  parents:    string[];
  kind:       RowKind;
  commit:     CommitInfo;
  stashIndex?: number;
  worktree?:  WorktreeWip;
}

export const WIP_SHA = 'WIP';
/** Row ids of other worktrees' WIP rows: `WT:<path>`. */
export const WORKTREE_WIP_PREFIX = 'WT:';

export const isWorktreeWipSha = (sha: string | null | undefined): boolean => !!sha && sha.startsWith(WORKTREE_WIP_PREFIX);

export function worktreeLabel(w: WorktreeWip): string {
  const folder = w.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || w.path;
  return w.branch ? `${folder} (${w.branch})` : `${folder} (detached)`;
}

/** The one wording of working-tree counts (WIP row, WIP details, status bar); '' when nothing changed. */
export function changeSummary(c: { staged?: number; unstaged?: number; untracked?: number; conflicted?: number }): string {
  const parts: string[] = [];
  if (c.staged) parts.push(`${c.staged} staged`);
  if (c.unstaged) parts.push(`${c.unstaged} modified`);
  if (c.untracked) parts.push(`${c.untracked} untracked`);
  if (c.conflicted) parts.push(`${c.conflicted} conflicted`);
  return parts.join(' · ');
}

/** Positions in `text` covered by a search term (case-insensitive substrings, terms lowercased): a match row marks them. */
export function termHits(text: string, terms: string[]): number[] {
  const lower = text.toLowerCase();
  const hits = new Set<number>();
  for (const t of terms) {
    if (!t) continue;
    for (let i = lower.indexOf(t); i >= 0; i = lower.indexOf(t, i + t.length)) {
      for (let k = i; k < i + t.length; k++) hits.add(k);
    }
  }
  return [...hits].sort((a, b) => a - b);
}

/** Counts of a working-tree snapshot: conflicted files are listed apart, untracked files ride in `unstaged`. */
export function snapshotSummary(w: { staged: unknown[]; unstaged: { status: WorkdirStatus }[]; conflicted: unknown[] }): string {
  const untracked = w.unstaged.filter(e => e.status === 'Untracked').length;
  return changeSummary({ staged: w.staged.length, unstaged: w.unstaged.length - untracked, untracked, conflicted: w.conflicted.length });
}

export function worktreeSummary(w: WorktreeWip): string {
  return changeSummary(w) || 'No changes';
}

const stashLabel = (index: number) => `stash@{${index}}`;

/**
 * Turns the backend commit list (which may start with a WIP pseudo-commit)
 * plus the stash list into display rows. Each stash is placed right above its
 * parent commit so its lane is one row long; so is the WIP row
 * of every other worktree, above its HEAD commit. A row whose parent is not loaded goes to
 * the top; once the whole history is loaded (`complete`) such a parent is outside the
 * visible walk (hidden or soloed refs), so the link is dropped instead of leaving a lane open
 * down to the last row.
 */
export function buildGraphRows(
  commits: CommitInfo[], stashes: StashInfo[], worktrees: readonly WorktreeWip[] = [], complete = false,
): GraphRow[] {
  const loaded = new Set(commits.map(c => c.sha));
  const unlinked = (row: GraphRow): GraphRow => (complete ? { ...row, parents: [] } : row);
  const byParent = new Map<string, GraphRow[]>();
  const detached: GraphRow[] = [];

  for (const w of worktrees) {
    const sha = `${WORKTREE_WIP_PREFIX}${w.path}`;
    const parents = w.head_sha ? [w.head_sha] : [];
    const label = worktreeLabel(w);
    const row: GraphRow = {
      sha, parents, kind: 'worktree', worktree: w,
      commit: {
        sha, parents, author: '', author_email: '', date: 0,
        message: `WIP in ${label}`, message_short: `WIP in ${label}`, refs: [],
      },
    };
    if (w.head_sha && loaded.has(w.head_sha)) {
      const list = byParent.get(w.head_sha);
      if (list) list.push(row); else byParent.set(w.head_sha, [row]);
    } else {
      detached.push(unlinked(row));
    }
  }

  for (const s of stashes) {
    const row: GraphRow = {
      sha:        s.sha,
      parents:    s.parent_sha ? [s.parent_sha] : [],
      kind:       'stash',
      stashIndex: s.index,
      commit: {
        sha:           s.sha,
        parents:       s.parent_sha ? [s.parent_sha] : [],
        author:        '',
        author_email:  '',
        date:          0,
        message:       s.message,
        message_short: s.message.replace(/^(WIP on|On) [^:]+: /, ''),
        refs:          [{ name: stashLabel(s.index), kind: 'tag', is_head: false }],
      },
    };
    if (s.parent_sha && loaded.has(s.parent_sha)) {
      const list = byParent.get(s.parent_sha);
      if (list) list.push(row); else byParent.set(s.parent_sha, [row]);
    } else {
      detached.push(unlinked(row));
    }
  }

  const rows: GraphRow[] = [];
  let i = 0;
  if (commits[0]?.sha === WIP_SHA) {
    const c = commits[0];
    rows.push({ sha: WIP_SHA, parents: c.parents.filter(Boolean), kind: 'wip', commit: c });
    i = 1;
  }
  rows.push(...detached);
  for (; i < commits.length; i++) {
    const c = commits[i];
    const attached = byParent.get(c.sha);
    if (attached) rows.push(...attached);
    rows.push({ sha: c.sha, parents: c.parents ?? [], kind: 'commit', commit: c });
  }
  return rows;
}

/** HEAD sha: the checked-out branch tip, else the WIP parent, else a fallback (reflog). */
export function findHeadSha(commits: CommitInfo[], fallback?: string | null): string | null {
  for (const c of commits) {
    if (c.sha !== WIP_SHA && c.refs?.some(r => r.is_head)) return c.sha;
  }
  const wip = commits[0]?.sha === WIP_SHA ? commits[0] : undefined;
  if (wip?.parents[0]) return wip.parents[0];
  return fallback ?? null;
}

export type Scope = 'all' | 'local' | 'current';

/**
 * All: everything. Local: drops commits only reachable from remote refs.
 * Current: only commits reachable from HEAD. Reachability is computed from
 * the loaded parents, so the result is ancestor-closed within the window.
 */
export function filterByScope(rows: GraphRow[], scope: Scope, headSha: string | null): GraphRow[] {
  if (scope === 'all') return rows;

  const parentsOf = new Map<string, string[]>();
  for (const r of rows) if (r.kind === 'commit') parentsOf.set(r.sha, r.parents);

  const tips: string[] = [];
  if (headSha) tips.push(headSha);
  if (scope === 'local') {
    for (const r of rows) {
      if (r.kind === 'commit' && r.commit.refs?.some(ref => ref.kind !== 'remote')) tips.push(r.sha);
    }
  }

  const reachable = new Set<string>();
  const stack = tips.filter(t => parentsOf.has(t));
  while (stack.length) {
    const sha = stack.pop()!;
    if (reachable.has(sha)) continue;
    reachable.add(sha);
    for (const p of parentsOf.get(sha) ?? []) if (parentsOf.has(p) && !reachable.has(p)) stack.push(p);
  }

  return rows.filter(r =>
    r.kind === 'commit'
      ? reachable.has(r.sha)
      : r.parents.length === 0 || reachable.has(r.parents[0]) || !parentsOf.has(r.parents[0]),
  );
}

// ── Ref grouping ─────────────────────────────────────────────────────────────

export type RefGroupKind = 'branch' | 'remote' | 'tag' | 'stash';

export interface RefGroup {
  kind:     RefGroupKind;
  /** Text shown on the pill. */
  label:    string;
  /** Local branch name, when one exists in the group. */
  local?:   string;
  /** Full remote ref names ("origin/feature/x") in the group. */
  remotes:  string[];
  isHead:   boolean;
}

const remoteParts = (name: string) => {
  const slash = name.indexOf('/');
  return slash < 0 ? { remote: '', branch: name } : { remote: name.slice(0, slash), branch: name.slice(slash + 1) };
};

/**
 * Merges a local branch and its remote counterparts pointing at the same
 * commit into one pill. Remote-only pills keep the remote
 * prefix so they never look like duplicates of a local branch.
 */
export function groupRefs(refs: RefLabel[]): RefGroup[] {
  const branches: RefGroup[] = [];
  const byLocal = new Map<string, RefGroup>();
  const remotes: RefGroup[] = [];
  const tags: RefGroup[] = [];
  const stashes: RefGroup[] = [];

  for (const r of refs) {
    if (r.kind === 'branch') {
      const g: RefGroup = { kind: 'branch', label: r.name, local: r.name, remotes: [], isHead: r.is_head };
      branches.push(g);
      byLocal.set(r.name, g);
    }
  }
  for (const r of refs) {
    if (r.kind === 'remote') {
      const { branch } = remoteParts(r.name);
      if (branch === 'HEAD') continue; // symbolic origin/HEAD is noise
      const local = byLocal.get(branch);
      if (local) local.remotes.push(r.name);
      else remotes.push({ kind: 'remote', label: r.name, remotes: [r.name], isHead: false });
    } else if (r.kind === 'tag') {
      if (/^stash@\{\d+\}$/.test(r.name)) stashes.push({ kind: 'stash', label: r.name, remotes: [], isHead: false });
      else tags.push({ kind: 'tag', label: r.name, remotes: [], isHead: false });
    }
  }
  branches.sort((a, b) => Number(b.isHead) - Number(a.isHead));
  return [...stashes, ...branches, ...remotes, ...tags];
}

/** The branch a pill stands for when it is dragged or dropped on (tags and stashes: none). */
export function refSubject(g: RefGroup, sha: string): DragRef | null {
  if (g.kind === 'branch') return { kind: 'ref', name: g.local ?? g.label, local: true, current: g.isHead, sha };
  if (g.kind === 'remote') return { kind: 'ref', name: g.label, local: false, current: false, sha, remote: remoteParts(g.label).remote };
  return null;
}

export function describeRefGroup(g: RefGroup): string {
  switch (g.kind) {
    case 'branch': return g.remotes.length
      ? `${g.label} (local + ${g.remotes.join(', ')})${g.isHead ? ' · HEAD' : ''}`
      : `${g.label} (local)${g.isHead ? ' · HEAD' : ''}`;
    case 'remote': return `${g.label} (remote)`;
    case 'tag':    return `${g.label} (tag)`;
    case 'stash':  return g.label;
  }
}

// ── Search ───────────────────────────────────────────────────────────────────

export function rowMatches(row: GraphRow, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const c = row.commit;
  if (row.kind === 'commit' && c.sha.startsWith(q)) return true;
  if ((c.message || c.message_short || '').toLowerCase().includes(q)) return true;
  if (c.author && c.author.toLowerCase().includes(q)) return true;
  if (c.author_email && c.author_email.toLowerCase().includes(q)) return true;
  return (c.refs ?? []).some(r => r.name.toLowerCase().includes(q));
}

/** Indices of matching rows, or null when no query is active. */
export function searchMatches(rows: GraphRow[], query: string): number[] | null {
  if (!query.trim()) return null;
  const out: number[] = [];
  for (let i = 0; i < rows.length; i++) if (rowMatches(rows[i], query)) out.push(i);
  return out;
}

/** Next/previous match index (wrapping) relative to the current position. */
export function stepMatch(matches: number[], current: number, dir: 1 | -1): number | null {
  if (!matches.length) return null;
  if (dir === 1) {
    for (const m of matches) if (m > current) return m;
    return matches[0];
  }
  for (let i = matches.length - 1; i >= 0; i--) if (matches[i] < current) return matches[i];
  return matches[matches.length - 1];
}

/** Body of a commit message on one line (the subject excluded), for the description column. */
export function commitDescription(message: string): string {
  const nl = message.indexOf('\n');
  if (nl < 0) return '';
  const body = message.slice(nl + 1).replace(/\s+/g, ' ').trim();
  return body.length > 240 ? `${body.slice(0, 240)}…` : body;
}

export function authorInitials(name: string): string {
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function authorHue(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h % 360;
}

export interface Reachable {
  /** Rows reachable from the start row (itself included). */
  all:         Set<number>;
  /** Its first-parent chain. */
  firstParent: Set<number>;
}

/**
 * Rows reachable from row `start` among the loaded rows, looking no further than row
 * `maxIndex`: ancestors are always below their descendants, so every path to a row up to
 * `maxIndex` stays above it and the result is exact for those rows (the visible window).
 */
export function reachableRows(rows: readonly GraphRow[], indexBySha: ReadonlyMap<string, number>, start: number, maxIndex: number): Reachable {
  const all = new Set<number>();
  const firstParent = new Set<number>();
  if (!rows[start]) return { all, firstParent };
  for (let i: number | undefined = start; i !== undefined && i <= maxIndex && !firstParent.has(i);) {
    firstParent.add(i);
    const p: string | undefined = rows[i].parents[0];
    i = p ? indexBySha.get(p) : undefined;
  }
  const stack = [start];
  while (stack.length) {
    const i = stack.pop()!;
    if (all.has(i)) continue;
    all.add(i);
    for (const p of rows[i].parents) {
      const j = indexBySha.get(p);
      if (j !== undefined && j <= maxIndex && !all.has(j)) stack.push(j);
    }
  }
  return { all, firstParent };
}

/** Row of the first parent of row `idx` (the commit below it on its line), or -1 when not loaded. */
export function firstParentIndex(rows: readonly GraphRow[], idx: number): number {
  const parent = rows[idx]?.parents[0];
  if (!parent) return -1;
  for (let i = idx + 1; i < rows.length; i++) if (rows[i].sha === parent) return i;
  return -1;
}

/**
 * Nearest row above `idx` that has it as first parent (its continuation on the same line),
 * else the nearest row that has it as any parent (a merge); -1 at a branch tip.
 */
export function firstChildIndex(rows: readonly GraphRow[], idx: number): number {
  const sha = rows[idx]?.sha;
  if (!sha) return -1;
  let mergeChild = -1;
  for (let i = idx - 1; i >= 0; i--) {
    const p = rows[i].parents;
    if (p[0] === sha) return i;
    if (mergeChild < 0 && p.includes(sha)) mergeChild = i;
  }
  return mergeChild;
}
