import { describe, expect, it } from 'vitest';
import { cloneRepoLink, openRepoLink } from '../utils/deepLink';

describe('deep links', () => {
  it('encodes the folder path', () => {
    expect(openRepoLink('C:/repos/my app')).toBe('gitsu://open?path=C%3A%2Frepos%2Fmy%20app');
    expect(new URL(openRepoLink('/home/a&b/c')).searchParams.get('path')).toBe('/home/a&b/c');
  });

  it('encodes the clone URL', () => {
    const link = cloneRepoLink('https://github.com/o/r.git?x=1&y=2');
    expect(new URL(link).searchParams.get('url')).toBe('https://github.com/o/r.git?x=1&y=2');
  });
});
