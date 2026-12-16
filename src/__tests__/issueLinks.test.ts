import { describe, it, expect } from 'vitest';
import { parseIssueLinks } from '../utils/issueLinks';

describe('parseIssueLinks', () => {
  it.each([
    ['#12', 'github', '12'],
    ['ABC-7', 'jira', 'ABC-7'],
    ['!3', 'gitlab', '3'],
  ])('parses %s', (raw, type, id) => {
    expect(parseIssueLinks(`Fix ${raw}.`)).toEqual([{ type, id, raw }]);
  });

  it('groups links by kind and keeps the first occurrence within each group', () => {
    // The parser scans once per kind, so the result differs from message order.
    expect(parseIssueLinks('Merge !3 for ABC-7, fixes #12 and #3. See #12 again.')).toEqual([
      { type: 'github', id: '12', raw: '#12' },
      { type: 'github', id: '3', raw: '#3' },
      { type: 'jira', id: 'ABC-7', raw: 'ABC-7' },
      { type: 'gitlab', id: '3', raw: '!3' },
    ]);
  });

  it.each(['abc-1', 'A-1', '#'])('ignores %s', message => {
    expect(parseIssueLinks(message)).toEqual([]);
  });
});
