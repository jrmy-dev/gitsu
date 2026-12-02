import { describe, it, expect } from 'vitest';
import {
  applySuggestionText, contentBlocker, linesIn, splitSuggestions, suggestionBlocker, suggestionRange,
} from '../utils/suggestions';

describe('splitSuggestions', () => {
  it('extracts a GitHub suggestion between text', () => {
    const parts = splitSuggestions('Use a const:\n```suggestion\nconst a = 1;\n```\nthanks');
    expect(parts).toEqual([
      { kind: 'text', text: 'Use a const:' },
      { kind: 'suggestion', suggestion: { lines: ['const a = 1;'], before: 0, after: 0 } },
      { kind: 'text', text: 'thanks' },
    ]);
  });
  it('reads GitLab offsets and longer fences', () => {
    const parts = splitSuggestions('````suggestion:-2+1\nx\n```\ny\n````');
    expect(parts).toEqual([{ kind: 'suggestion', suggestion: { lines: ['x', '```', 'y'], before: 2, after: 1 } }]);
  });
  it('supports an empty suggestion (delete the lines) and ignores unclosed fences', () => {
    expect(splitSuggestions('```suggestion\n```')[0]).toEqual({ kind: 'suggestion', suggestion: { lines: [], before: 0, after: 0 } });
    expect(splitSuggestions('```suggestion\nnever closed')).toEqual([{ kind: 'text', text: '```suggestion\nnever closed' }]);
  });
  it('leaves ordinary code blocks alone', () => {
    expect(splitSuggestions('```ts\nlet a;\n```')).toEqual([{ kind: 'text', text: '```ts\nlet a;\n```' }]);
  });
});

describe('suggestionRange', () => {
  const s = { lines: [], before: 2, after: 1 };
  it('uses start_line..line on GitHub', () => {
    expect(suggestionRange('github', { line: 10, start_line: 8 }, s)).toEqual({ start: 8, end: 10 });
    expect(suggestionRange('github', { line: 10 }, s)).toEqual({ start: 10, end: 10 });
  });
  it('widens by the offsets on GitLab', () => {
    expect(suggestionRange('gitlab', { line: 10 }, s)).toEqual({ start: 8, end: 11 });
    expect(suggestionRange('gitlab', { line: 1 }, s)).toBeNull();
  });
  it('has no range for Bitbucket or a missing line', () => {
    expect(suggestionRange('bitbucket', { line: 3 }, s)).toBeNull();
    expect(suggestionRange('github', { line: null }, s)).toBeNull();
    expect(suggestionRange('github', { line: 4, old_side: true }, s)).toBeNull();
  });
});

describe('applySuggestionText', () => {
  it('replaces lines and keeps LF and the trailing newline', () => {
    expect(applySuggestionText('a\nb\nc\n', { start: 2, end: 2 }, ['B1', 'B2'])).toBe('a\nB1\nB2\nc\n');
  });
  it('keeps CRLF', () => {
    expect(applySuggestionText('a\r\nb\r\nc\r\n', { start: 1, end: 2 }, ['x'])).toBe('x\r\nc\r\n');
  });
  it('deletes lines for an empty suggestion and refuses out-of-range targets', () => {
    expect(applySuggestionText('a\nb\nc', { start: 2, end: 2 }, [])).toBe('a\nc');
    expect(applySuggestionText('a\nb\n', { start: 3, end: 3 }, ['x'])).toBeNull();
    expect(linesIn('a\nb\n', { start: 2, end: 2 })).toEqual(['b']);
  });
});

describe('blockers', () => {
  const base = { provider: 'github' as const, outdated: false, path: 'a.ts', range: { start: 1, end: 1 }, prBranch: 'feat', currentBranch: 'feat' };
  it('explains why a suggestion cannot be applied', () => {
    expect(suggestionBlocker(base)).toBeNull();
    expect(suggestionBlocker({ ...base, currentBranch: 'main' })).toMatch(/Check out feat/);
    expect(suggestionBlocker({ ...base, outdated: true })).toMatch(/outdated/);
    expect(suggestionBlocker({ ...base, provider: 'bitbucket' })).toMatch(/Bitbucket/);
    expect(suggestionBlocker({ ...base, path: null })).toMatch(/no line/);
  });
  it('compares the working tree with the pull request version', () => {
    expect(contentBlocker(['a'], ['a'])).toBeNull();
    expect(contentBlocker(['a'], ['b'])).toMatch(/changed locally/);
    expect(contentBlocker(['a'], null)).toMatch(/Fetch/);
    expect(contentBlocker(null, ['a'])).toMatch(/shorter/);
  });
});
