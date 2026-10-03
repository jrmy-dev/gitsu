import { describe, it, expect } from 'vitest';
import { suggestSearchTerms } from '../utils/searchTerms';

describe('suggestSearchTerms', () => {
  it('ranks frequent words and skips conventional prefixes and stopwords', () => {
    const terms = suggestSearchTerms([
      'feat(api): retry client requests',
      'fix: client crash on login',
      'feat: login validation',
      "Merge branch 'feature/login'",
      'chore: bump deps',
    ]);
    expect(terms).toEqual(['login', 'client', 'retry']);
  });

  it('ignores SHAs and short words, counts a word once per subject', () => {
    expect(suggestSearchTerms(['parser abcdef1234 abcdef1234 cache cache', 'cache it'], 5)).toEqual(['cache', 'parser']);
  });

  it('returns an empty list for an empty history', () => {
    expect(suggestSearchTerms([])).toEqual([]);
  });
});
