import { beforeEach, describe, expect, it } from 'vitest';
import { graphPrefsFor, updateGraphPrefs, withHidden, ALL_TAGS } from '../components/graph/graphPrefs';
import { setTagsHidden, tagsHidden } from '../utils/hiddenTags';
import { inheritWorktreeView } from '../utils/worktreeView';

const PARENT = 'C:\\Repos\\app';
const CHILD = 'C:\\Repos\\app-wt';

describe('worktree view inheritance', () => {
  beforeEach(() => {
    localStorage.clear();
    for (const p of [PARENT, CHILD]) { updateGraphPrefs(p, () => ({ hidden: [], solo: [], hideStashes: false, pinned: null, smart: false })); setTagsHidden(p, false); }
  });

  it('copies hidden refs, stashes and smart visibility, but not solo or pin', () => {
    updateGraphPrefs(PARENT, p => ({ ...withHidden(p, ALL_TAGS, true), solo: ['refs/heads/a'], hideStashes: true, pinned: 'refs/heads/a', smart: true }));
    inheritWorktreeView(PARENT, CHILD);
    expect(graphPrefsFor(CHILD)).toEqual({ hidden: [ALL_TAGS], solo: [], hideStashes: true, pinned: null, smart: true });
    expect(graphPrefsFor(CHILD).hidden).not.toBe(graphPrefsFor(PARENT).hidden);
  });

  it('copies the hidden tags of the sidebar', () => {
    setTagsHidden(PARENT, true);
    inheritWorktreeView(PARENT, CHILD);
    expect(tagsHidden(CHILD)).toBe(true);
  });

  it('leaves a worktree that already has a view of its own alone', () => {
    updateGraphPrefs(PARENT, p => ({ ...p, hideStashes: true }));
    updateGraphPrefs(CHILD, p => ({ ...p, pinned: 'refs/heads/mine' }));
    inheritWorktreeView(PARENT, CHILD);
    expect(graphPrefsFor(CHILD).pinned).toBe('refs/heads/mine');
    expect(graphPrefsFor(CHILD).hideStashes).toBe(false);
  });

  it('does nothing without a parent view or for the same folder', () => {
    inheritWorktreeView(PARENT, CHILD);
    expect(graphPrefsFor(CHILD).hideStashes).toBe(false);
    updateGraphPrefs(PARENT, p => ({ ...p, hideStashes: true }));
    inheritWorktreeView(PARENT, 'c:/repos/app/');
    expect(graphPrefsFor(PARENT).hideStashes).toBe(true);
    inheritWorktreeView(null, CHILD);
    expect(graphPrefsFor(CHILD).hideStashes).toBe(false);
  });
});
