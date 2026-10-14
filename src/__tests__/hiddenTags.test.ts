import { describe, expect, it } from 'vitest';
import { setTagsHidden, tagsHidden, toggled } from '../utils/hiddenTags';

describe('hidden tags', () => {
  it('toggles per repository and remembers it', () => {
    expect(toggled(['/a'], '/b', true)).toEqual(['/a', '/b']);
    expect(toggled(['/a', '/b'], '/a', false)).toEqual(['/b']);
    expect(toggled(['/a'], '/a', true)).toEqual(['/a']);
    setTagsHidden('/repo', true);
    expect(tagsHidden('/repo')).toBe(true);
    expect(tagsHidden('/other')).toBe(false);
    expect(JSON.parse(localStorage.getItem('gitsu_sidebar_hidden_tags') ?? '[]')).toContain('/repo');
    setTagsHidden('/repo', false);
    expect(tagsHidden('/repo')).toBe(false);
    expect(tagsHidden(undefined)).toBe(false);
  });
});
