// Pure data shaping for the commit graph: row assembly (WIP + stashes),
// scope filtering, ref grouping and search matching. Kept free of Solid and
// Tauri so it can be unit-tested.
import type { CommitInfo, RefLabel, StashInfo } from '../../types';

export type RowKind = 'commit' | 'wip' | 'stash';

export interface GraphRow {
  sha:        string;
  parents:    string[];
  kind:       RowKind;
  commit:     CommitInfo;
  stashIndex?: number;
}

export const WIP_SHA = 'WIP';

const stashLabel = (index: number) => `stash@{${index}}`;

/**
 * Turns the backend commit list (which may start with a WIP pseudo-commit)
 * plus the stash list into display rows. Each stash is placed right above its
 * parent commit so its lane is one row long, like GitKraken.
 */
export function buildGraphRows(commits: CommitInfo[], stashes: StashInfo[]): GraphRow[] {
  const loaded = new Set(commits.map(c => c.sha));
  const byParent = new Map<string, GraphRow[]>();
  const detached: GraphRow[] = [];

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
      detached.push(row);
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
 * commit into one pill (GitKraken style). Remote-only pills keep the remote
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

export function describeRefGroup(g: RefGroup): string {
  switch (g.kind) {
    case 'branch': return g.remotes.length
      ? `${g.label} (local + ${g.remotes.join(', ')})${g.isHead ? ' — HEAD' : ''}`
      : `${g.label} (local)${g.isHead ? ' — HEAD' : ''}`;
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
