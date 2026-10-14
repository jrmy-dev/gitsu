// Pure helpers of the clone dialog: options payload, Git CLI detection, progress text, account
// repository filtering.

export interface CloneOptionsInput {
  depth: string;
  since: string;
  branch: string;
  singleBranch: boolean;
  /** One folder per line. */
  sparse: string;
  recurseSubmodules: boolean;
}

export interface CloneOptionsPayload {
  depth: number | null;
  since: string | null;
  branch: string | null;
  single_branch: boolean;
  sparse: string[];
  recurse_submodules: boolean;
}

export interface CloneProgress {
  clone_id: string;
  phase: string;
  received_objects: number;
  total_objects: number;
  indexed_deltas: number;
  total_deltas: number;
  received_bytes: number;
  percent: number | null;
  message?: string | null;
}

export interface HostedRepo {
  full_name: string;
  description: string | null;
  private: boolean;
  https_url: string;
  ssh_url: string;
  web_url: string;
  updated_at: string | null;
}

export const EMPTY_CLONE_OPTIONS: CloneOptionsInput = {
  depth: '', since: '', branch: '', singleBranch: false, sparse: '', recurseSubmodules: false,
};

export function toClonePayload(o: CloneOptionsInput): CloneOptionsPayload {
  const depth = Number.parseInt(o.depth, 10);
  return {
    depth: Number.isFinite(depth) && depth > 0 ? depth : null,
    since: o.since.trim() || null,
    branch: o.branch.trim() || null,
    single_branch: o.singleBranch,
    sparse: o.sparse.split(/\r?\n/).map(s => s.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean),
    recurse_submodules: o.recurseSubmodules,
  };
}

/** Why the options cannot be used, or null. Mirrors the backend's validation. */
export function cloneOptionsError(p: CloneOptionsPayload): string | null {
  if (p.depth !== null && p.since) return 'Choose either a depth or a date, not both';
  if (p.depth !== null && p.depth > 1_000_000) return 'Depth must be between 1 and 1,000,000';
  for (const f of p.sparse) {
    if (f.startsWith('-') || /[*?[\\]/.test(f) || f.split('/').some(c => !c || c === '.' || c === '..')) {
      return `'${f}' is not a folder path for sparse checkout (use folders like src/app)`;
    }
  }
  return null;
}

function isLocalUrl(url: string): boolean {
  const u = url.trim();
  if (/^file:\/\//i.test(u)) return true;
  if (u.includes('://')) return false;
  return /^[a-z]:/i.test(u) || !u.includes(':');
}

/** The clone goes through the Git CLI (no credential prompt, no transfer percentage). */
export function cloneUsesCli(p: CloneOptionsPayload, url: string): boolean {
  return !!p.since || p.sparse.length > 0 || (p.single_branch && !p.branch) || (p.depth !== null && isLocalUrl(url));
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

const count = (n: number) => n.toLocaleString('en-US');

export function formatCloneProgress(p: CloneProgress): string {
  const pct = p.percent === null ? '' : `${p.percent}% `;
  switch (p.phase) {
    case 'receiving':
      return `Receiving objects ${pct}(${count(p.received_objects)}/${count(p.total_objects)}) · ${formatBytes(p.received_bytes)}`;
    case 'resolving':
      return `Resolving deltas ${pct}(${count(p.indexed_deltas)}/${count(p.total_deltas)})`;
    case 'checkout': return `Checking out files ${pct}`.trim();
    case 'cli': return 'Cloning with the Git CLI…';
    case 'sparse': return 'Setting up sparse checkout…';
    case 'submodules': return 'Updating submodules…';
    case 'lfs': return 'Downloading Git LFS objects…';
    default: return p.message ?? 'Cloning…';
  }
}

/** Account repositories matching every word of `query` (name or description). */
export function filterHostedRepos(repos: HostedRepo[], query: string): HostedRepo[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return repos;
  return repos.filter(r => {
    const text = `${r.full_name} ${r.description ?? ''}`.toLowerCase();
    return words.every(w => text.includes(w));
  });
}
