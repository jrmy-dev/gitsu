// Remote names and URLs: the same rules as the backend (git/remotes.rs), checked while typing.

export interface RemoteInfo {
  name: string;
  url: string;
  push_url: string | null;
  /** On a hosting service Gitsu builds web links for (GitHub, GitLab, Bitbucket, servers of Settings › Accounts). */
  hosted?: boolean;
}

const NOT_HOSTED = 'not on GitHub, GitLab or Bitbucket (other servers: Settings › Accounts)';

/**
 * Why "Copy link" / "Open on the web" cannot work for `remote` (null: the backend's default choice,
 * the upstream's remote or origin, else any hosted one), or null when it can.
 */
export function linkUnavailableReason(remotes: readonly RemoteInfo[], remote: string | null): string | null {
  if (!remotes.length) return 'No remote';
  if (remote) return remotes.find(r => r.name === remote)?.hosted === false ? `${remote} is ${NOT_HOSTED}` : null;
  return remotes.some(r => r.hosted !== false) ? null : 'No GitHub, GitLab or Bitbucket remote (other servers: Settings › Accounts)';
}

/** Short form of a `linkUnavailableReason` for the hint column of a menu row; the full sentence stays in the tooltip. */
export function shortLinkReason(reason: string | null | undefined): string | undefined {
  if (!reason) return undefined;
  return /GitHub, GitLab or Bitbucket/.test(reason) ? 'No hosted remote' : reason;
}

/** Returns an error message, or null when `name` is a valid new remote name. */
export function validateRemoteName(raw: string, existing: string[] = []): string | null {
  const name = raw.trim();
  if (!name) return 'Remote name is required';
  if (name.startsWith('-')) return 'Name cannot start with "-"';
  // eslint-disable-next-line no-control-regex
  if (/[\s\x00-\x1f\x7f]/.test(name)) return 'Name cannot contain spaces';
  // eslint-disable-next-line no-control-regex
  if (/[~^:?*[\\]|\.\.|@\{|\/\/|^\/|\/$|\.$/.test(name)) return 'Name cannot contain ~ ^ : ? * [ \\ "..", "@{" or "//"';
  if (name.split('/').some(p => p.startsWith('.') || p.endsWith('.lock'))) return 'A component cannot start with "." or end with ".lock"';
  if (existing.includes(name)) return `A remote named "${name}" already exists`;
  // `team` and `team/fork` would share remote-tracking refs (refs/remotes/team/…).
  const overlap = existing.find(r => name.startsWith(`${r}/`) || r.startsWith(`${name}/`));
  if (overlap) return `Overlaps the remote "${overlap}": choose another name`;
  return null;
}

const SCHEMES = ['https', 'http', 'ssh', 'git', 'file', 'git+ssh', 'ssh+git'];

/** Returns an error message, or null for a URL Git can fetch from. `ext::` / `fd::` run commands: refused. */
export function validateRemoteUrl(raw: string, required = true): string | null {
  const url = raw.trim();
  if (!url) return required ? 'URL is required' : null;
  // eslint-disable-next-line no-control-regex
  if (url.startsWith('-') || /[\x00-\x1f\x7f]/.test(url)) return 'Not a valid URL';
  const helper = url.split('::')[0];
  if (url.includes('::') && !helper.includes('/')) return `"${helper}::" URLs are not allowed: they can run commands`;
  const scheme = url.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1]?.toLowerCase();
  if (scheme && !SCHEMES.includes(scheme)) return `Unsupported URL scheme "${scheme}://"`;
  return null;
}

/** Remote name suggested for a hosted repository: its owner ("octocat/hello" -> "octocat"). */
export function suggestRemoteName(fullName: string, existing: string[]): string {
  const owner = fullName.split('/')[0]?.trim().replace(/[^A-Za-z0-9._-]/g, '-') || 'remote';
  let name = owner;
  for (let i = 2; existing.includes(name); i++) name = `${owner}-${i}`;
  return name;
}

/** "ssh" when the URL is an SSH form (scp-like or ssh://), else "https". */
export function urlProtocol(url: string): 'ssh' | 'https' {
  const u = url.trim();
  return /^(ssh|git\+ssh|ssh\+git):\/\//i.test(u) || /^[^@\s/]+@[^:\s/]+:/.test(u) ? 'ssh' : 'https';
}

export interface RemoteOutcome {
  remote: string;
  error: string | null;
}

/** Toast text for an action run on several remotes ("Pushed to origin, fork" / "1 of 2 failed"). */
export function summarizeOutcomes(outcomes: RemoteOutcome[], done: string): { ok: boolean; title: string; detail?: string } {
  const failed = outcomes.filter(o => o.error);
  const succeeded = outcomes.filter(o => !o.error).map(o => o.remote);
  if (!failed.length) return { ok: true, title: `${done} ${succeeded.join(', ') || 'no remote'}` };
  return {
    ok: false,
    title: `${failed.length} of ${outcomes.length} remote${outcomes.length === 1 ? '' : 's'} failed`,
    detail: [
      ...(succeeded.length ? [`${done} ${succeeded.join(', ')}`] : []),
      ...failed.map(f => `${f.remote}: ${f.error}`),
    ].join('\n'),
  };
}
