import { describe, it, expect } from 'vitest';
import { sortWorkspaces, workspaceBlocker, workspaceLabel, type BitbucketWorkspace } from '../utils/bitbucketWorkspaces';

const ws = (slug: string, name: string, administrator = false): BitbucketWorkspace => ({ slug, name, administrator });

describe('Bitbucket workspaces', () => {
  const list = [ws('zeta', 'Zeta'), ws('acme', 'Acme', true), ws('Jane', 'Jane Doe'), ws('beta', 'Beta')];

  it('puts the personal workspace first, then administered ones', () => {
    expect(sortWorkspaces(list, 'jane').map(w => w.slug)).toEqual(['Jane', 'acme', 'beta', 'zeta']);
    expect(sortWorkspaces(list, null).map(w => w.slug)).toEqual(['acme', 'beta', 'Jane', 'zeta']);
  });

  it('labels with the name when it differs from the slug', () => {
    expect(workspaceLabel(ws('acme', 'Acme Inc'))).toBe('Acme Inc (acme)');
    expect(workspaceLabel(ws('acme', 'acme'))).toBe('acme');
  });

  it('explains why a workspace cannot be used', () => {
    expect(workspaceBlocker(undefined, '')).toMatch(/Loading/);
    expect(workspaceBlocker([], '')).toMatch(/no Bitbucket workspace/);
    expect(workspaceBlocker(list, '')).toBe('Choose a workspace');
    expect(workspaceBlocker(list, 'acme')).toBeNull();
  });
});
