import { describe, expect, it } from 'vitest';
import { filterTemplates, folderNameError, remoteRepoNameError, toggleTemplate } from '../utils/initRepo';

const ALL = ['Node', 'Python', 'Rust', 'VisualStudio', 'VisualStudioCode', 'macOS', 'Go'];

describe('new repository dialog', () => {
  it('lists selected templates first, then prefix matches before substring matches', () => {
    expect(filterTemplates(ALL, '', ['Rust', 'macOS'])).toEqual(['Rust', 'macOS', 'Go', 'Node', 'Python', 'VisualStudio', 'VisualStudioCode']);
    expect(filterTemplates(ALL, 'code', [])).toEqual(['VisualStudioCode']);
    expect(filterTemplates(ALL, 'o', ['Node'])).toEqual(['Node', 'Go', 'macOS', 'Python', 'VisualStudio', 'VisualStudioCode']);
    // A selection no longer offered is dropped.
    expect(filterTemplates(ALL, 'zzz', ['Gone', 'Go'])).toEqual(['Go']);
  });

  it('toggles templates keeping the pick order', () => {
    let s: string[] = [];
    s = toggleTemplate(s, 'Rust');
    s = toggleTemplate(s, 'Node');
    expect(s).toEqual(['Rust', 'Node']);
    expect(toggleTemplate(s, 'Rust')).toEqual(['Node']);
  });

  it('validates folder and remote names', () => {
    expect(folderNameError('my-repo')).toBeNull();
    for (const bad of ['', ' ', '..', 'a/b', 'a:b', 'con', 'COM1.txt', 'name.']) expect(folderNameError(bad)).not.toBeNull();
    expect(remoteRepoNameError('my-repo_2.0')).toBeNull();
    for (const bad of ['a b', '-x', 'é', '', '.']) expect(remoteRepoNameError(bad)).not.toBeNull();
  });
});
