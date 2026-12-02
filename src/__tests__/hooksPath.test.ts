import { describe, it, expect } from 'vitest';
import { hooksPathPlaceholder, hooksPathUpdate } from '../utils/hooksPath';

describe('hooksPathUpdate', () => {
  it('writes only when the folder changed', () => {
    expect(hooksPathUpdate(null, '')).toEqual({ write: false, value: null });
    expect(hooksPathUpdate('.githooks', ' .githooks ')).toEqual({ write: false, value: '.githooks' });
    expect(hooksPathUpdate(null, '~/hooks')).toEqual({ write: true, value: '~/hooks' });
    expect(hooksPathUpdate('.githooks', '/srv/hooks')).toEqual({ write: true, value: '/srv/hooks' });
  });
  it('unsets the key when the field is cleared', () => {
    expect(hooksPathUpdate('.githooks', '  ')).toEqual({ write: true, value: null });
  });
});

describe('hooksPathPlaceholder', () => {
  it('says where the hooks come from without a repository value', () => {
    expect(hooksPathPlaceholder(null, null)).toBe('Default: .git/hooks');
    expect(hooksPathPlaceholder('~/hooks', 'global')).toBe('Same as your global Git config: ~/hooks');
    expect(hooksPathPlaceholder('/etc/hooks', 'system')).toContain('system');
  });
});
