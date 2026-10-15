// Interactive cherry-pick list: commits applied top to bottom onto HEAD, each picked or
// dropped, reordered before applying. Pure helpers for CherryPickPanel.

export interface PickItem {
  sha:     string;
  summary: string;
  author:  string;
  pick:    boolean;
}

/** Moves item `i` one row up (-1) or down (1); the list itself when it cannot move. */
export function moveItem(list: readonly PickItem[], i: number, dir: -1 | 1): PickItem[] {
  const j = i + dir;
  if (i < 0 || i >= list.length || j < 0 || j >= list.length) return [...list];
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export function togglePick(list: readonly PickItem[], i: number): PickItem[] {
  return list.map((it, k) => (k === i ? { ...it, pick: !it.pick } : it));
}

/** Appends `items` (oldest first) that are not in the list yet. */
export function addItems(list: readonly PickItem[], items: readonly PickItem[]): PickItem[] {
  const have = new Set(list.map(i => i.sha));
  return [...list, ...items.filter(i => !have.has(i.sha) && have.add(i.sha))];
}

/**
 * Items for the commits of a branch not on HEAD, oldest first, fetched with a limit of
 * `limit + 1`: the oldest `limit` ones (a commit is never offered without those it builds on),
 * merges left out, and whether newer commits were left out.
 */
export function branchItems(
  commits: readonly { sha: string; message_short: string; author: string; parents: string[] }[],
  limit: number,
): { items: PickItem[]; truncated: boolean } {
  return {
    items: commits.slice(0, limit).filter(c => c.parents.length <= 1)
      .map(c => ({ sha: c.sha, summary: c.message_short, author: c.author, pick: true })),
    truncated: commits.length > limit,
  };
}

/** SHAs to apply, in order. */
export function pickedShas(list: readonly PickItem[]): string[] {
  return list.filter(i => i.pick).map(i => i.sha);
}

/**
 * Why the typed commit cannot be cherry-picked yet, or null. `found` is the lookup result
 * (undefined while it is pending or not started).
 */
export function cherryPickBlocker(input: string, found: boolean | undefined, looking: boolean): string | null {
  const s = input.trim();
  if (!s) return 'Enter the SHA of the commit to apply.';
  if (/\s/.test(s)) return 'A commit SHA contains no spaces.';
  if (s.length < 7) return 'Enter at least 7 characters of the SHA.';
  if (looking) return null;
  if (found === false) return 'No commit with this SHA in the current repository.';
  return null;
}
