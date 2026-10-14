import { describe, expect, it } from 'vitest';
import { escapeGlob, formatBytes, lfsChangeFromDiff, lfsTrackTargets } from '../utils/lfs';
import { parseUnifiedDiff } from '../utils/diffParser';

const POINTER_DIFF = `diff --git a/a.bin b/a.bin
index 1111111..2222222 100644
--- a/a.bin
+++ b/a.bin
@@ -1,3 +1,3 @@
 version https://git-lfs.github.com/spec/v1
-oid sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
-size 12
+oid sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
+size 2048
`;

describe('LFS diffs', () => {
  it('reads both sides of a pointer diff', () => {
    const [file] = parseUnifiedDiff(POINTER_DIFF);
    expect(lfsChangeFromDiff(file)).toEqual({
      old_oid: 'a'.repeat(64), old_size: 12, new_oid: 'b'.repeat(64), new_size: 2048,
    });
  });

  it('keeps unchanged context lines on both sides', () => {
    const text = POINTER_DIFF.replace('-size 12\n', ' size 12\n').replace('+size 2048\n', '');
    const [file] = parseUnifiedDiff(text);
    const change = lfsChangeFromDiff(file)!;
    expect([change.old_size, change.new_size]).toEqual([12, 12]);
  });

  it('ignores ordinary diffs', () => {
    const [file] = parseUnifiedDiff('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n');
    expect(lfsChangeFromDiff(file)).toBeNull();
    expect(lfsChangeFromDiff(null)).toBeNull();
  });

  it('formats sizes', () => {
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(25 * 1024 * 1024)).toBe('25 MB');
  });
});

describe('LFS track targets', () => {
  it('offers the file, its extension and its folder', () => {
    expect(lfsTrackTargets('assets/img/logo.psd')).toEqual([
      { label: 'This file (logo.psd)', pattern: 'assets/img/logo.psd', literal: true },
      { label: 'All *.psd files', pattern: '*.psd', literal: false },
      { label: 'Folder assets/img/', pattern: 'assets/img/**', literal: false },
    ]);
  });

  it('skips the extension and folder when there is none', () => {
    expect(lfsTrackTargets('Makefile').map(t => t.pattern)).toEqual(['Makefile']);
    expect(lfsTrackTargets('.env').map(t => t.pattern)).toEqual(['.env']);
  });
});

describe('LFS track targets', () => {
  it('escapes glob characters in folder names and extensions', () => {
    expect(escapeGlob('art [v2]/*?')).toBe('art \\[v2\\]/\\*\\?');
    const targets = lfsTrackTargets('assets [old]/x*.psd');
    expect(targets.map(t => t.pattern)).toEqual(['assets [old]/x*.psd', '*.psd', 'assets \\[old\\]/**']);
    expect(targets[0]!.literal).toBe(true);
  });
});
