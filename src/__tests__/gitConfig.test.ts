import { describe, expect, it } from 'vitest';
import { CONFIG_FIELDS, configValueError, gitConfigBool, scopeLabel } from '../utils/gitConfig';

describe('git config editor', () => {
  it('covers the editable keys', () => {
    expect(CONFIG_FIELDS.map(f => f.key)).toEqual([
      'user.name', 'user.email', 'core.autocrlf', 'core.longpaths', 'init.defaultBranch', 'pull.rebase', 'fetch.prune', 'commit.gpgsign',
    ]);
  });

  it('validates values like the backend', () => {
    expect(configValueError('core.autocrlf', 'input')).toBeNull();
    expect(configValueError('core.autocrlf', 'maybe')).toMatch(/one of/);
    expect(configValueError('pull.rebase', 'merges')).toBeNull();
    expect(configValueError('user.email', 'me@example.com')).toBeNull();
    expect(configValueError('user.email', 'me')).toBe('Enter a valid email address');
    expect(configValueError('user.name', '')).not.toBeNull();
    expect(configValueError('user.name', 'a\nb')).not.toBeNull();
    expect(configValueError('init.defaultBranch', 'trunk')).toBeNull();
    expect(configValueError('init.defaultBranch', 'a..b')).not.toBeNull();
    expect(configValueError('core.editor', 'vim')).toBe('“core.editor” cannot be edited here');
    expect(scopeLabel('global')).toBe('your global config');
  });
});

describe('gitConfigBool', () => {
  it('reads booleans like git', () => {
    for (const v of ['true', 'TRUE', 'yes', 'on', '1', '-3', ' On ']) expect(gitConfigBool(v)).toBe(true);
    for (const v of ['false', 'no', 'off', '0', '', null, undefined, 'maybe']) expect(gitConfigBool(v)).toBe(false);
  });
});
