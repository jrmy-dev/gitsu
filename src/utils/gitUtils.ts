/**
 * Git utility functions
 */

/**
 * Parse GitHub repository information from remote URL
 * Supports:
 * - git@github.com:owner/repo.git
 * - https://github.com/owner/repo.git
 * - https://github.com/owner/repo
 */
export function parseGitHubInfo(remoteUrl: string): { owner: string; name: string } | null {
  if (!remoteUrl || !remoteUrl.includes('github.com')) {
    return null;
  }

  // Try SSH format: git@github.com:owner/repo.git
  let match = remoteUrl.match(/github\.com[:/]([^/]+)\/([^/.]+?)(?:\.git)?$/);
  if (match) {
    return { owner: match[1], name: match[2] };
  }

  // Try HTTPS format: https://github.com/owner/repo(.git)
  match = remoteUrl.match(/github\.com\/([^/]+)\/([^/.]+?)(?:\.git)?$/);
  if (match) {
    return { owner: match[1], name: match[2] };
  }

  return null;
}

/**
 * Parse GitLab repository information from remote URL
 */
export function parseGitLabInfo(remoteUrl: string): { owner: string; name: string } | null {
  if (!remoteUrl || !remoteUrl.includes('gitlab.com')) {
    return null;
  }

  let match = remoteUrl.match(/gitlab\.com[:/]([^/]+)\/([^/.]+?)(?:\.git)?$/);
  if (match) {
    return { owner: match[1], name: match[2] };
  }

  match = remoteUrl.match(/gitlab\.com\/([^/]+)\/([^/.]+?)(?:\.git)?$/);
  if (match) {
    return { owner: match[1], name: match[2] };
  }

  return null;
}

/**
 * Parse Bitbucket repository information from remote URL
 */
export function parseBitbucketInfo(remoteUrl: string): { owner: string; name: string } | null {
  if (!remoteUrl || !remoteUrl.includes('bitbucket.org')) {
    return null;
  }

  let match = remoteUrl.match(/bitbucket\.org[:/]([^/]+)\/([^/.]+?)(?:\.git)?$/);
  if (match) {
    return { owner: match[1], name: match[2] };
  }

  match = remoteUrl.match(/bitbucket\.org\/([^/]+)\/([^/.]+?)(?:\.git)?$/);
  if (match) {
    return { owner: match[1], name: match[2] };
  }

  return null;
}

/**
 * Detect provider type from remote URL
 */
export function detectProvider(remoteUrl: string): 'github' | 'gitlab' | 'bitbucket' | null {
  if (remoteUrl.includes('github.com')) return 'github';
  if (remoteUrl.includes('gitlab.com')) return 'gitlab';
  if (remoteUrl.includes('bitbucket.org')) return 'bitbucket';
  return null;
}

/**
 * Parse provider-specific info from remote URL
 */
export function parseProviderInfo(remoteUrl: string): { provider: string; owner: string; name: string } | null {
  const ghInfo = parseGitHubInfo(remoteUrl);
  if (ghInfo) return { provider: 'github', ...ghInfo };

  const glInfo = parseGitLabInfo(remoteUrl);
  if (glInfo) return { provider: 'gitlab', ...glInfo };

  const bbInfo = parseBitbucketInfo(remoteUrl);
  if (bbInfo) return { provider: 'bitbucket', ...bbInfo };

  return null;
}

/**
 * Format relative date (e.g., "2 hours ago")
 */
export function formatRelativeDate(timestamp: number): string {
  const now = Date.now() / 1000;
  const diff = now - timestamp;

  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400 / 7)}w ago`;

  return new Date(timestamp * 1000).toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * Truncate string with ellipsis
 */
export function truncate(str: string, length: number = 50): string {
  return str.length > length ? str.slice(0, length) + '…' : str;
}
