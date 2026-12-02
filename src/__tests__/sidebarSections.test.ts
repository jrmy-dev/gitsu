import { describe, expect, it } from 'vitest';
import { maximizedState, parseHiddenSections, toggleHiddenSection } from '../utils/sidebarSections';

describe('sidebar sections', () => {
  it('keeps only known hidden keys, in sidebar order', () => {
    expect(parseHiddenSections(['tags', 'nope', 'local'])).toEqual(['local', 'tags']);
    expect(parseHiddenSections('tags')).toEqual([]);
    expect(parseHiddenSections(null)).toEqual([]);
  });

  it('toggles visibility', () => {
    expect(toggleHiddenSection([], 'tags')).toEqual(['tags']);
    expect(toggleHiddenSection(['local', 'tags'], 'tags')).toEqual(['local']);
    expect(toggleHiddenSection(['tags'], 'local')).toEqual(['local', 'tags']);
  });

  it('maximizes one section and collapses the others', () => {
    const before = { local: true, remotes: true, prs: false, tags: false };
    expect(maximizedState(before, 'tags')).toEqual({ local: false, remotes: false, prs: false, tags: true });
    expect(maximizedState(before, 'gitflow')).toMatchObject({ local: false, gitflow: true });
  });
});
