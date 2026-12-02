// Pure rules of the sidebar sections: which are shown, and the maximize / restore of one section.

export const SIDEBAR_SECTION_KEYS = ['local', 'remotes', 'prs', 'tags', 'stash', 'worktrees', 'submodules', 'lfs', 'gitflow'] as const;
export type SidebarSectionKey = (typeof SIDEBAR_SECTION_KEYS)[number];

export const SIDEBAR_SECTION_LABELS: Record<SidebarSectionKey, string> = {
  local: 'Local',
  remotes: 'Remotes',
  prs: 'Pull requests',
  tags: 'Tags',
  stash: 'Stashes',
  worktrees: 'Worktrees',
  submodules: 'Submodules',
  lfs: 'LFS',
  gitflow: 'GitFlow',
};

/** Hidden keys from a stored value; anything unknown is dropped. */
export function parseHiddenSections(raw: unknown): SidebarSectionKey[] {
  if (!Array.isArray(raw)) return [];
  return SIDEBAR_SECTION_KEYS.filter(k => raw.includes(k));
}

export function toggleHiddenSection(hidden: readonly SidebarSectionKey[], key: SidebarSectionKey): SidebarSectionKey[] {
  return hidden.includes(key) ? hidden.filter(k => k !== key) : SIDEBAR_SECTION_KEYS.filter(k => k === key || hidden.includes(k));
}

type OpenState = Partial<Record<SidebarSectionKey, boolean>>;

/** Only `key` open, every other section collapsed. */
export function maximizedState(current: OpenState, key: SidebarSectionKey): OpenState {
  const next: OpenState = {};
  for (const k of Object.keys(current) as SidebarSectionKey[]) next[k] = k === key;
  next[key] = true;
  return next;
}
