// A worktree created from Gitsu starts with the graph view of the repository it was made
// from: hidden refs, hidden stashes, smart branch visibility and the sidebar's hidden tags.
// Solo and pin are not inherited: they could hide the new worktree's own branch. Both
// stores are keyed by folder, so the new folder simply gets a copy.
import { graphPrefsFor, isDefaultPrefs, updateGraphPrefs, type GraphRefPrefs } from '../components/graph/graphPrefs';
import { setTagsHidden, tagsHidden } from './hiddenTags';
import { pathKey } from './shellUtils';

/** The prefs a new worktree starts with: a copy, so later edits never leak back. */
export function inheritedPrefs(parent: GraphRefPrefs): GraphRefPrefs {
  return { ...parent, hidden: [...parent.hidden], solo: [], pinned: null };
}

/**
 * Copies the view state of `parentPath` to `worktreePath`. A folder that already has a view
 * of its own (a worktree opened before) is left alone.
 */
export function inheritWorktreeView(parentPath: string | null | undefined, worktreePath: string | null | undefined): void {
  if (!parentPath || !worktreePath || pathKey(parentPath) === pathKey(worktreePath)) return;
  if (isDefaultPrefs(graphPrefsFor(worktreePath))) {
    const parent = graphPrefsFor(parentPath);
    const inherited = inheritedPrefs(parent);
    if (!isDefaultPrefs(inherited)) updateGraphPrefs(worktreePath, () => inherited);
  }
  if (tagsHidden(parentPath) && !tagsHidden(worktreePath)) setTagsHidden(worktreePath, true);
}
