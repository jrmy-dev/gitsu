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
  /** Partial clone without file contents (`--filter=blob:none`). */
  blobless: boolean;
  /** Extra `git clone` flags, whitespace separated. */
  extraFlags: string;
}

export interface CloneOptionsPayload {
  depth: number | null;
  since: string | null;
  branch: string | null;
  single_branch: boolean;
  sparse: string[];
  recurse_submodules: boolean;
  blobless: boolean;
  extra_flags: string[];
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
  blobless: false, extraFlags: '',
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
    blobless: o.blobless,
    extra_flags: o.extraFlags.split(/\s+/).filter(Boolean),
  };
}

/** The extra flags the backend accepts, as shown to the user (N and SIZE are placeholders). */
export const ALLOWED_EXTRA_FLAGS = [
  '--no-tags', '--no-single-branch', '--shallow-submodules', '--no-hardlinks', '--reject-shallow', '--jobs=N', '--filter=tree:0', '--filter=blob:limit=SIZE',
];

/** Why `flag` cannot be passed to `git clone`, or null. Mirrors the backend allow-list. */
export function extraFlagError(flag: string): string | null {
  const bad = (hint: string) => `“${flag}” is not an allowed clone flag (${hint})`;
  if (['--no-tags', '--no-single-branch', '--shallow-submodules', '--no-hardlinks', '--reject-shallow', '--filter=tree:0'].includes(flag)) return null;
  const jobs = /^--jobs=(\d+)$/.exec(flag);
  if (jobs) return Number(jobs[1]) >= 1 && Number(jobs[1]) <= 64 ? null : bad('--jobs takes a number from 1 to 64');
  if (flag.startsWith('--filter=blob:limit=')) {
    return /^--filter=blob:limit=\d{1,9}[kmgKMG]?$/.test(flag) ? null : bad('--filter=blob:limit takes a size such as 1m');
  }
  // The allowed list is printed right above the field: repeating it here only lower-cased N and SIZE.
  return `“${flag}” is not an allowed clone flag`;
}

/**
 * Why `since` is not a usable date, or null. The field is plain text (a date input shows the system
 * locale's mask), so a value such as 2026-13-45 must be rejected here: it has to round-trip as a real day.
 */
export function sinceDateError(since: string | null): string | null {
  const s = since?.trim();
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return 'Enter the date as YYYY-MM-DD';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return `${s} is not a valid date`;
  return null;
}

/** Why the options cannot be used, or null. Mirrors the backend's validation. */
export function cloneOptionsError(p: CloneOptionsPayload): string | null {
  if (p.depth !== null && p.since) return 'Choose either a depth or a date, not both';
  const dateError = sinceDateError(p.since);
  if (dateError) return dateError;
  if (p.depth !== null && p.depth > 1_000_000) return 'Depth must be between 1 and 1,000,000';
  for (const f of p.extra_flags) {
    const e = extraFlagError(f);
    if (e) return e;
  }
  const filters = p.extra_flags.filter(f => f.startsWith('--filter=')).length + (p.blobless ? 1 : 0);
  if (filters > 1) return 'Only one partial clone filter can be used (blobless or --filter)';
  for (const f of p.sparse) {
    if (f.startsWith('-') || /[*?[\\]/.test(f) || f.split('/').some(c => !c || c === '.' || c === '..')) {
      return `“${f}” is not a folder path for sparse checkout (use folders like src/app)`;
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
  return !!p.since || p.sparse.length > 0 || p.blobless || p.extra_flags.length > 0 || (p.single_branch && !p.branch) || (p.depth !== null && isLocalUrl(url));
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
