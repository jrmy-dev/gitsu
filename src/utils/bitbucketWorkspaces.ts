// Bitbucket repositories live in workspaces: creating or forking one needs a target workspace.

export interface BitbucketWorkspace {
  slug: string;
  name: string;
  /** The account administers the workspace (can create repositories in it). */
  administrator: boolean;
}

/** The personal workspace (slug equal to the login) first, then administered ones, then by name. */
export function sortWorkspaces(list: BitbucketWorkspace[], login: string | null): BitbucketWorkspace[] {
  const rank = (w: BitbucketWorkspace) => (login && w.slug.toLowerCase() === login.toLowerCase() ? 0 : w.administrator ? 1 : 2);
  return [...list].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

export function workspaceLabel(w: BitbucketWorkspace): string {
  return w.name && w.name !== w.slug ? `${w.name} (${w.slug})` : w.slug;
}

/** Why no workspace can be chosen, or null when `selected` is one of `list`. */
export function workspaceBlocker(list: BitbucketWorkspace[] | undefined, selected: string): string | null {
  if (!list) return 'Loading your Bitbucket workspaces…';
  if (!list.length) return 'This account has no Bitbucket workspace';
  return list.some(w => w.slug === selected) ? null : 'Choose a workspace';
}
