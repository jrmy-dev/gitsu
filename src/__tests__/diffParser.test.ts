import { describe, it, expect } from 'vitest';
import { parseUnifiedDiff, unquoteGitPath, fromHunkDTOs, hunkFlags } from '../utils/diffParser';

describe('git path unquoting', () => {
  it('decodes octal escapes as UTF-8 bytes', () => {
    expect(unquoteGitPath('"caf\\303\\251.txt"')).toBe('café.txt');
    expect(unquoteGitPath('"\\346\\227\\245\\346\\234\\254/\\350\\252\\236.md"')).toBe('日本/語.md');
  });
  it('decodes C escapes and leaves unquoted paths alone', () => {
    expect(unquoteGitPath('"a\\tb\\"c\\\\d"')).toBe('a\tb"c\\d');
    expect(unquoteGitPath('plain/path.txt')).toBe('plain/path.txt');
  });
});

describe('parseUnifiedDiff with quoted paths', () => {
  it('parses non-ASCII paths in headers', () => {
    const text = [
      'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"',
      'index 1..2 100644',
      '--- "a/caf\\303\\251.txt"',
      '+++ "b/caf\\303\\251.txt"',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      '',
    ].join('\n');
    const [f] = parseUnifiedDiff(text);
    expect(f.path).toBe('café.txt');
    expect(f.status).toBe('modified');
  });

  it('unquotes rename from / to', () => {
    const text = [
      'diff --git "a/\\303\\251t\\303\\251.txt" "b/\\303\\251t\\303\\251-2.txt"',
      'similarity index 100%',
      'rename from "\\303\\251t\\303\\251.txt"',
      'rename to "\\303\\251t\\303\\251-2.txt"',
      '',
    ].join('\n');
    const [f] = parseUnifiedDiff(text);
    expect(f.status).toBe('renamed');
    expect(f.oldPath).toBe('été.txt');
    expect(f.newPath).toBe('été-2.txt');
    expect(f.path).toBe('été-2.txt');
  });
});

describe('truncated diffs', () => {
  it('flags the backend per-file marker instead of "no newline at EOF"', () => {
    const text = [
      'diff --git a/big.txt b/big.txt',
      '--- a/big.txt',
      '+++ b/big.txt',
      '@@ -1,3 +1,3 @@',
      '+line 1',
      '\\ Diff truncated: file too large to display',
      'diff --git a/small.txt b/small.txt',
      '--- a/small.txt',
      '+++ b/small.txt',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    const [big, small] = parseUnifiedDiff(text);
    expect(big.truncated).toBe(true);
    expect(big.hunks[0].lines).toHaveLength(1);
    expect(big.hunks[0].lines[0].noNewline).toBeFalsy();
    expect(small.path).toBe('small.txt');
    expect(small.truncated).toBeFalsy();
    expect(small.hunks[0].lines[1].noNewline).toBe(true);
  });

  it('drops the empty row before the whole-output marker', () => {
    const text = [
      'diff --git a/x.txt b/x.txt',
      '--- a/x.txt',
      '+++ b/x.txt',
      '@@ -1,5 +1,5 @@',
      ' keep',
      '',
      '\\ Diff truncated: too large to display',
      '',
    ].join('\n');
    const [f] = parseUnifiedDiff(text);
    expect(f.truncated).toBe(true);
    expect(f.hunks[0].lines.map(l => l.content)).toEqual(['keep']);
  });

  it('reads binary / truncated flags from hunk DTOs', () => {
    const dtos = [
      { header: 'Binary file', lines: [], staged: false, binary: true, truncated: false },
    ];
    expect(hunkFlags(dtos)).toEqual({ binary: true, truncated: false });
    expect(fromHunkDTOs(dtos)).toEqual([]);
    const cut = [{ header: '@@ -1 +1 @@', lines: [{ content: 'x\n', kind: 'add' as const }], staged: false, truncated: true }];
    expect(hunkFlags(cut)).toEqual({ binary: false, truncated: true });
    expect(fromHunkDTOs(cut)[0].lines).toHaveLength(1);
  });
});
