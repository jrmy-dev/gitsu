// Pure helpers for the app shell, repo picker, sidebar and PR panel.

export type HostedProvider = 'github' | 'gitlab' | 'bitbucket';

export interface RemoteRepoRef {
  provider: HostedProvider;
  owner: string;
  name: string;
}

const HOSTS: Record<string, HostedProvider> = {
  'github.com': 'github',
  'ssh.github.com': 'github',
  'gitlab.com': 'gitlab',
  'bitbucket.org': 'bitbucket',
};

/**
 * Parses an SSH / HTTPS remote URL of a hosted provider.
 * Repo names may contain dots ("my.repo.git" -> "my.repo"); GitLab owners may be nested groups.
 */
export function parseRemoteUrl(url: string): RemoteRepoRef | null {
  const m = url.trim().match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/]+(.+?)\/?$/i);
  if (!m) return null;
  // Exact hosts: a suffix match would accept "evilgithub.com" and send it the provider token.
  const host = m[1].toLowerCase().replace(/^www\./, '');
  const provider: HostedProvider | null = HOSTS[host] ?? null;
  if (!provider) return null;
  const parts = m[2].replace(/\.git$/i, '').split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const name = parts[parts.length - 1];
  const owner = parts.slice(0, -1).join('/');
  return { provider, owner, name };
}

/** Folder name `git clone <url>` would create ("https://x/y/repo.git" -> "repo"). */
export function repoNameFromUrl(url: string): string {
  const cleaned = url.trim().replace(/[\\/]+$/, '').replace(/\.git$/i, '');
  const last = cleaned.split(/[\\/:]/).pop() ?? '';
  return last || 'repo';
}

/** Joins a parent directory and a child name using the parent's separator style. */
export function joinPath(parent: string, child: string): string {
  const sep = parent.includes('\\') && !parent.includes('/') ? '\\' : '/';
  return parent.replace(/[\\/]+$/, '') + sep + child;
}

export function looksLikeCloneUrl(url: string): boolean {
  const u = url.trim();
  return /^(https?|ssh|git|file):\/\//i.test(u) || /^[^@\s]+@[^:\s]+:.+/.test(u) || /^[a-z]:[\\/]/i.test(u) || u.startsWith('/');
}

export interface RepoStatusLike {
  branch: string;
  is_dirty: boolean;
  staged_count: number;
  unstaged_count: number;
  ahead: number;
  behind: number;
  last_fetch: number | null;
  missing?: boolean;
  untracked_count?: number;
  conflicted_count?: number;
}

/** True when a status poll found something other views should reload for. */
export function repoStatusChanged(a: RepoStatusLike | null | undefined, b: RepoStatusLike | null | undefined): boolean {
  if (!a || !b) return a !== b;
  return a.branch !== b.branch
    || a.is_dirty !== b.is_dirty
    || a.staged_count !== b.staged_count
    || a.unstaged_count !== b.unstaged_count
    || a.ahead !== b.ahead
    || a.behind !== b.behind
    || a.last_fetch !== b.last_fetch
    || !!a.missing !== !!b.missing
    || (a.untracked_count ?? 0) !== (b.untracked_count ?? 0)
    || (a.conflicted_count ?? 0) !== (b.conflicted_count ?? 0);
}

/** Human label for git2's RepositoryState (snake_case / PascalCase), or null when clean. */
export function repoStateLabel(state: string | null | undefined): string | null {
  if (!state) return null;
  const s = state.replace(/([a-z])([A-Z])/g, '$1_$2').replace(/-/g, '_').toLowerCase();
  if (s === 'clean') return null;
  if (s === 'merge') return 'merging';
  if (s.startsWith('rebase') || s === 'apply_mailbox_or_rebase') return 'rebasing';
  if (s.startsWith('cherry_pick')) return 'cherry-picking';
  if (s.startsWith('revert')) return 'reverting';
  if (s === 'bisect') return 'bisecting';
  if (s === 'am' || s.startsWith('apply_mailbox')) return 'applying patches';
  return s.replace(/_/g, ' ');
}

export function formatRelativeSecs(ts: number | null | undefined, nowSecs = Date.now() / 1000): string {
  if (!ts) return 'never';
  const diff = Math.max(0, Math.floor(nowSecs - ts));
  if (diff < 60)    return 'just now';
  if (diff < 3600)  return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

/** Splits "origin/feature/api" into remote + branch. */
export function splitRemoteBranch(fullName: string): { remote: string; branch: string } {
  const i = fullName.indexOf('/');
  if (i < 0) return { remote: '', branch: fullName };
  return { remote: fullName.slice(0, i), branch: fullName.slice(i + 1) };
}

/**
 * Tab hint for repos sharing the same name: the closest parent folder that differs
 * ("demo" in fx-a/demo and fx-b/demo -> "fx-a" / "fx-b"). Empty when the name is unique.
 */
export function disambiguateRepoNames(repos: { id: string; name: string; path: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  const byName = new Map<string, typeof repos>();
  for (const r of repos) {
    const list = byName.get(r.name) ?? [];
    list.push(r);
    byName.set(r.name, list);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const parts = group.map(r => r.path.split(/[\\/]+/).filter(Boolean).slice(0, -1).reverse());
    for (let i = 0; i < group.length; i++) {
      const own = parts[i];
      let depth = 0;
      while (depth < own.length - 1 && parts.some((p, j) => j !== i && p[depth] === own[depth])) depth++;
      out[group[i].id] = own[depth] ?? '';
    }
  }
  return out;
}

/** Case-insensitive substring filter used by the sidebar search box. */
export function matchesFilter(text: string, filter: string): boolean {
  const f = filter.trim().toLowerCase();
  return !f || text.toLowerCase().includes(f);
}

/**
 * Comparison key for a local path: separators unified, trailing slash dropped and, for
 * Windows-style paths (drive letter or UNC), case folded. `C:\a\b` and `c:/a/b/` are the same repo.
 */
export function pathKey(path: string): string {
  const p = path.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  return /^([a-z]:|\/\/)/i.test(p) ? p.toLowerCase() : p;
}

/** Keeps the first entry for each path (by pathKey), preserving order. */
export function dedupeByPath<T extends { path: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter(it => {
    const k = pathKey(it.path);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Shortens a path from the middle so the folder name (last segment) always stays visible:
 * `C:/Users/me/…/projects/gitsu`.
 */
export function middleTruncatePath(path: string, max = 56): string {
  // Drive-letter paths are Windows paths: show them with native separators even
  // when they were stored with forward slashes.
  if (/^[A-Za-z]:[\\/]/.test(path)) path = path.replace(/\//g, '\\');
  if (path.length <= max) return path;
  const sep = path.includes('\\') && !path.includes('/') ? '\\' : '/';
  const parts = path.split(/[\\/]/);
  const last = parts.pop() ?? '';
  if (last.length + 2 >= max) return `…${sep}${last}`;
  let head = '';
  for (const part of parts) {
    const next = head ? `${head}${sep}${part}` : part;
    if (next.length + last.length + 3 > max) break;
    head = next;
  }
  return `${head}${sep}…${sep}${last}`;
}
