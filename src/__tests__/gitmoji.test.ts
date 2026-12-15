import { describe, it, expect } from 'vitest';
import { GITMOJIS, filterGitmojis } from '../utils/gitmoji';

describe('filterGitmojis', () => {
  it('returns everything for an empty query', () => {
    expect(filterGitmojis('  ')).toEqual(GITMOJIS);
  });
  it('matches the code, the description and the emoji itself', () => {
    expect(filterGitmojis('bug').map(g => g.emoji)).toEqual(['🐛']);
    expect(filterGitmojis('PERFORM').map(g => g.code)).toEqual([':zap:']);
    expect(filterGitmojis('🔥').map(g => g.code)).toEqual([':fire:']);
  });
  it('returns nothing when no entry matches', () => {
    expect(filterGitmojis('zzz')).toEqual([]);
  });
});
