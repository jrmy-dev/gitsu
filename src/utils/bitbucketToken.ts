export type BitbucketTokenKind = 'api_token' | 'access_token';

export const BITBUCKET_TOKEN_KINDS: { id: BitbucketTokenKind; label: string; hint: string }[] = [
  { id: 'api_token', label: 'API token (Atlassian account)', hint: 'Your Atlassian account email and an API token with Bitbucket scopes (in Atlassian: Create API token with scopes, app Bitbucket).' },
  { id: 'access_token', label: 'Access token (repository, project or workspace)', hint: 'A token limited to one repository, project or workspace. It cannot list your other repositories.' },
];

/** Scopes to tick when creating the token (names from Atlassian's API token permissions page). */
export const BITBUCKET_SCOPES: { scope: string; why: string }[] = [
  { scope: 'read:user:bitbucket', why: 'verify the account' },
  { scope: 'read:workspace:bitbucket', why: 'list workspaces' },
  { scope: 'read:repository:bitbucket', why: 'clone and list repositories' },
  { scope: 'write:repository:bitbucket', why: 'push' },
  { scope: 'admin:repository:bitbucket', why: 'create repositories and forks' },
  { scope: 'read:pullrequest:bitbucket', why: 'view pull requests and comments' },
  { scope: 'write:pullrequest:bitbucket', why: 'create, review and merge pull requests' },
  { scope: 'read:issue:bitbucket', why: 'view issues' },
  { scope: 'write:issue:bitbucket', why: 'create and update issues' },
  { scope: 'read:pipeline:bitbucket', why: 'show CI status' },
];

/** Why Connect is unavailable, or null when the form is complete. */
export function bitbucketConnectBlocker(kind: BitbucketTokenKind, email: string, token: string): string | null {
  if (kind === 'api_token' && !email.trim()) return 'Enter your Atlassian account email';
  if (kind === 'api_token' && !/^\S+@\S+$/.test(email.trim())) return 'Enter a valid email address';
  if (!token.trim()) return 'Paste the token';
  return null;
}
