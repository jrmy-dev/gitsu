import { beforeEach, describe, expect, it } from 'vitest';
import {
  maximizedSection, setMaximizedSection, setSidebarSections, sidebarSections, toggleMaximizeSection, toggleSidebarSection,
} from '../stores/repoStore';

const SAVED = () => JSON.parse(localStorage.getItem('gitsu_sidebar_sections') ?? 'null');
const base = { local: true, remotes: true, prs: false, tags: false, stash: false, worktrees: false, submodules: false, lfs: false };

describe('maximized sidebar section', () => {
  beforeEach(() => {
    localStorage.clear();
    setMaximizedSection(null);
    setSidebarSections({ ...base });
    toggleSidebarSection('tags');
    toggleSidebarSection('tags');
  });

  it('never saves the maximized layout and restores the saved one', () => {
    toggleMaximizeSection('tags');
    expect(maximizedSection()).toBe('tags');
    expect(sidebarSections().local).toBe(false);
    expect(SAVED()).toEqual(base);
    toggleMaximizeSection('tags');
    expect(maximizedSection()).toBeNull();
    expect(sidebarSections()).toEqual(base);
    expect(SAVED()).toEqual(base);
  });

  it('ends the maximize when another section is opened by hand', () => {
    toggleMaximizeSection('tags');
    toggleSidebarSection('local');
    expect(maximizedSection()).toBeNull();
    expect(SAVED()).toMatchObject({ local: true, tags: true, remotes: false });
  });

  it('a double-click on the maximized header leaves it maximized until restored', () => {
    toggleMaximizeSection('tags');
    toggleSidebarSection('tags');
    toggleSidebarSection('tags');
    expect(maximizedSection()).toBe('tags');
    expect(SAVED()).toEqual(base);
    toggleMaximizeSection('tags');
    expect(sidebarSections()).toEqual(base);
  });
});
